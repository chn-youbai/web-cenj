import aiohttp, asyncio,io
from PIL import Image
async def run():
 async with aiohttp.ClientSession('http://127.0.0.1:18188') as s:
  async with s.ws_connect('/ws?clientId=lab') as ws:
   print((await ws.receive_json())['type'])
   job={'client_id':'lab','prompt':{'1':{'class_type':'EmptyImage','inputs':{'width':320,'height':192,'batch_size':1,'color':1193046}},'2':{'class_type':'SaveImage','inputs':{'images':['1',0],'filename_prefix':'lab'}}}}
   r=await s.post('/prompt',json=job)
   info=await r.json()
   print(info)
   pid=info['prompt_id']
   while True:
    m=await ws.receive_json()
    print(m['type'])
    if m['type']=='execution_success':break
   await asyncio.sleep(.3)
   out=(await (await s.get('/history/'+pid)).json())[pid]['outputs']['2']['images'][0]
   data=await (await s.get('/view',params={k:out[k] for k in ('filename','subfolder','type')})).read()
   im=Image.open(io.BytesIO(data))
   assert im.size==(320,192) and im.getpixel((1,1))==(18,52,86)
   print('PNG OK',len(data))
asyncio.run(asyncio.wait_for(run(),30))
