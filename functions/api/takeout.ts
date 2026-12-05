import { ensureTakeoutTable } from "../_lib/db";
import type { Env } from "../_lib/env";
import {
  getErrorMessage,
  jsonResponse,
  noContentOptions,
  noStoreJsonResponse,
  readJsonBody,
} from "../_lib/http";

const LEDGER_ROW_ID = "default";
const LEGACY_KV_KEY = "takeout_backup_data";

interface TakeoutLedgerRow {
  id: string;
  revision: number;
  updated_at: string;
  payload: string;
}

function attachMeta(
  rawPayload: string,
  revision: number,
  updatedAt: string,
): Record<string, unknown> {
  try {
    const parsed = JSON.parse(rawPayload) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return {
        ...parsed,
        revision,
        updateTime: updatedAt || (typeof parsed.updateTime === "string" ? parsed.updateTime : ""),
      };
    }
  } catch {
    // fall through
  }
  return { status: "empty", data: null, revision };
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const db = context.env.DB;
  const kv = context.env.CLICKS_KV || context.env.TAKEOUT_KV;

  if (!db && !kv) {
    return noStoreJsonResponse({
      status: "local_only",
      message: "Neither D1 nor KV is bound, local mode active",
      data: null,
    });
  }

  try {
    if (db) {
      let row: TakeoutLedgerRow | null = null;
      try {
        row = await db
          .prepare("SELECT id, revision, updated_at, payload FROM takeout_ledger WHERE id = ?")
          .bind(LEDGER_ROW_ID)
          .first<TakeoutLedgerRow>();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/no such table/i.test(msg)) {
          await ensureTakeoutTable(db);
        } else {
          throw err;
        }
      }

      if (row?.payload) {
        return noStoreJsonResponse(
          attachMeta(row.payload, Number(row.revision) || 1, row.updated_at),
        );
      }

      // Auto-migrate from legacy KV on first D1 read
      if (kv) {
        const legacyRaw = await kv.get(LEGACY_KV_KEY);
        if (legacyRaw) {
          await ensureTakeoutTable(db);
          let updatedAt = new Date().toISOString();
          try {
            const legacyParsed = JSON.parse(legacyRaw) as Record<string, unknown>;
            if (typeof legacyParsed?.updateTime === "string" && legacyParsed.updateTime) {
              updatedAt = legacyParsed.updateTime;
            }
          } catch {
            // keep current timestamp
          }
          await db
            .prepare(
              "INSERT OR REPLACE INTO takeout_ledger (id, revision, updated_at, payload) VALUES (?, ?, ?, ?)",
            )
            .bind(LEDGER_ROW_ID, 1, updatedAt, legacyRaw)
            .run();
          return noStoreJsonResponse(attachMeta(legacyRaw, 1, updatedAt));
        }
      }

      return noStoreJsonResponse({ status: "empty", revision: 0, data: null });
    }

    // Fallback: KV-only environment
    if (kv) {
      const rawData = await kv.get(LEGACY_KV_KEY);
      if (!rawData) {
        return noStoreJsonResponse({ status: "empty", revision: 0, data: null });
      }
      return noStoreJsonResponse(attachMeta(rawData, 1, ""));
    }

    return noStoreJsonResponse({ status: "empty", revision: 0, data: null });
  } catch (err) {
    return jsonResponse({ status: "error", message: getErrorMessage(err) }, 500);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const db = context.env.DB;
  const kv = context.env.CLICKS_KV || context.env.TAKEOUT_KV;

  if (!db && !kv) {
    return jsonResponse({ status: "local_only", message: "Storage not bound" });
  }

  try {
    const parsed = await readJsonBody<Record<string, unknown>>(context.request);
    if (!parsed.ok) {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }

    const body = parsed.data;
    const updateTime =
      typeof body.updateTime === "string" && body.updateTime
        ? body.updateTime
        : new Date().toISOString();

    let nextRevision = 1;

    if (db) {
      await ensureTakeoutTable(db);
      const current = await db
        .prepare("SELECT revision FROM takeout_ledger WHERE id = ?")
        .bind(LEDGER_ROW_ID)
        .first<{ revision?: number }>();
      nextRevision = (Number(current?.revision) || 0) + 1;

      const storedPayload = JSON.stringify({
        ...body,
        revision: nextRevision,
        updateTime,
      });

      await db
        .prepare(
          "INSERT OR REPLACE INTO takeout_ledger (id, revision, updated_at, payload) VALUES (?, ?, ?, ?)",
        )
        .bind(LEDGER_ROW_ID, nextRevision, updateTime, storedPayload)
        .run();

      // Mirror backup to KV asynchronously if bound
      if (kv) {
        const kvPut = kv.put(LEGACY_KV_KEY, storedPayload).catch(() => {});
        context.waitUntil?.(kvPut);
      }

      return jsonResponse({
        status: "ok",
        revision: nextRevision,
        updateTime,
      });
    }

    if (kv) {
      const clientRev = Number(body.revision) || 0;
      nextRevision = clientRev + 1;
      const storedPayload = JSON.stringify({
        ...body,
        revision: nextRevision,
        updateTime,
      });
      await kv.put(LEGACY_KV_KEY, storedPayload);
      return jsonResponse({
        status: "ok",
        revision: nextRevision,
        updateTime,
      });
    }

    return jsonResponse({ status: "local_only", message: "Storage not bound" });
  } catch (err) {
    return jsonResponse({ status: "error", message: getErrorMessage(err) }, 500);
  }
};

export const onRequestOptions: PagesFunction<Env> = async () => {
  return noContentOptions("GET, POST, OPTIONS");
};
