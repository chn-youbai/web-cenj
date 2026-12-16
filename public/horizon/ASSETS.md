# 地平线（Horizon）3D 车辆与解码器资产许可清单 (`public/horizon/`)

本目录包含 `horizon.html`（地平线 · 暮光湖环线 / 潮汐海岸）按需加载的本地 3D 车辆 GLB 模型与 Draco WASM 解码器，均允许随仓库自由分发与离线部署，零商业游戏提取资产、零外部临时直链依赖。

| 文件路径 | 对应车型 / 用途 | 来源与制作方式 | 许可证 |
| :--- | :--- | :--- | :--- |
| `./ferrari.glb` | **458 Italia GT**（中置 V8 经典超跑） | Three.js 官方示例资产（`webgl_materials_car` 开源示例包） | MIT License（Three.js Examples） |
| `./cape_gt.glb` | **岬湾 GT / Cape GT**（原创前置后驱双门跑车：长车头、外扩后翼子板、小鸭尾、双圆四环尾灯、五鳍扩散器与四出排气、10 辐分叉锻造轮毂；v3 重建：真镂空车窗、轮拱衬筒、三件式后视镜、分层灯具；约 788 KB / 806,540 B） | 本仓库使用 Blender 4.0 通过脚本 [`scripts/build_horizon_cars.py`](../../scripts/build_horizon_cars.py) 原创程序化建模导出 | CC0-1.0 / MIT 双许可（仓库原创） |
| `./gravel_rs.glb` | **砾石 RS / Gravel RS**（原创短轴距宽体两厢拉力赛车：机盖进气口与四联拉力射灯、方扩轮拱、直立尾窗、车顶双层尾翼、四轮挡泥板、防滚架内饰与厚壁拉力胎；v3 重建：真镂空车窗、轮拱衬筒、三件式后视镜、分层灯具含 `lights_brake`/`lamp_lenses`；约 797 KB / 816,264 B） | 本仓库使用 Blender 4.0 通过脚本 [`scripts/build_horizon_cars.py`](../../scripts/build_horizon_cars.py) 原创程序化建模导出 | CC0-1.0 / MIT 双许可（仓库原创） |
| `./draco/draco_decoder.wasm`<br>`./draco/draco_wasm_wrapper.js` | Google Draco 几何体本地 WASM 解码器（供 `GLTFLoader` + `DRACOLoader` 离线解码） | Google Draco / Three.js `examples/jsm/libs/draco/gltf/` | Apache-2.0 License |

## 复现与二次编辑命令

在安装了 Blender 4.x（及 `python3-numpy`）的环境下，可在仓库根目录一键重新生成 `cape_gt.glb` 与 `gravel_rs.glb`：

```bash
blender -b -P scripts/build_horizon_cars.py
```

### 节点与材质约定（供 `src/pages/horizon/scene.ts` 对接）
- **坐标系**：glTF 2.0 标准 `Y-up`，车头朝向 `-Z`，车尾朝向 `+Z`，四轮接地面对齐 `Y = 0.0`。
- **独立车轮节点**：`wheel_fl`、`wheel_fr`、`wheel_rl`、`wheel_rr`（枢轴原点严格位于轮轴中心，前轮由外层转向枢轴驱动 `Y` 轴偏航，内层节点绕 `X` 轴滚动）。
- **独立方向盘节点**：`steering_wheel`（随转向输入同步旋转）。
- **材质分层命名**：
  - `body_color`：可换色金属清漆车身（`MeshPhysicalMaterial` clearcoat 实时反射环境天光）
  - `rim_alloy`：可换色锻造/拉力轮毂（绝不污染轮胎橡胶与制动盘）
  - `glass_tinted`：深色半透反射车窗玻璃
  - `tire_rubber`：哑光黑橡胶轮胎
  - `brake_disc` / `brake_caliper`：金属通风刹车盘与卡钳
  - `headlight_lens` / `drl_led`：暖白前大灯与日行灯/拉力射灯
  - `taillight_glass`（节点 `lights_red`）：动态高光尾灯（制动时增亮，松开恢复）
  - `carbon_trim` / `grill_dark` / `chrome_exhaust` / `interior_dark`：碳纤包围、进气格栅、金属排气/防滚架与桶椅内饰
