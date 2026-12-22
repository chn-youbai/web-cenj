import { ensureSubLinksTable, getClashPayloadJson } from "../_lib/db";
import { type Env, getEnvString } from "../_lib/env";
import { getErrorMessage, noContentOptions } from "../_lib/http";

const DJJC_DOMAINS = ["dash.djjc.cfd", "sub.djjc.cfd", "api.djjc.cfd", "djjc.cfd"];
const CLASH_UA = "ClashMetaForAndroid/v2.11.36";

interface TempLinkRow {
  token: string;
  airport: string;
  expires_at: number | null;
  max_uses: number | null;
  used_count: number;
  revoked: number;
}

function isBajieSubscription(raw: string, isV2ray: boolean): boolean {
  const text = raw.trim();
  if (!text || text.startsWith("<")) return false;
  if (!isV2ray) return /^proxies:[ \t]*(?:\[|\{|(?:#[^\r\n]*)?\r?$)/m.test(text);

  const isNodeList = (value: string) => {
    const nodes = value.trim().split(/\r?\n/);
    return nodes.every((node) =>
      /^(?:ss|ssr|vmess|vless|trojan|hysteria2?|hy2|tuic|socks5?):\/\/\S+$/i.test(node.trim()),
    );
  };
  if (isNodeList(text)) return true;

  try {
    return isNodeList(atob(text.replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    return false;
  }
}

function isIpHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "");
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

async function relayBajie(
  db: D1Database | undefined,
  head: boolean,
  userAgent: string,
  isV2ray: boolean,
): Promise<Response> {
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Access-Control-Allow-Origin": "*",
  });
  const error = (message: string, status: number) =>
    new Response(head ? null : message, { status, headers });
  if (!db) return error("# D1 数据库未绑定，八戒订阅暂不可用\nproxies: []", 503);

  try {
    const cachedSub = await getClashPayloadJson<{ subscribe_url?: string; panel_domain?: string }>(
      db,
      "bajie_sub",
    );
    let rawUpstream = cachedSub?.data.subscribe_url?.trim() || "";
    const cachedPanelDomain = cachedSub?.data.panel_domain?.trim() || "";
    let source: "bajie_sub" | "legacy" = "bajie_sub";
    if (!rawUpstream) {
      try {
        const legacy = await db
          .prepare("SELECT upstream_url FROM private_sub_sources WHERE id = ?")
          .bind("bajie")
          .first<{ upstream_url?: string }>();
        rawUpstream = legacy?.upstream_url?.trim() || "";
        if (rawUpstream) source = "legacy";
      } catch {
        // private_sub_sources table may not exist in fresh D1
      }
    }
    if (!rawUpstream) {
      headers.set("Content-Type", "text/yaml; charset=utf-8");
      return error("# 八戒订阅尚未初始化，请先在 /key 绑定八戒账号并同步\nproxies: []", 404);
    }

    let upstream = new URL(rawUpstream);
    if (upstream.protocol !== "https:" || upstream.username || upstream.password) {
      return error("八戒上游地址配置有误", 502);
    }
    if (isIpHost(upstream.hostname) && cachedPanelDomain) {
      try {
        const panelUrl = new URL(
          /^https?:\/\//i.test(cachedPanelDomain)
            ? cachedPanelDomain
            : `https://${cachedPanelDomain}`,
        );
        if (panelUrl.protocol === "https:" && !isIpHost(panelUrl.hostname)) {
          upstream = new URL(`${panelUrl.origin}${upstream.pathname}${upstream.search}`);
        }
      } catch {
        // keep original upstream so diagnostic headers report host-type ip
      }
    }
    const hostType: "ip" | "domain" = isIpHost(upstream.hostname) ? "ip" : "domain";

    const res = await fetch(upstream.href, {
      // 部分上游给订阅正文标 text/html，HEAD 也需要读取正文才能校验格式。
      method: "GET",
      headers: { "User-Agent": userAgent, Accept: "*/*" },
      // 不跟随上游跳转，避免把订阅令牌发送到其他地址。
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    const contentType = res.headers.get("content-type") || "";
    const body = await res.text();
    if (!res.ok || !isBajieSubscription(body, isV2ray)) {
      headers.set("X-Sub-Upstream-Source", source);
      headers.set("X-Sub-Upstream-Host-Type", hostType);
      headers.set("X-Sub-Upstream-Status", String(res.status));
      const mime = contentType.split(";", 1)[0]?.trim().toLowerCase();
      if (mime && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mime)) {
        headers.set("X-Sub-Upstream-Type", mime);
      }
      if (!res.ok) {
        const cfCode = body.trim().match(/^error code:\s*(\d{3,5})\b/i)?.[1];
        if (cfCode) headers.set("X-Sub-Upstream-CF-Error", cfCode);
      }
      if (res.status >= 300 && res.status < 400 && res.headers.has("location")) {
        try {
          const next = new URL(res.headers.get("location") || "", upstream);
          headers.set(
            "X-Sub-Upstream-Redirect",
            next.origin === upstream.origin ? "same-origin" : "cross-origin",
          );
        } catch {
          headers.set("X-Sub-Upstream-Redirect", "invalid");
        }
      }
      return error(
        hostType === "ip" && res.status === 403
          ? "八戒上游为裸 IP，Cloudflare 边缘拒绝直连，请改用域名订阅地址"
          : "八戒上游未返回有效订阅",
        502,
      );
    }

    headers.set("Content-Type", isV2ray ? "text/plain; charset=utf-8" : "text/yaml; charset=utf-8");
    for (const name of [
      "subscription-userinfo",
      "profile-update-interval",
      "content-disposition",
    ]) {
      const value = res.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (!headers.has("content-disposition")) {
      headers.set("content-disposition", "attachment;filename*=UTF-8''%E5%85%AB%E6%88%92");
    }
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(head ? null : body, { headers });
  } catch {
    return error("暂时无法连接八戒订阅上游", 502);
  }
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const url = new URL(request.url);

  if (request.method === "OPTIONS") {
    return noContentOptions("GET, HEAD, OPTIONS");
  }

  let airportType = (
    url.searchParams.get("type") ||
    url.searchParams.get("airport") ||
    "djjc"
  ).toLowerCase();

  const tempToken = (url.searchParams.get("token") || "").trim();
  if (tempToken) {
    if (!env.DB) {
      return new Response("# D1 数据库未绑定，临时链接不可用\nproxies: []", {
        status: 503,
        headers: { "Content-Type": "text/yaml; charset=utf-8" },
      });
    }
    await ensureSubLinksTable(env.DB);
    const link = await env.DB.prepare(
      "SELECT token, airport, expires_at, max_uses, used_count, revoked FROM sub_temp_links WHERE token = ?",
    )
      .bind(tempToken)
      .first<TempLinkRow>();

    if (!link) {
      return new Response("# 临时私人订阅链接无效或已删除\nproxies: []", {
        status: 403,
        headers: { "Content-Type": "text/yaml; charset=utf-8" },
      });
    }
    if (link.revoked) {
      return new Response("# 该临时私人订阅链接已被手动吊销\nproxies: []", {
        status: 403,
        headers: { "Content-Type": "text/yaml; charset=utf-8" },
      });
    }
    const now = Date.now();
    if (link.expires_at !== null && now > Number(link.expires_at)) {
      return new Response("# 该临时私人订阅链接已过期\nproxies: []", {
        status: 403,
        headers: { "Content-Type": "text/yaml; charset=utf-8" },
      });
    }
    if (link.max_uses !== null && Number(link.used_count) >= Number(link.max_uses)) {
      return new Response("# 该临时私人订阅链接已达到最大使用次数\nproxies: []", {
        status: 403,
        headers: { "Content-Type": "text/yaml; charset=utf-8" },
      });
    }

    airportType = (link.airport || "djjc").toLowerCase();
    if (request.method !== "HEAD") {
      context.waitUntil(
        env.DB.prepare(
          "UPDATE sub_temp_links SET used_count = used_count + 1, last_used_at = ? WHERE token = ?",
        )
          .bind(now, tempToken)
          .run()
          .catch(() => undefined),
      );
    }
  }

  const clientUA = request.headers.get("User-Agent") || "";
  const formatParam = (
    url.searchParams.get("format") ||
    url.searchParams.get("flag") ||
    ""
  ).toLowerCase();
  const isV2rayClient =
    formatParam === "v2ray" ||
    formatParam === "v2rayn" ||
    formatParam === "v2rayng" ||
    formatParam === "base64" ||
    /v2ray|nekobox|nekoray|shadowrocket|quantumult|loon|surge|sing-box/i.test(clientUA);
  const upstreamUA = isV2rayClient
    ? /v2ray|nekobox|nekoray/i.test(clientUA)
      ? clientUA
      : "v2rayN/7.25.6"
    : clientUA.toLowerCase().includes("clash")
      ? clientUA
      : CLASH_UA;

  if (airportType === "bajie") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { Allow: "GET, HEAD, OPTIONS" } });
    }
    return relayBajie(env.DB, request.method === "HEAD", upstreamUA, isV2rayClient);
  }

  if (airportType === "djjc" || airportType === "dingji") {
    const d1Config = await getClashPayloadJson<{ token?: string }>(env.DB, "djjc_config");
    const token = d1Config?.data.token?.trim() || getEnvString(env, "DJJC_TOKEN");

    if (!token) {
      return new Response("# 顶级机场 DJJC_TOKEN 尚未配置\nproxies: []", {
        status: 503,
        headers: { "Content-Type": "text/yaml; charset=utf-8" },
      });
    }

    let upstreamRes: Response | null = null;
    for (const domain of DJJC_DOMAINS) {
      try {
        const upstreamUrl = `https://${domain}/api/v1/client/subscribe?token=${encodeURIComponent(token)}`;
        const res = await fetch(upstreamUrl, {
          method: request.method === "HEAD" ? "HEAD" : "GET",
          headers: {
            "User-Agent": upstreamUA,
            Accept: "*/*",
          },
        });
        if (res.ok) {
          upstreamRes = res;
          break;
        }
      } catch {
        console.warn(`顶级机场域名 ${domain} 探活失败，尝试备用域名...`);
      }
    }

    if (!upstreamRes) {
      return new Response("# 顶级机场所有备选域名暂时均不可达，请稍后重试\nproxies: []", {
        status: 502,
        headers: { "Content-Type": "text/yaml; charset=utf-8" },
      });
    }

    const forwardHeaders = new Headers();
    forwardHeaders.set(
      "Content-Type",
      isV2rayClient
        ? upstreamRes.headers.get("Content-Type") || "text/plain; charset=utf-8"
        : "text/yaml; charset=utf-8",
    );
    forwardHeaders.set("Access-Control-Allow-Origin", "*");
    forwardHeaders.set("Cache-Control", "no-cache, private");

    const userInfoHeader = upstreamRes.headers.get("subscription-userinfo");
    if (userInfoHeader) forwardHeaders.set("subscription-userinfo", userInfoHeader);

    const disposition = upstreamRes.headers.get("content-disposition");
    if (disposition) {
      forwardHeaders.set("content-disposition", disposition);
    } else {
      forwardHeaders.set(
        "content-disposition",
        "attachment;filename*=UTF-8''%E9%A1%B6%E7%BA%A7%E6%9C%BA%E5%9C%BA",
      );
    }

    const updateInterval = upstreamRes.headers.get("profile-update-interval");
    if (updateInterval) forwardHeaders.set("profile-update-interval", updateInterval);

    if (request.method === "HEAD") {
      return new Response(null, { status: 200, headers: forwardHeaders });
    }

    const yamlBody = await upstreamRes.text();
    return new Response(yamlBody, { status: 200, headers: forwardHeaders });
  }

  if (airportType === "vpn07") {
    const vpn07Config = await getClashPayloadJson<{ subscribe_url?: string }>(env.DB, "vpn07_sub");
    const vpn07SubUrl = vpn07Config?.data.subscribe_url?.trim() || "";

    if (!vpn07SubUrl) {
      return new Response(
        "# VPN07 订阅链接尚未初始化，请先在 pan.html 绑定账号并同步\nproxies: []",
        {
          status: 404,
          headers: { "Content-Type": "text/yaml; charset=utf-8" },
        },
      );
    }

    try {
      const res = await fetch(vpn07SubUrl, {
        method: request.method === "HEAD" ? "HEAD" : "GET",
        headers: {
          "User-Agent": upstreamUA,
          Accept: "*/*",
        },
      });

      const forwardHeaders = new Headers();
      forwardHeaders.set(
        "Content-Type",
        isV2rayClient
          ? res.headers.get("Content-Type") || "text/plain; charset=utf-8"
          : "text/yaml; charset=utf-8",
      );
      forwardHeaders.set("Access-Control-Allow-Origin", "*");
      forwardHeaders.set("Cache-Control", "no-cache, private");

      const userInfoHeader = res.headers.get("subscription-userinfo");
      if (userInfoHeader) forwardHeaders.set("subscription-userinfo", userInfoHeader);

      const disposition = res.headers.get("content-disposition");
      if (disposition) forwardHeaders.set("content-disposition", disposition);

      if (request.method === "HEAD") {
        return new Response(null, { status: 200, headers: forwardHeaders });
      }

      const bodyText = await res.text();
      return new Response(bodyText, { status: 200, headers: forwardHeaders });
    } catch (err) {
      return new Response(`# VPN07 拉取节点异常: ${getErrorMessage(err)}\nproxies: []`, {
        status: 502,
        headers: { "Content-Type": "text/yaml; charset=utf-8" },
      });
    }
  }

  return new Response("Unknown airport type", { status: 400 });
};
