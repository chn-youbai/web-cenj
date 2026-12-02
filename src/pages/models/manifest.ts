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
];
