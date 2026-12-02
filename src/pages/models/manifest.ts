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
    id: "demo",
    title: "示例展品 · 几何晶格",
    subtitle: "占位演示场景（等待放入你的 Three.js 模型）· 拖拽旋转 · 滚轮缩放",
    entryUrl: "./models/demo/index.html",
  },
];
