# 画室通信模拟实验

仅供本地测试。以 Node 24、Python 3.12、Miniflare/workerd、aiohttp 和 Pillow 运行，模拟两个引擎。测试程序只监听本机，每次自动生成临时认证值。没有连接真实 Cloudflare 账户、Kaggle 或 Drive。

```sh
npm ci
python -m pip install aiohttp Pillow
node run.mjs
SPLIT=0 node run.mjs
PACE=0 node run.mjs
```

SPLIT=1 将图片分给独立 Durable Object 和连接。PACE 默认 12 ms，上传每累计至少 64 KiB 暂停，下载每块暂停。设为零关闭限速，可能出现进度消息堆积并触发断言。客户端从第一条进度起计时，模拟引擎每隔 150 ms 发一条，共 5 条。测试检查消息顺序、数量、首末间隔超过 400 ms。双路及单路实测摘要见 RESULTS.md。结果取决于本机负载。

本实验仅覆盖指定路径、简化认证和协议。图片在 Python 端缓冲。断线时返回错误，由测试客户端重新连接，不自动重发生成请求。未实现生产所需的会话撤销、全链路背压、超时清理、任务去重和完整 HTTP 头转发。请勿部署为公网代理。
