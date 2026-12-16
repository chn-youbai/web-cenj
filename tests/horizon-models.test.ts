import { HorizonScene } from "@/pages/horizon/scene";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";

// 只装配车模所需的 Three.js 节点，避免单元测试依赖 WebGL 上下文。
function createScene() {
  const ghostRoot = new THREE.Group();
  const carTiltGroup = new THREE.Group();
  const scene: HorizonScene = Object.assign(Object.create(HorizonScene.prototype), {
    carTiltGroup,
    ghostRoot,
    ghostLoadSeq: 0,
    loadSeq: 0,
    protectedMaterials: new Set(),
    protectedTextures: new Set(),
  });
  return { scene, ghostRoot, carTiltGroup };
}

function model(name: string) {
  const root = new THREE.Group();
  root.name = name;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  root.add(mesh);
  return { root, mesh };
}

describe("地平线车模加载", () => {
  it("切回当前车后释放迟到的车模，并保留最后一次选择", async () => {
    const { scene, carTiltGroup } = createScene();
    const current = model("458");
    const late = model("GT");
    const dispose = vi.spyOn(late.mesh.geometry, "dispose");
    scene.customGltfLoader = async () => current.root;
    await scene.loadVehicleModel("ferrari_458");
    let finish!: (car: THREE.Group) => void;
    scene.customGltfLoader = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const pending = scene.loadVehicleModel("cape_gt");
    await scene.loadVehicleModel("ferrari_458");
    finish(late.root);
    expect((await pending).superseded).toBe(true);
    expect(scene.getLoadedModelId()).toBe("ferrari_458");
    expect(carTiltGroup.children).toContain(current.root);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("首次失败后可以反复重试，已有真车时失败会保留它", async () => {
    const { scene, carTiltGroup } = createScene();
    const gt = model("GT");
    const loader = vi
      .fn<() => Promise<THREE.Group>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(gt.root)
      .mockRejectedValueOnce(new Error("offline"));
    scene.customGltfLoader = loader;
    expect((await scene.loadVehicleModel("cape_gt")).ok).toBe(false);
    expect(scene.getLoadedModelId()).toBeNull();
    expect((await scene.loadVehicleModel("cape_gt")).ok).toBe(false);
    expect((await scene.loadVehicleModel("cape_gt")).ok).toBe(true);
    expect((await scene.loadVehicleModel("gravel_rs")).keptPrevious).toBe(true);
    expect(scene.getLoadedModelId()).toBe("cape_gt");
    expect(carTiltGroup.children).toContain(gt.root);
    expect(loader).toHaveBeenCalledTimes(4);
  });

  it("按最佳圈车型加载幽灵，同车型复用几何且单独释放材质", async () => {
    const { scene, ghostRoot } = createScene();
    const gt = model("GT");
    const rs = model("RS");
    const dispose = vi.spyOn(gt.mesh.geometry, "dispose");
    const loader = vi.fn(async (path: string) =>
      path.endsWith("gravel_rs.glb") ? rs.root : gt.root,
    );
    scene.customGltfLoader = loader;
    await scene.loadVehicleModel("cape_gt");
    await scene.setGhostModel("gravel_rs");
    expect(ghostRoot.children[0]?.name).toBe("RS");
    expect(scene.getLoadedModelId()).toBe("cape_gt");
    await scene.setGhostModel("cape_gt");
    const ghost = ghostRoot.children[0]?.children[0] as THREE.Mesh;
    expect(ghost.material).not.toBe(gt.mesh.material);
    expect(ghost.geometry).toBe(gt.mesh.geometry);
    await scene.setGhostModel(null);
    expect(ghostRoot.children).toHaveLength(0);
    expect(dispose).not.toHaveBeenCalled();
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("关闭回放或换图后忽略旧幽灵，加载失败后可重新准备", async () => {
    const { scene, ghostRoot } = createScene();
    const late = model("old");
    const dispose = vi.spyOn(late.mesh.geometry, "dispose");
    const replacement = model("new");
    scene.customGltfLoader = vi
      .fn<() => Promise<THREE.Group>>()
      .mockResolvedValueOnce(late.root)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(replacement.root);
    const pending = scene.setGhostModel("cape_gt");
    await scene.setGhostModel(null);
    await pending;
    expect(dispose).toHaveBeenCalledOnce();
    await scene.setGhostModel("gravel_rs");
    expect(ghostRoot.children).toHaveLength(0);
    await scene.setGhostModel("gravel_rs");
    expect(ghostRoot.children[0]?.name).toBe("new");
  });
});
