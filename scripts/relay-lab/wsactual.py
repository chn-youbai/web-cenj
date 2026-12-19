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
        target = engines[x["path"]]
        if x.get("ws"):
            async with s.ws_connect(target) as w:
                async for m in w:
                    if isinstance(m.data,str):
                        await link.send_json(dict(id=idx,text=m.data))
                    else:
                        await link.send_bytes(struct.pack(">I",idx)+m.data)
            return
        assert x["method"]=="GET"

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
 async with h.ClientSession(trust_env=True) as s:
  link=await s.ws_connect(url+'/agent',headers=auth('AG'))
  task=a.create_task(agent(s,link,{'/comfy/ws':'http://127.0.0.1:18188/ws?clientId=lab'}))
  async with s.ws_connect(url+'/comfy/ws',headers=ui) as w:
   print((await w.receive_json())['type'])
   job={'client_id':'lab','prompt':{'1':{'class_type':'EmptyImage','inputs':{'width':320,'height':192,'batch_size':1,'color':123456}},'2':{'class_type':'SaveImage','inputs':{'images':['1',0],'filename_prefix':'relaytest'}}}}
   r=await s.post('http://127.0.0.1:18188/prompt',json=job)
   pid=(await r.json())['prompt_id']
   while True:
    m=await w.receive_json()
    print(m['type'])
    if m['type']=='execution_success':
     assert m['data']['prompt_id']==pid
     break
  await link.close()
  await task
  print('PASS real ComfyUI events')
a.run(a.wait_for(main(),30))
