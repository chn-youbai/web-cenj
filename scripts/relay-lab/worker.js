// Local protocol experiment only. One object per simulated session.
export default {
	fetch(r, e) {
		return e.HUB.get(
			e.HUB.idFromName(
				e.SPLIT === "1" &&
					["/bulk", "/forge/image"].includes(new URL(r.url).pathname)
					? "bulk"
					: "control",
			),
		).fetch(r);
	},
};
function pair() {
	const [a, b] = Object.values(new WebSocketPair());
	b.accept();
	return [new Response(null, { status: 101, webSocket: a }), b];
}
function chunk(id, data) {
	let x = new Uint8Array(data.byteLength + 4);
	new DataView(x.buffer).setUint32(0, id);
	x.set(new Uint8Array(data), 4);
	return x;
}
export class Hub {
	constructor(ctx, env) {
		this.env = env;
		this.pending = new Map();
		this.seq = 0;
	}
	async fetch(r) {
		const path = new URL(r.url).pathname;
		const agent = ["/agent", "/bulk"].includes(path);
		if (
			r.headers.get("authorization") !==
			"Bearer " + (agent ? this.env.AG : this.env.UI)
		)
			return new Response(null, { status: 403 });
		if (agent) {
			if (this.link) return new Response(null, { status: 409 });
			const [resp, s] = pair();
			this.link = s;
			s.addEventListener("message", (ev) => {
				const x =
					typeof ev.data === "string"
						? JSON.parse(ev.data)
						: {
								id: new DataView(ev.data).getUint32(0),
								data: ev.data.slice(4),
							};
				this.pending.get(x.id)?.(x);
			});
			const lost = () => {
				if (this.link !== s) return;
				this.link = null;
				for (const f of this.pending.values()) f({ lost: true });
				this.pending.clear();
			};
			s.addEventListener("close", () => {
				s.close(1000);
				lost();
			});
			s.addEventListener("error", lost);
			return resp;
		}
		if (!/^\/(forge|comfy)\/(index|events|image|ws|generate)$/.test(path))
			return new Response(null, { status: 404 });
		const s = this.link;
		if (!s) return new Response(null, { status: 503 });
		const id = ++this.seq;
		const send = (obj) => s.send(JSON.stringify({ id, ...obj }));
		const close = () => this.pending.delete(id);
		if (path.endsWith("/ws")) {
			const [resp, w] = pair();
			this.pending.set(id, (x) => {
				if (x.lost || x.end) {
					close();
					w.close(1011, "link lost");
				} else w.send(x.text ?? x.data);
			});
			send({ path, ws: true });
			w.addEventListener("message", (e) =>
				typeof e.data === "string"
					? send({ text: e.data })
					: s.send(chunk(id, e.data)),
			);
			w.addEventListener("close", () => {
				w.close(1000);
				if (close()) send({ end: true });
			});
			return resp;
		}
		let resolve, stream;
		const ready = new Promise((ok) => (resolve = ok));
		this.pending.set(id, (x) => {
			if (x.lost) {
				if (stream) stream.error(Error("offline"));
				else resolve(new Response(null, { status: 502 }));
				close();
			} else if (x.status) {
				const body = new ReadableStream({
					start(c) {
						stream = c;
					},
					cancel() {
						close();
					},
				});
				resolve(
					new Response(body, {
						status: x.status,
						headers: { "content-type": x.type },
					}),
				);
			} else if (x.end) {
				stream.close();
				close();
			} else stream.enqueue(new Uint8Array(x.data));
		});
		send({ path, method: r.method });
		let sent = 0;
		if (r.body)
			for await (const buf of r.body) {
				for (let i = 0; i < buf.length; i += 65536) {
					s.send(chunk(id, buf.subarray(i, i + 65536)));
					sent += Math.min(buf.length - i, 65536);
					if (+this.env.PACE && sent >= 65536) {
						sent = 0;
						await new Promise((ok) => setTimeout(ok, +this.env.PACE));
					}
				}
			}
		send({ end: true });
		return ready;
	}
}
