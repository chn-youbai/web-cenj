import { DEFAULT_CORS_HEADERS } from "../../functions/_lib/http";
import { BACKEND_ORIGIN } from "../../shared/backend";

const forwardedHeaders = [
  ...DEFAULT_CORS_HEADERS["Access-Control-Allow-Headers"]!.split(", "),
  "Accept",
  "Origin",
  "If-None-Match",
  "If-Modified-Since",
  "If-Range",
  "Access-Control-Request-Method",
  "Access-Control-Request-Headers",
];

// EdgeOne 入口只代理 API，数据库绑定与权限校验均留在 Cloudflare Pages。
export async function onRequest({ request }: { request: Request }): Promise<Response> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/")) return new Response(null, { status: 404 });

  const target = new URL(BACKEND_ORIGIN);
  target.pathname = url.pathname;
  target.search = url.search;
  const headers = new Headers();
  for (const name of forwardedHeaders) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const studio = ["/api/sd", "/api/sd-image"].includes(url.pathname);
  const cookie = request.headers
    .get("Cookie")
    ?.match(/(?:^|; *)sd_admin=[a-f0-9-]+/)?.[0]
    .replace(/^; */, "");
  if (studio && cookie) headers.set("Cookie", cookie);
  headers.set("Accept-Encoding", "identity");

  try {
    const { method } = request;
    const response = await fetch(target.href, {
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer(),
      redirect: "manual",
    });
    const outgoing = new Headers(response.headers);
    if (!studio || !outgoing.get("set-cookie")?.startsWith("sd_admin="))
      outgoing.delete("set-cookie");
    outgoing.set("Cache-Control", "private, no-store");
    return new Response(response.body, { status: response.status, headers: outgoing });
  } catch {
    return new Response(JSON.stringify({ status: "error", message: "暂时无法连接云端服务" }), {
      status: 502,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
}
