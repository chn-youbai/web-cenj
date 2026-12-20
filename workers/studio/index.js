// Deploy separately for each engine so root-relative paths and cookies stay isolated.
const policy = {
  "Cache-Control": "private, no-store",
  "Content-Security-Policy": "frame-ancestors https://web-cenj.pages.dev",
  "Referrer-Policy": "no-referrer",
};
const status = (code) => new Response(null, { status: code, headers: policy });
const valid = /^[a-f0-9]{64}$/;
const gate = "/_studio";
const agent = "/_studio/agent";
const bootstrap = `<meta charset=utf-8><body>正在连接画室…<script>
const key=location.hash.slice(1)
history.replaceState(null,"","/_studio")
fetch("/_studio",{method:"POST",body:key,headers:{"X-Embed":top===window?"0":"1"}})
.then(r=>r.ok?fetch("/_studio/check"):r).then(r=>{
if(r.ok)location.replace("/")
else document.body.textContent="会话不可用，请回画室重新打开或使用独立窗口。"
}).catch(()=>document.body.textContent="连接失败，请回画室重试。")
</script>`;
export default {
  async fetch(r, e) {
    const u = new URL(r.url);
    if (
      r.headers.has("service-worker") ||
      (r.headers.has("origin") && r.headers.get("origin") !== u.origin)
    )
      return status(403);
    if (u.pathname === agent) {
      const token = r.headers.get("X-SD-Worker-Token");
      if (
        !token ||
        !valid.test(r.headers.get("X-Gate") || "") ||
        r.headers.get("Upgrade")?.toLowerCase() !== "websocket"
      )
        return status(403);
      const check = await fetch("https://web-cenj.pages.dev/api/sd", {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/json", "X-SD-Worker-Token": token },
        body: JSON.stringify({ action: "worker_relay", engine: e.ENGINE }),
      });
      if (!check.ok || (await check.json()).relay !== true) return status(403);
    } else if (u.pathname === gate && r.method === "GET") {
      return new Response(bootstrap, {
        headers: { ...policy, "Content-Type": "text/html;charset=utf-8" },
      });
    } else if (u.pathname !== gate && !r.headers.get("Cookie")?.includes("__Host-studio="))
      return status(403);
    return e.HUB.get(e.HUB.idFromName("current")).fetch(r);
  },
};
function pair() {
  const [a, b] = Object.values(new WebSocketPair());
  b.accept();
  return [new Response(null, { status: 101, webSocket: a }), b];
}
function binary(id, data) {
  const frame = new Uint8Array(4 + data.byteLength);
  new DataView(frame.buffer).setUint32(0, id);
  frame.set(new Uint8Array(data), 4);
  return frame;
}
export class Hub {
  pending = new Map();
  seq = 0;
  attach(r) {
    const [resp, s] = pair();
    this.drop?.();
    this.socket = s;
    this.key = r.headers.get("X-Gate");
    const drop = () => {
      if (this.socket !== s) return;
      this.socket = null;
      this.key = null;
      for (const f of [...this.pending.values()]) f({ lost: true });
      this.pending.clear();
      try {
        s.close(1000);
      } catch {}
    };
    this.drop = drop;
    s.addEventListener("close", drop);
    s.addEventListener("error", drop);
    s.addEventListener("message", (ev) => {
      if (this.socket !== s) return;
      try {
        if (ev.data === "ping") {
          s.send("pong");
          return;
        }
        const x =
          typeof ev.data === "string"
            ? JSON.parse(ev.data)
            : { id: new DataView(ev.data).getUint32(0), data: ev.data.slice(4) };
        this.pending.get(x.id)?.(x);
      } catch {
        drop();
      }
    });
    s.send("ready");
    return resp;
  }
  async fetch(r) {
    const u = new URL(r.url);
    if (u.pathname === agent) return this.attach(r);
    const s = this.socket;
    if (!s) return status(503);
    if (u.pathname === gate) {
      if (
        r.method !== "POST" ||
        Number(r.headers.get("Content-Length") || 0) !== 64 ||
        (await r.text()) !== this.key
      )
        return status(403);
      const same = r.headers.get("X-Embed") === "1" ? "None; Partitioned" : "Strict";
      return new Response(null, {
        status: 204,
        headers: {
          ...policy,
          "Set-Cookie": `__Host-studio=${this.key}; Path=/; Max-Age=3600; HttpOnly; Secure; SameSite=${same}`,
        },
      });
    }
    if (!r.headers.get("Cookie")?.split(/; */).includes(`__Host-studio=${this.key}`))
      return status(403);
    if (u.pathname === "/_studio/check") return status(204);
    if (this.pending.size >= 384) return status(429);
    if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].includes(r.method))
      return status(405);
    if (Number(r.headers.get("Content-Length")) > 32 * 1024 ** 2) return status(413);
    const id = ++this.seq;
    const send = (x) => s.send(JSON.stringify({ id, ...x }));
    let timer = null;
    const close = () => {
      clearTimeout(timer);
      return this.pending.delete(id);
    };
    const cancel = () => {
      if (close() && this.socket === s) send({ cancel: true });
    };
    const path = u.pathname + u.search;
    if (r.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const [resp, w] = pair();
      this.pending.set(id, (x) => {
        if (x.lost || x.end) {
          close();
          w.close(1011, "engine disconnected");
        } else w.send(x.text ?? x.data);
      });
      send({ path, ws: true });
      w.addEventListener("message", (ev) => {
        if (!this.pending.has(id)) return;
        if (typeof ev.data === "string") send({ text: ev.data });
        else s.send(binary(id, ev.data));
      });
      w.addEventListener("close", () => {
        cancel();
        w.close(1000);
      });
      w.addEventListener("error", cancel);
      return resp;
    }
    const headers = {};
    for (const name of [
      "content-type",
      "accept",
      "range",
      "if-range",
      "comfy-user",
      "x-gradio-event-id",
    ]) {
      const v = r.headers.get(name);
      if (v) headers[name] = v;
    }
    let resolve;
    let stream;
    const ready = new Promise((ok) => {
      resolve = ok;
    });
    this.pending.set(id, (x) => {
      if (x.lost || x.failed) {
        close();
        if (stream) stream.error(Error("engine unavailable"));
        else resolve(status(502));
      } else if (x.status) {
        const empty = r.method === "HEAD" || [204, 205, 304].includes(x.status);
        const body = empty
          ? null
          : new ReadableStream({
              start(c) {
                stream = c;
              },
              cancel,
            });
        if (x.headers?.["content-type"]?.includes("text/event-stream")) clearTimeout(timer);
        resolve(new Response(body, { status: x.status, headers: { ...x.headers, ...policy } }));
      } else if (x.end) {
        stream?.close();
        close();
      } else if (stream) {
        if (stream.desiredSize < -256) {
          cancel();
          stream.error(Error("slow receiver"));
        } else stream.enqueue(new Uint8Array(x.data));
      }
    });
    timer = setTimeout(() => {
      cancel();
      if (stream) stream.error(Error("timeout"));
      else resolve(status(504));
    }, 600000);
    try {
      send({ path, method: r.method, headers });
      let size = 0;
      if (r.body)
        for await (const buf of r.body) {
          size += buf.length;
          if (size > 32 * 1024 ** 2) {
            cancel();
            return status(413);
          }
          for (let i = 0; i < buf.length; i += 65536) {
            if (!this.pending.has(id)) return ready;
            s.send(binary(id, buf.subarray(i, i + 65536)));
            if (buf.length >= 32768) await new Promise((ok) => setTimeout(ok, 4));
          }
        }
      send({ end: true });
    } catch {
      cancel();
      return status(502);
    }
    return ready;
  }
}
