/**
 * 方块世界 Cloudflare D1 公共沙盒增量同步管理器
 * - 本地防抖批量推送（500ms，每批 ≤ 100 块）
 * - 3.5 秒周期增量拉取他人建造，实现准实时多人共创
 * - 页面离开时 keepalive 兜底刷写
 * - 若接口不可达或未绑定 D1，自动平滑降级为 localStorage 离线模式
 */

import { ApiRequestError, postJson, requestJson } from "@/core/api";
import type {
  VoxelBlockDelta,
  VoxelBlockOp,
  VoxelOpsResponse,
  VoxelWorldMutateResponse,
  VoxelWorldStateResponse,
  VoxelWorldSummary,
  VoxelWorldsListResponse,
} from "@shared/types";

export const DEFAULT_WORLD_ID = "public-oasis";
export const DEFAULT_WORLD_SEED = 20260412;

export type SyncStatus = "loading" | "synced" | "syncing" | "locked" | "offline" | "error";

export interface SyncCallbacks {
  onStatusChange: (status: SyncStatus, detail?: string) => void;
  onWorldLoaded: (world: VoxelWorldSummary, blocks: VoxelBlockDelta[], fullSync: boolean) => void;
  onRemoteDeltas: (world: VoxelWorldSummary, blocks: VoxelBlockDelta[], fullSync: boolean) => void;
  onWorldListChange: (worlds: VoxelWorldSummary[], isAdmin: boolean) => void;
  onWriteRejected?: (message: string) => void;
}

const FLUSH_DEBOUNCE_MS = 500;
const POLL_INTERVAL_MS = 3500;
const MAX_BATCH_SIZE = 100;
const LOCAL_STORAGE_PREFIX = "cenj_voxel_offline_v1_";

interface LocalFallbackSnapshot {
  world: VoxelWorldSummary;
  blocks: VoxelBlockOp[];
}

export class VoxelCloudSync {
  private readonly callbacks: SyncCallbacks;
  private adminPassword = "";
  private worldId = DEFAULT_WORLD_ID;
  private currentWorld: VoxelWorldSummary | null = null;
  private worlds: VoxelWorldSummary[] = [];
  private isAdmin = false;
  private offlineMode = false;
  private revision = 0;
  private epoch = 1;

  private readonly pendingOps = new Map<string, VoxelBlockOp>();
  private flushTimer: number | undefined;
  private pollTimer: number | undefined;
  private flushing = false;
  private polling = false;
  private destroyed = false;
  private generation = 0;
  private editSequence = 0;

  constructor(callbacks: SyncCallbacks) {
    this.callbacks = callbacks;
    window.addEventListener("pagehide", this.handlePageHide);
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
  }

  getWorld(): VoxelWorldSummary | null {
    return this.currentWorld;
  }

  getWorlds(): VoxelWorldSummary[] {
    return this.worlds;
  }

  getIsAdmin(): boolean {
    return this.isAdmin;
  }

  isOffline(): boolean {
    return this.offlineMode;
  }

  isReadOnlyForCurrentUser(): boolean {
    return Boolean(this.currentWorld?.is_locked && !this.isAdmin);
  }

  setAdminPassword(pwd: string): void {
    this.adminPassword = pwd.trim();
  }

  getAdminPassword(): string {
    return this.adminPassword;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.adminPassword) {
      headers["X-Admin-Password"] = this.adminPassword;
    }
    return headers;
  }

  async refreshWorldList(): Promise<VoxelWorldSummary[]> {
    try {
      const resp = await requestJson<VoxelWorldsListResponse>("/api/voxel?action=worlds", {
        headers: this.buildHeaders(),
        timeoutMs: 10000,
      });
      if (resp.status === "local_only") {
        this.offlineMode = true;
        this.worlds = resp.worlds;
        this.isAdmin = resp.isAdmin;
        this.callbacks.onWorldListChange(this.worlds, this.isAdmin);
        return this.worlds;
      }
      this.offlineMode = false;
      this.worlds = resp.worlds;
      this.isAdmin = resp.isAdmin;
      this.callbacks.onWorldListChange(this.worlds, this.isAdmin);
      return this.worlds;
    } catch {
      // 列表请求失败不应中断当前世界的同步。
      return this.worlds;
    }
  }

  async loadWorld(worldId: string): Promise<VoxelWorldSummary | undefined> {
    this.stopPolling();
    const generation = ++this.generation;
    await this.flushNow();
    if (generation !== this.generation || this.destroyed) return;
    this.worldId = worldId || DEFAULT_WORLD_ID;
    this.revision = 0;
    this.epoch = 1;
    this.pendingOps.clear();
    this.callbacks.onStatusChange("loading", "正在连接云端沙盒…");

    try {
      const resp = await requestJson<VoxelWorldStateResponse>(
        `/api/voxel?world=${encodeURIComponent(this.worldId)}`,
        { headers: this.buildHeaders(), timeoutMs: 12000 },
      );

      if (generation !== this.generation || this.destroyed) return;
      if (resp.status === "local_only" || !resp.world) {
        return this.enterOfflineFallback(this.worldId);
      }

      this.offlineMode = false;
      this.isAdmin = resp.isAdmin;
      this.currentWorld = resp.world;
      this.revision = resp.revision;
      this.epoch = resp.epoch;

      this.callbacks.onWorldLoaded(resp.world, resp.blocks, true);
      this.emitRestStatus();
      this.startPolling();
      void this.refreshWorldList();
      return resp.world;
    } catch (err) {
      if (generation !== this.generation || this.destroyed) return;
      if (
        err instanceof ApiRequestError &&
        err.status === 404 &&
        this.worldId !== DEFAULT_WORLD_ID
      ) {
        return this.loadWorld(DEFAULT_WORLD_ID);
      }
      return this.enterOfflineFallback(this.worldId);
    }
  }

  private enterOfflineFallback(worldId: string): VoxelWorldSummary {
    this.offlineMode = true;
    const saved = this.readLocalSnapshot(worldId);
    const now = Date.now();
    const world: VoxelWorldSummary = saved?.world ?? {
      id: worldId || DEFAULT_WORLD_ID,
      name: worldId === DEFAULT_WORLD_ID ? "公共绿洲" : worldId,
      seed: DEFAULT_WORLD_SEED,
      is_locked: false,
      revision: 0,
      epoch: 1,
      block_count: saved?.blocks.length ?? 0,
      created_at: now,
      updated_at: now,
    };
    this.currentWorld = world;
    this.worlds = [world];
    const deltas: VoxelBlockDelta[] = (saved?.blocks ?? []).map((b, i) => ({
      ...b,
      rev: i + 1,
    }));
    this.callbacks.onWorldListChange(this.worlds, this.isAdmin);
    this.callbacks.onWorldLoaded(world, deltas, true);
    this.callbacks.onStatusChange("offline", "本地离线存档");
    return world;
  }

  private emitRestStatus(): void {
    if (this.offlineMode) {
      this.callbacks.onStatusChange("offline", "本地离线存档");
      return;
    }
    if (this.currentWorld?.is_locked && !this.isAdmin) {
      this.callbacks.onStatusChange("locked", "只读展览模式");
      return;
    }
    this.callbacks.onStatusChange(
      "synced",
      `云端 v${this.currentWorld?.revision ?? this.revision}`,
    );
  }

  queueBlockOp(op: VoxelBlockOp, allLocalDeltas?: Map<string, number>): void {
    const key = `${op.x},${op.y},${op.z}`;
    this.editSequence++;
    if (this.offlineMode) {
      if (this.currentWorld && allLocalDeltas) {
        this.currentWorld.block_count = allLocalDeltas.size;
        this.saveLocalSnapshot(this.currentWorld, allLocalDeltas);
      }
      this.callbacks.onStatusChange("offline", "已存至本地");
      return;
    }

    this.pendingOps.set(key, op);
    this.callbacks.onStatusChange("syncing", `待同步 ${this.pendingOps.size} 块`);
    if (this.flushTimer !== undefined) {
      window.clearTimeout(this.flushTimer);
    }
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = undefined;
      void this.flushNow();
    }, FLUSH_DEBOUNCE_MS);
  }

  async flushNow(): Promise<void> {
    if (this.destroyed || this.offlineMode || this.flushing || this.pendingOps.size === 0) {
      return;
    }
    this.flushing = true;
    const generation = this.generation;
    const entries = Array.from(this.pendingOps.entries()).slice(0, MAX_BATCH_SIZE);
    const batchOps = entries.map(([, op]) => op);
    for (const [k] of entries) {
      this.pendingOps.delete(k);
    }

    try {
      this.callbacks.onStatusChange("syncing", `同步中 (${batchOps.length})`);
      const resp = await postJson<VoxelOpsResponse>(
        "/api/voxel?action=ops",
        {
          worldId: this.worldId,
          epoch: this.epoch,
          ops: batchOps,
        },
        { headers: this.buildHeaders(), keepalive: true, timeoutMs: 12000 },
      );

      if (this.destroyed || generation !== this.generation) return;
      if (resp.status === "local_only") {
        this.offlineMode = true;
        this.callbacks.onStatusChange("offline", "本地离线存档");
      } else {
        // 写入确认不代表之前的远端改动已经收到。只有拉取成功才能推进轮询游标。
        if (this.currentWorld) {
          this.currentWorld.revision = resp.revision;
          if (resp.blockCount !== undefined) {
            this.currentWorld.block_count = resp.blockCount;
          }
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
        if (this.currentWorld) {
          this.currentWorld.is_locked = true;
        }
        this.callbacks.onStatusChange("locked", "世界已锁定");
        this.callbacks.onWriteRejected?.(err.message);
      } else {
        // 暂存回队列等待重试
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
    if (
      this.destroyed ||
      this.offlineMode ||
      this.polling ||
      this.flushing ||
      this.pendingOps.size > 0
    )
      return;
    const generation = this.generation;
    const sequence = this.editSequence;
    this.polling = true;
    try {
      const resp = await requestJson<VoxelWorldStateResponse>(
        `/api/voxel?world=${encodeURIComponent(this.worldId)}&since=${this.revision}&epoch=${this.epoch}`,
        { headers: this.buildHeaders(), timeoutMs: 10000 },
      );
      if (
        resp.status !== "ok" ||
        !resp.world ||
        this.destroyed ||
        generation !== this.generation ||
        sequence !== this.editSequence ||
        resp.world.id !== this.worldId
      )
        return;

      this.isAdmin = resp.isAdmin;
      this.currentWorld = resp.world;

      const epochChanged = resp.epoch !== this.epoch;
      if (epochChanged) {
        this.epoch = resp.epoch;
        this.revision = resp.revision;
        this.callbacks.onRemoteDeltas(resp.world, resp.blocks, true);
      } else if (resp.blocks.length > 0) {
        this.revision = Math.max(this.revision, resp.revision);
        this.callbacks.onRemoteDeltas(resp.world, resp.blocks, false);
      } else {
        this.revision = Math.max(this.revision, resp.revision);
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

  async createWorld(name: string, seedInput?: string): Promise<VoxelWorldSummary> {
    const resp = await postJson<VoxelWorldMutateResponse>(
      "/api/voxel?action=create",
      {
        name,
        seed: seedInput?.trim() ? seedInput.trim() : undefined,
      },
      { headers: this.buildHeaders(), timeoutMs: 12000 },
    );
    if (!resp.world) {
      throw new Error(resp.message || "创建世界失败");
    }
    await this.refreshWorldList();
    return resp.world;
  }

  async toggleLock(isLocked: boolean): Promise<VoxelWorldSummary> {
    const resp = await requestJson<VoxelWorldMutateResponse>("/api/voxel", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...this.buildHeaders(),
      },
      body: JSON.stringify({
        worldId: this.worldId,
        is_locked: isLocked,
      }),
      timeoutMs: 12000,
    });
    if (!resp.world) {
      throw new Error(resp.message || "更新锁定状态失败");
    }
    this.currentWorld = resp.world;
    this.emitRestStatus();
    await this.refreshWorldList();
    return resp.world;
  }

  async resetCurrentWorld(newSeed?: string): Promise<VoxelWorldSummary> {
    const generation = ++this.generation;
    this.pendingOps.clear();
    const resp = await postJson<VoxelWorldMutateResponse>(
      "/api/voxel?action=reset",
      {
        worldId: this.worldId,
        seed: newSeed?.trim() ? newSeed.trim() : undefined,
      },
      { headers: this.buildHeaders(), timeoutMs: 12000 },
    );
    if (!resp.world) {
      throw new Error(resp.message || "重置世界失败");
    }
    if (generation !== this.generation || this.destroyed) return resp.world;
    this.generation++;
    this.currentWorld = resp.world;
    this.revision = resp.world.revision;
    this.epoch = resp.world.epoch;
    this.callbacks.onWorldLoaded(resp.world, [], true);
    this.emitRestStatus();
    await this.refreshWorldList();
    return resp.world;
  }

  async deleteWorld(worldId: string): Promise<void> {
    await requestJson<VoxelWorldMutateResponse>(`/api/voxel?world=${encodeURIComponent(worldId)}`, {
      method: "DELETE",
      headers: this.buildHeaders(),
      timeoutMs: 12000,
    });
    await this.refreshWorldList();
  }

  private saveLocalSnapshot(world: VoxelWorldSummary, allDeltas: Map<string, number>): void {
    try {
      const blocks: VoxelBlockOp[] = [];
      for (const [k, blockId] of allDeltas) {
        const parts = k.split(",");
        blocks.push({
          x: Number(parts[0]),
          y: Number(parts[1]),
          z: Number(parts[2]),
          blockId,
        });
      }
      const snapshot: LocalFallbackSnapshot = {
        world: { ...world, block_count: blocks.length, updated_at: Date.now() },
        blocks,
      };
      window.localStorage.setItem(`${LOCAL_STORAGE_PREFIX}${world.id}`, JSON.stringify(snapshot));
    } catch {
      // ignore quota errors
    }
  }

  private readLocalSnapshot(worldId: string): LocalFallbackSnapshot | null {
    try {
      const raw = window.localStorage.getItem(`${LOCAL_STORAGE_PREFIX}${worldId}`);
      if (!raw) return null;
      return JSON.parse(raw) as LocalFallbackSnapshot;
    } catch {
      return null;
    }
  }

  private readonly handlePageHide = (): void => {
    void this.flushNow();
  };

  private readonly handleVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") {
      void this.flushNow();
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
