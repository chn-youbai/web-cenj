// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import relay, { Hub } from "../workers/studio/index.js";

afterEach(() => vi.unstubAllGlobals());

it.each(["forge", "comfyui"])(
  "%s 原生中转验证 Pages、连接器握手、浏览器会话与断线",
  async (engine) => {
    const hub = new Hub();
    const env = { ENGINE: engine, HUB: { idFromName: (v) => v, get: () => hub } };
    const send = (path, init) =>
      relay.fetch(new Request(`https://relay.example${path}`, init), env);
    const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    const token = crypto.randomUUID();
    const pages = vi
      .fn(async () => Response.json({ relay: true }))
      .mockResolvedValueOnce(Response.json({ relay: false }));
    vi.stubGlobal("fetch", pages);
    // Node 的 Response 不接受 Workers 专用 101，模拟握手和服务端 socket。
    const NativeResponse = Response;
    vi.stubGlobal(
      "Response",
      class extends NativeResponse {
        constructor(body, init) {
          if (init?.status === 101) {
            super(null, { status: 200 });
            Object.defineProperty(this, "status", { value: 101 });
          } else super(body, init);
        }
      },
    );
    const socket = Object.assign(new EventTarget(), {
      send: vi.fn(),
      accept: vi.fn(),
      close: vi.fn(),
    });
    vi.stubGlobal(
      "WebSocketPair",
      class {
        client = {};
        server = socket;
      },
    );
    const headers = { "X-Gate": key, "X-SD-Worker-Token": token, Upgrade: "websocket" };
    expect((await send("/_studio")).status).toBe(200);
    expect((await send("/_studio/agent", { headers })).status).toBe(403);
    expect(socket.accept).not.toHaveBeenCalled();
    expect((await send("/_studio/agent", { headers })).status).toBe(101);
    expect(pages).toHaveBeenCalledWith(
      "https://web-cenj.pages.dev/api/sd",
      expect.objectContaining({
        redirect: "manual",
        method: "POST",
        headers: expect.objectContaining({ "X-SD-Worker-Token": token }),
        body: JSON.stringify({ action: "worker_relay", engine }),
      }),
    );
    expect(socket.send).toHaveBeenCalledWith("ready");
    socket.dispatchEvent(new MessageEvent("message", { data: "ping" }));
    expect(socket.send).toHaveBeenLastCalledWith("pong");
    const session = await send("/_studio", {
      method: "POST",
      body: key,
      headers: { "Content-Length": "64", "X-Embed": "1" },
    });
    expect(session.status).toBe(204);
    const cookie = session.headers.get("set-cookie");
    expect(cookie).toContain("HttpOnly; Secure; SameSite=None; Partitioned");
    const browser = { headers: { Cookie: cookie.split(";")[0] } };
    expect((await send("/_studio/check", browser)).status).toBe(204);
    expect((await send("/_studio/check")).status).toBe(403);
    const inFlight = send("/", browser);
    socket.dispatchEvent(new Event("close"));
    expect((await inFlight).status).toBe(502);
    expect((await send("/_studio/check", browser)).status).toBe(503);
  },
);
