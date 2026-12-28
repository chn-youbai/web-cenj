/**
 * 无限画布签名展板 Cloudflare D1 增量同步客户端
 * - 400ms 防抖合并批量提交（支持 put 新增/恢复与 delete 整笔擦除）
 * - 3.5 秒可见态增量轮询合并他人落墨与擦除动作
 * - 离线或未绑定 D1 时自动降级至 localStorage 持久化
 */

import { ApiRequestError, postJson, requestJson } from "@/core/api";
import type {
  SignBoardMutateResponse,
  SignBoardStateResponse,
  SignBoardSummary,
  SignOp,
  SignOpsResponse,
  SignStroke,
} from "@shared/types";

export type SignSyncStatus = "loading" | "synced" | "syncing" | "locked" | "offline" | "error";

export interface SignSyncCallbacks {
  onStatusChange: (status: SignSyncStatus, detail?: string) => void;
  onFullLoad: (board: SignBoardSummary, strokes: SignStroke[], isAdmin: boolean) => void;
  onRemoteDelta: (
    board: SignBoardSummary,
    strokes: SignStroke[],
    deletedIds: string[],
    isAdmin: boolean,
  ) => void;
  onWriteRejected?: (message: string) => void;
}

const FLUSH_DEBOUNCE_MS = 400;
const POLL_INTERVAL_MS = 3500;
const MAX_BATCH_OPS = 50;
const OFFLINE_STORAGE_KEY = "cenj_sign_offline_v1";

export class SignCloudSync {
  private readonly callbacks: SignSyncCallbacks;
  private adminPassword = "";
  private currentBoard: SignBoardSummary | null = null;
  private isAdmin = false;
  private offlineMode = false;
  private revision = 0;
  private epoch = 1;

  private readonly pendingOps = new Map<string, SignOp>();
  private flushTimer: number | undefined;
  private pollTimer: number | undefined;
  private flushing = false;
  private polling = false;
  private destroyed = false;
  private generation = 0;
  private editSequence = 0;

  constructor(callbacks: SignSyncCallbacks) {
    this.callbacks = callbacks;
    window.addEventListener("pagehide", this.handlePageHide);
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
  }

  getBoard(): SignBoardSummary | null {
    return this.currentBoard;
  }

  getIsAdmin(): boolean {
    return this.isAdmin;
  }

  isOffline(): boolean {
    return this.offlineMode;
  }

  isReadOnlyForCurrentUser(): boolean {
    return Boolean(this.currentBoard?.is_locked && !this.isAdmin);
  }

  setAdminPassword(pwd: string): void {
    this.adminPassword = pwd.trim();
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.adminPassword) {
      headers["X-Admin-Password"] = this.adminPassword;
    }
    return headers;
  }

  async loadBoard(): Promise<void> {
    this.stopPolling();
    const generation = ++this.generation;
    this.pendingOps.clear();
    this.callbacks.onStatusChange("loading", "正在加载展板…");

    try {
      const resp = await requestJson<SignBoardStateResponse>("/api/sign", {
        headers: this.buildHeaders(),
        timeoutMs: 12000,
      });

      if (this.destroyed || generation !== this.generation) return;
      if (resp.status === "local_only") {
        this.enterOfflineFallback();
        return;
      }

      this.offlineMode = false;
      this.isAdmin = resp.isAdmin;
      this.currentBoard = resp.board;
      this.revision = resp.revision;
      this.epoch = resp.epoch;

      this.callbacks.onFullLoad(resp.board, resp.strokes, resp.isAdmin);
      this.emitRestStatus();
      this.startPolling();
    } catch {
      if (!this.destroyed && generation === this.generation) this.enterOfflineFallback();
    }
  }

  private enterOfflineFallback(): void {
    this.offlineMode = true;
    const saved = this.readOfflineStrokes();
    const board: SignBoardSummary = {
      id: "main",
      is_locked: false,
      revision: 0,
      epoch: 1,
      active_count: saved.length,
      updated_at: Date.now(),
    };
    this.currentBoard = board;
    this.callbacks.onFullLoad(board, saved, this.isAdmin);
    this.callbacks.onStatusChange("offline", "本地离线存档");
  }

  private emitRestStatus(): void {
    if (this.offlineMode) {
      this.callbacks.onStatusChange("offline", "本地离线存档");
      return;
    }
    if (this.currentBoard?.is_locked && !this.isAdmin) {
      this.callbacks.onStatusChange("locked", "只读展览模式");
      return;
    }
    this.callbacks.onStatusChange(
      "synced",
      `云端 v${this.currentBoard?.revision ?? this.revision}`,
    );
  }

  queueOp(op: SignOp, allLocalStrokes?: () => SignStroke[]): void {
    const id = op.type === "put" ? op.stroke.id : op.id;
    this.editSequence++;

    if (this.offlineMode) {
      if (allLocalStrokes) {
        this.saveOfflineStrokes(allLocalStrokes());
      }
      this.callbacks.onStatusChange("offline", "已存至本地");
      return;
    }

    this.pendingOps.set(id, op);
    this.callbacks.onStatusChange("syncing", `待同步 (${this.pendingOps.size})`);
    if (this.flushTimer !== undefined) {
      window.clearTimeout(this.flushTimer);
    }
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = undefined;
      void this.flushNow();
    }, FLUSH_DEBOUNCE_MS);
  }

  async flushNow(keepalive = false): Promise<void> {
    if (this.destroyed || this.offlineMode || this.flushing || this.pendingOps.size === 0) {
      return;
    }
    this.flushing = true;
    const generation = this.generation;
    const entries = Array.from(this.pendingOps.entries()).slice(0, MAX_BATCH_OPS);
    const batchOps = entries.map(([, op]) => op);
    for (const [k] of entries) {
      this.pendingOps.delete(k);
    }

    try {
      this.callbacks.onStatusChange("syncing", `上传中 (${batchOps.length})`);
      const resp = await postJson<SignOpsResponse>(
        "/api/sign?action=ops",
        { ops: batchOps, epoch: this.epoch },
        { headers: this.buildHeaders(), keepalive, timeoutMs: 12000 },
      );

      if (this.destroyed || generation !== this.generation) return;
      if (resp.status === "local_only") {
        this.offlineMode = true;
        this.callbacks.onStatusChange("offline", "本地离线存档");
      } else {
        // 上传回执仅更新展示版本，未拉取的其他客户端编辑仍需从原游标读取。
        if (this.currentBoard) {
          this.currentBoard.revision = resp.revision;
          this.currentBoard.active_count = resp.activeCount;
        }
        if (!this.pendingOps.size) this.emitRestStatus();
      }
    } catch (err) {
      if (this.destroyed || generation !== this.generation) return;
      if (err instanceof ApiRequestError && err.status === 409) {
        this.pendingOps.clear();
        this.callbacks.onWriteRejected?.(err.message);
      } else if (err instanceof ApiRequestError && err.status === 403) {
        this.pendingOps.clear();
        if (this.currentBoard) {
          this.currentBoard.is_locked = true;
        }
        this.callbacks.onStatusChange("locked", "画布已锁定");
        this.callbacks.onWriteRejected?.(err.message);
      } else {
        for (const [k, op] of entries) {
          if (!this.pendingOps.has(k)) {
            this.pendingOps.set(k, op);
          }
        }
        this.callbacks.onStatusChange("error", "同步重试中");
      }
    } finally {
      this.flushing = false;
      if (this.pendingOps.size > 0 && !this.offlineMode && !this.destroyed) {
        this.flushTimer = window.setTimeout(() => {
          this.flushTimer = undefined;
          void this.flushNow();
        }, 1200);
      }
    }
  }

  async toggleLock(isLocked: boolean): Promise<SignBoardSummary> {
    const resp = await requestJson<SignBoardMutateResponse>("/api/sign", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...this.buildHeaders(),
      },
      body: JSON.stringify({ is_locked: isLocked }),
      timeoutMs: 12000,
    });
    if (!resp.board) {
      throw new Error(resp.message || "更新锁定状态失败");
    }
    this.currentBoard = resp.board;
    this.emitRestStatus();
    return resp.board;
  }

  async clearBoard(): Promise<SignBoardSummary> {
    this.generation++;
    this.pendingOps.clear();
    if (this.offlineMode) {
      this.saveOfflineStrokes([]);
      const localBoard: SignBoardSummary = {
        id: "main",
        is_locked: false,
        revision: 0,
        epoch: this.epoch + 1,
        active_count: 0,
        updated_at: Date.now(),
      };
      this.currentBoard = localBoard;
      this.epoch = localBoard.epoch;
      this.callbacks.onFullLoad(localBoard, [], this.isAdmin);
      return localBoard;
    }

    const resp = await postJson<SignBoardMutateResponse>(
      "/api/sign?action=clear",
      {},
      { headers: this.buildHeaders(), timeoutMs: 12000 },
    );
    if (!resp.board) {
      throw new Error(resp.message || "清空画布失败");
    }
    this.generation++;
    this.currentBoard = resp.board;
    this.revision = resp.board.revision;
    this.epoch = resp.board.epoch;
    this.callbacks.onFullLoad(resp.board, [], this.isAdmin);
    this.emitRestStatus();
    return resp.board;
  }

  private startPolling(): void {
    this.stopPolling();
    this.pollTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void this.pollOnce();
      }
    }, POLL_INTERVAL_MS);
  }

  private stopPolling(): void {
    if (this.pollTimer !== undefined) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  private async pollOnce(): Promise<void> {
    if (this.destroyed || this.offlineMode || this.polling || this.flushing || this.pendingOps.size)
      return;
    const generation = this.generation;
    const sequence = this.editSequence;
    this.polling = true;
    try {
      const resp = await requestJson<SignBoardStateResponse>(
        `/api/sign?since=${this.revision}&epoch=${this.epoch}`,
        { headers: this.buildHeaders(), timeoutMs: 10000 },
      );
      if (
        resp.status !== "ok" ||
        this.destroyed ||
        generation !== this.generation ||
        sequence !== this.editSequence
      )
        return;

      this.isAdmin = resp.isAdmin;
      this.currentBoard = resp.board;

      const epochChanged = resp.epoch !== this.epoch;
      if (epochChanged) {
        this.epoch = resp.epoch;
        this.revision = resp.revision;
        this.pendingOps.clear();
        this.callbacks.onFullLoad(resp.board, resp.strokes, resp.isAdmin);
      } else {
        this.revision = Math.max(this.revision, resp.revision);
        this.callbacks.onRemoteDelta(resp.board, resp.strokes, resp.deletedIds, resp.isAdmin);
      }

      if (this.pendingOps.size === 0) {
        this.emitRestStatus();
      }
    } catch {
      // 忽略单次轮询抖动
    } finally {
      this.polling = false;
    }
  }

  private saveOfflineStrokes(strokes: SignStroke[]): void {
    try {
      window.localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(strokes));
    } catch {
      // ignore storage quota errors
    }
  }

  private readOfflineStrokes(): SignStroke[] {
    try {
      const raw = window.localStorage.getItem(OFFLINE_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as SignStroke[]) : [];
    } catch {
      return [];
    }
  }

  private readonly handlePageHide = (): void => {
    void this.flushNow(true);
  };

  private readonly handleVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") {
      this.handlePageHide();
    } else if (document.visibilityState === "visible") {
      void this.pollOnce();
    }
  };

  destroy(): void {
    this.destroyed = true;
    this.stopPolling();
    if (this.flushTimer !== undefined) {
      window.clearTimeout(this.flushTimer);
    }
    window.removeEventListener("pagehide", this.handlePageHide);
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
  }
}
