// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { onRequest } from "../edge-functions/api/[[path]]";
import { BACKEND_ORIGIN, storageOrigin } from "../shared/backend";

const site = "https://cenjing.edgeone.dev";
const proxy = (path: string, init?: RequestInit) =>
  onRequest({ request: new Request(site + path, init) });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("EdgeOne 共享云端数据", () => {
  it("保留多层路径、编码、查询参数与分段响应，不传递浏览器 Cookie", async () => {
    const path = "/api/pan-raw/a%20b/c?name=%2B&n=1&n=2";
    const upstream = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(BACKEND_ORIGIN + path);
      const headers = new Headers(init.headers);
      expect(headers.get("range")).toBe("bytes=0-2");
      expect(headers.has("cookie")).toBe(false);
      expect(headers.has("host")).toBe(false);
      expect(init.body).toBeUndefined();
      return new Response("abc", {
        status: 206,
        headers: {
          "content-range": "bytes 0-2/10",
          "set-cookie": "example=1",
          "cache-control": "public",
        },
      });
    });
    vi.stubGlobal("fetch", upstream);
    const res = await proxy(path, {
      headers: { Range: "bytes=0-2", Cookie: "example=1", Host: "example.com" },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 0-2/10");
    expect(res.headers.has("set-cookie")).toBe(false);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await res.text()).toBe("abc");
  });

  it("写操作保留鉴权头和原始字节，交给原后端判断权限", async () => {
    const bytes = new Uint8Array([0, 11, 255]);
    const upstream = vi.fn().mockResolvedValue(new Response("denied", { status: 401 }));
    vi.stubGlobal("fetch", upstream);
    const res = await proxy("/api/voxel?action=ops", {
      method: "POST",
      body: bytes,
      headers: { "X-Admin-Password": "sample", "Content-Type": "application/octet-stream" },
    });
    expect(upstream).toHaveBeenCalledTimes(1);
    const init = upstream.mock.calls[0]?.[1];
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(init.headers.get("X-Admin-Password")).toBe("sample");
    expect(init.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(new Uint8Array(init.body)).toEqual(bytes);
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("denied");
  });

  it("保留预检响应", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*" } }),
        ),
    );
    const res = await proxy("/api/pan", { method: "OPTIONS" });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("只处理 API 路由", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    expect((await proxy("/api/../index.html")).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("上游不可用时返回明确错误且不暴露请求细节", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("debug-details")));
    const res = await proxy("/api/click");
    expect(res.status).toBe(502);
    expect(await res.clone().json()).toMatchObject({ status: "error" });
    expect(await res.text()).not.toContain("debug-details");
  });

  it("仅在 EdgeOne 域名下切换上传和挂载地址", () => {
    expect(storageOrigin(site)).toBe(BACKEND_ORIGIN);
    expect(storageOrigin("https://cenjing.zh-cn.edgeone.cool")).toBe(BACKEND_ORIGIN);
    for (const origin of ["http://localhost:5173", BACKEND_ORIGIN, "https://other.example"]) {
      expect(storageOrigin(origin)).toBe(origin);
    }
  });
});

it("仅为画室转发管理员会话", async () => {
  const cookie = "sd_admin=12345678-aaaa-bbbb-cccc-123456789abc";
  const upstream = vi.fn(async (_url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get("Cookie")).toBe(cookie);
    return new Response("ok", { headers: { "Set-Cookie": `${cookie}; HttpOnly; Secure` } });
  });
  vi.stubGlobal("fetch", upstream);
  for (const path of ["/api/sd", "/api/sd-image?id=test"]) {
    const res = await proxy(path, { headers: { Cookie: `other=1; ${cookie}; ignored=3` } });
    expect(res.headers.get("Set-Cookie")).toContain(cookie);
  }
});
