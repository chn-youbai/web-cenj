# 画室公网通信测试
仅作实验记录。Cloudflare 测试服务已删除。复测脚本通过环境变量 AG、UI、PACE=12 和第一个参数中的测试服务地址运行，live.py 需要另加 forge 参数。worker.js 为本地原型，公网测试增加了进入对象前的临时令牌检查。不得直接用于生产。
- endurance.log 为 Miniflare 六次独立测试。remout、longout 为真实公网中转和模拟引擎。longout 中 probe 为毫秒，36 个请求中位 209 ms。
- cuicheck、fuicheck 为 Chromium 直连本机真实 CPU 引擎，ComfyUI 3345662、Forge dfdcbab。ComfyUI 未安装模板和内嵌文档，首次空工作流目录返回 404。Forge 补装 joblib 后重启。未加载扩散模型。
- liveout 为通过公网固定测试路由读取两个真实引擎首页、测试 PNG 和采样器 JSON。路由为实验映射，不覆盖页面子资源。
- wsout 为 ComfyUI 本地提交 EmptyImage + SaveImage 后，经公网接收工作流事件。sseout 为真实 Gradio 心跳流，非推理进度。
- Cloudflare Workers Analytics 查询快照 99 requests，0 errors。Durable Objects 统计无数据。不能以此推算账单。

本文中的日志名对应独立实验记录，原始日志不随源码发布。单路、双路限速后 4.73 MB 图片本地往返分别为 2.32 和 2.28 秒，公网模拟负载为 3.01 和 3.30 秒。真实 Gradio 4.40 即使加 --no-gradio-queue 仍报告 sse_v3，心跳在 0.34 和 15.34 秒到达。使用 Quick Tunnel 时需要留意 SSE 兼容性。生产站尚未接入这个实验中转。
