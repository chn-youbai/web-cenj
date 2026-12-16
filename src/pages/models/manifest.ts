export interface ModelEntry {
  id: string;
  title: string;
  subtitle: string;
  /** 相对于站点根目录的路径，例如 ./models/<slug>/index.html */
  entryUrl: string;
}

/**
 * 3D 展厅模型清单：
 * 将多文件 HTML + Three.js + .glb/.gltf 资源放入 public/models/<slug>/ 后，
 * 在此数组追加一项即可自动出现在切换栏与 ?model=<id> 路由中。
 */
export const MODELS: readonly ModelEntry[] = [
  {
    id: "signature-pen",
    title: "零伍 · 直液式精密签字笔",
    subtitle: "0.5mm 机械拆解 · 拔帽尾插 · 26 阶控墨观察 · 棉浆纸面实时签名试写",
    entryUrl: "./models/signature-pen/index.html",
  },
  {
    id: "ferrari-458",
    title: "458 Italia",
    subtitle: "地平线 · 中置 V8 超跑",
    entryUrl: "./car-viewer.html?model=ferrari-458",
  },
  {
    id: "cape-gt",
    title: "岬湾 GT",
    subtitle: "地平线 · 双门 GT 跑车",
    entryUrl: "./car-viewer.html?model=cape-gt",
  },
  {
    id: "gravel-rs",
    title: "砾石 RS",
    subtitle: "地平线 · 宽体拉力赛车",
    entryUrl: "./car-viewer.html?model=gravel-rs",
  },
  {
    id: "car-concept",
    title: "Car Concept 概念车",
    subtitle: "Eric Chadwick · CC BY 4.0",
    entryUrl: "./car-viewer.html?model=car-concept",
  },
  {
    id: "toy-car",
    title: "Toy Car 收藏车",
    subtitle: "Guido Odendahl 与 Eric Chadwick · CC0 1.0",
    entryUrl: "./car-viewer.html?model=toy-car",
  },
];
