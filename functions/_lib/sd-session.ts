import { verifyAdminPassword } from "./auth";
import { type Env, getEnvString } from "./env";
import { noStoreJsonResponse } from "./http";
import { sha256Hex } from "./studio";

async function sessionKey(env: Env, request: Request) {
  const id = request.headers.get("Cookie")?.match(/(?:^|; *)sd_admin=([a-f0-9-]{36})(?:;|$)/)?.[1];
  return id ? sha256Hex(id + getEnvString(env, "ADMIN_PASSWORD")) : "";
}
export async function studioAdmin(
  db: D1Database,
  env: Env,
  request: Request,
  body?: Record<string, unknown>,
) {
  const auth = verifyAdminPassword(env, request, body);
  if (!auth.configured || auth.valid) return auth.valid;
  if (
    request.method === "POST" &&
    !request.headers.get("Content-Type")?.startsWith("application/json")
  )
    return false;
  const key = await sessionKey(env, request);
  return Boolean(
    key &&
      (await db
        .prepare("SELECT 1 FROM sd_sessions WHERE id=? AND expires>?")
        .bind(key, Date.now())
        .first()),
  );
}
export async function studioLogin(
  db: D1Database,
  env: Env,
  request: Request,
  body: Record<string, unknown>,
) {
  const login = body.action === "login";
  if (login && !verifyAdminPassword(env, request, body).valid)
    return noStoreJsonResponse({ status: "error", message: "管理员密码无效" }, 401);
  const id = login ? crypto.randomUUID() : "";
  await db
    .prepare("DELETE FROM sd_sessions WHERE expires<=? OR id=?")
    .bind(Date.now(), await sessionKey(env, request))
    .run();
  if (login)
    await db
      .prepare("INSERT INTO sd_sessions VALUES(?,?)")
      .bind(await sha256Hex(id + getEnvString(env, "ADMIN_PASSWORD")), Date.now() + 3600000)
      .run();
  return noStoreJsonResponse({ status: "ok" }, 200, {
    "Set-Cookie": `sd_admin=${id}; Path=/api; Secure; HttpOnly; SameSite=Strict; Max-Age=${login ? 3600 : 0}`,
  });
}
export async function studioOwner(request: Request) {
  const owner = request.headers.get("X-SD-Owner") || "";
  return /^[a-zA-Z0-9_-]{32,80}$/.test(owner) ? sha256Hex(owner) : "";
}

// A lease belongs to one attempt, so an old GPU cannot overwrite a retried job.
// Direct-mode jobs are recovered strictly by progress/start timeout, independent of agent heartbeat.
export async function recoverJobs(db: D1Database) {
  const now = Date.now();
  return db
    .prepare(`UPDATE sd_jobs SET status=CASE WHEN attempts<2 THEN 'queued' ELSE 'failed' END,
    progress=0, progress_text='渲染超时',error_message=CASE WHEN attempts<2 THEN '' ELSE 'GPU 失联或任务超时' END,
    finished_at=CASE WHEN attempts<2 THEN NULL ELSE ? END,slot=NULL,lease='',remote_id=''
    WHERE status='running' AND (
      (lease LIKE 'direct%' AND (last_progress<? OR started_at<?))
      OR (lease NOT LIKE 'direct%' AND (
        last_progress<? OR started_at<? OR
        (SELECT last_heartbeat_at FROM sd_worker WHERE id='main')<?
      ))
    )`)
    .bind(now, now - 180000, now - 900000, now - 150000, now - 900000, now - 95000)
    .run();
}
