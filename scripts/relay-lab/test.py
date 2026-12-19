import asyncio as a, sys, os, time, json, struct, io
import aiohttp as h
from aiohttp import web
from aiohttp.test_utils import TestServer
from PIL import Image

url = sys.argv[1]
auth = lambda key: dict(Authorization="Bearer " + os.environ[key])
ui = auth("UI")
jobs = 0
started = a.Event()


async def engine(r):
    global jobs
    name = r.app["name"]
    if r.path == "/events":
        resp = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
        await resp.prepare(r)
        for i in range(5):
            await resp.write(f"data: {i}\n\n".encode())
            await a.sleep(0.15)
        return resp
    if r.path == "/ws":
        w = web.WebSocketResponse()
        await w.prepare(r)
        async for m in w:
            if isinstance(m.data, str):
                await w.send_str(name + ":" + m.data)
            else:
                await w.send_bytes(m.data)
        return w
    if r.path == "/image":
        return web.Response(body=await r.read(), content_type="image/png")
    if r.path == "/generate":
        jobs += 1
        started.set()
        await a.sleep(0.3)
    return web.Response(text=name)


def server(name):
    app = web.Application(client_max_size=10 * 1024**2)
    app["name"] = name
    app.router.add_route("*", "/{any}", engine)
    return TestServer(app)


async def agent(s, link, engines):
    queues = {}
    tasks = []

    async def forward(x, q):
        idx = x["id"]
        kind, path = x["path"][1:].split("/")
        target = engines[kind].make_url("/" + path)

        async def send(**kw):
            await link.send_json(dict(id=idx, **kw))

        async def binary(buf):
            await link.send_bytes(struct.pack(">I", idx) + buf)

        if x.get("ws"):
            async with s.ws_connect(target) as w:
                while True:
                    msg = await q.get()
                    if msg.get("end"):
                        break
                    if "text" in msg:
                        await w.send_str(msg["text"])
                    else:
                        await w.send_bytes(msg["data"])
                    m = await w.receive()
                    if isinstance(m.data, str):
                        await send(text=m.data)
                    else:
                        await binary(m.data)
        else:
            body = bytearray()
            while True:
                m = await q.get()
                if m.get("end"):
                    break
                body.extend(m["data"])
            async with s.request(x["method"], target, data=body) as resp:
                await send(status=resp.status, type=resp.content_type)
                async for buf in resp.content.iter_chunked(65536):
                    await binary(buf)
                    if path == "image" and int(os.environ["PACE"]):
                        await a.sleep(int(os.environ["PACE"]) / 1000)
                await send(end=True)
        queues.pop(idx, None)

    try:
        async for m in link:
            x = (
                json.loads(m.data)
                if isinstance(m.data, str)
                else dict(id=int.from_bytes(m.data[:4], "big"), data=m.data[4:])
            )
            if "path" in x:
                q = queues[x["id"]] = a.Queue()
                tasks.append(a.create_task(forward(x, q)))
            else:
                await queues[x["id"]].put(x)
    finally:
        for t in tasks:
            t.cancel()
        await a.gather(*tasks, return_exceptions=True)


async def main():
    async with server("forge") as f, server("comfy") as c, h.ClientSession() as s:

        async def connect(path="/agent"):
            link = await s.ws_connect(url + path, headers=auth("AG"))
            return link, a.create_task(agent(s, link, dict(forge=f, comfy=c)))

        assert (await s.get(url + "/agent", headers=ui)).status == 403
        assert (await s.get(url + "/forge/index")).status == 403
        assert (await s.get(url + "/forge/index", headers=ui)).status == 503
        link, t = await connect()
        assert (await s.get(url + "/forbidden", headers=ui)).status == 404
        print("PASS credentials / offline / route limits")

        async def get(i):
            name = ["forge", "comfy"][i % 2]
            async with s.get(url + "/" + name + "/index", headers=ui) as resp:
                assert await resp.text() == name

        await a.gather(*(get(i) for i in range(20)))
        print("PASS 20 concurrent HTTP requests")
        buf = io.BytesIO()
        Image.frombytes("RGB", (1536, 1024), os.urandom(1536 * 1024 * 3)).save(
            buf, "PNG"
        )
        png = buf.getvalue()

        async def image():
            begin = time.monotonic()
            async with s.post(url + "/forge/image", headers=ui, data=png) as r:
                assert r.content_type == "image/png" and await r.read() == png
            print(
                "PASS PNG roundtrip bytes",
                len(png),
                "seconds",
                round(time.monotonic() - begin, 2),
            )

        async def events():
            times = []
            async with s.get(url + "/forge/events", headers=ui) as r:
                assert r.content_type == "text/event-stream"
                async for line in r.content:
                    if line.strip():
                        assert line.strip() == f"data: {len(times)}".encode()
                        times.append(time.monotonic())
            delta = [round((v - times[0]) * 1000) for v in times]
            print("SSE arrival ms", delta)
            assert len(times) == 5 and times[-1] - times[0] > 0.4

        async def ws():
            async with s.ws_connect(url + "/comfy/ws", headers=ui) as w:
                for i in range(10):
                    await w.send_str(str(i))
                    assert await w.receive_str() == f"comfy:{i}"
                    await w.send_bytes(png[:50000])
                    assert await w.receive_bytes() == png[:50000]
                    await a.sleep(0.04)
            print("PASS WS text and binary x10")

        await events()
        if os.environ["SPLIT"] == "1":
            bulk, bt = await connect("/bulk")
        await a.gather(events(), ws(), image())
        if os.environ["SPLIT"] == "1":
            await bulk.close()
            await bt
        req = a.create_task(s.post(url + "/forge/generate", headers=ui))
        await started.wait()
        await link.close()
        await t
        assert (await req).status == 502
        assert (await s.get(url + "/forge/index", headers=ui)).status == 503
        link, t = await connect()
        await get(1)
        await a.sleep(0.4)
        assert jobs == 1
        await link.close()
        await t
        print("PASS lost response 502, offline 503, reconnect, engine job count", jobs)


a.run(a.wait_for(main(), 20))
