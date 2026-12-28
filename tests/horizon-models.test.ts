import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildCoast } from "@/pages/horizon/coast";
import { HorizonScene } from "@/pages/horizon/scene";
import { TIDAL_COAST_TRACK, getRoadSampleAt } from "@/pages/horizon/world-data";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";

// 只装配车模所需的 Three.js 节点，避免单元测试依赖 WebGL 上下文。
function createScene() {
  const ghostRoot = new THREE.Group();
  const carTiltGroup = new THREE.Group();
  const bodyMaterial = new THREE.MeshPhysicalMaterial();
  const rimMaterial = new THREE.MeshStandardMaterial();
  const tailLightMaterial = new THREE.MeshStandardMaterial();
  const brakeLightMaterial = new THREE.MeshStandardMaterial();
  const scene: HorizonScene = Object.assign(Object.create(HorizonScene.prototype), {
    carTiltGroup,
    ghostRoot,
    ghostLoadSeq: 0,
    loadSeq: 0,
    bodyMaterial,
    rimMaterial,
    tailLightMaterial,
    brakeLightMaterial,
    protectedMaterials: new Set([bodyMaterial, rimMaterial, tailLightMaterial, brakeLightMaterial]),
    protectedTextures: new Set(),
  });
  return {
    scene,
    ghostRoot,
    carTiltGroup,
    bodyMaterial,
    rimMaterial,
    tailLightMaterial,
    brakeLightMaterial,
  };
}

function model(name: string) {
  const root = new THREE.Group();
  root.name = name;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  root.add(mesh);
  return { root, mesh };
}

function parseGlbJson(relPath: string) {
  const buf = readFileSync(resolve(process.cwd(), relPath));
  expect(buf.readUInt32LE(0)).toBe(0x46546c67); // "glTF"
  expect(buf.readUInt32LE(4)).toBe(2);
  const chunkLen = buf.readUInt32LE(12);
  const chunkType = buf.readUInt32LE(16);
  expect(chunkType).toBe(0x4e4f534a); // "JSON"
  const jsonText = buf.subarray(20, 20 + chunkLen).toString("utf8");
  return { sizeBytes: buf.byteLength, gltf: JSON.parse(jsonText) };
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

  it("分离车漆、车窗玻璃、灯罩、位置尾灯、局部刹车灯腔与后视镜镜片材质", async () => {
    const { scene, bodyMaterial, tailLightMaterial, brakeLightMaterial } = createScene();
    const root = new THREE.Group();
    const makePart = (meshName: string, matName: string) => {
      const mat = new THREE.MeshStandardMaterial({ name: matName });
      const m = new THREE.Mesh(new THREE.BoxGeometry(), mat);
      m.name = meshName;
      root.add(m);
      return m;
    };
    const body = makePart("body", "body_color");
    const glass = makePart("glass", "glass_tinted");
    const lens = makePart("lamp_lenses", "taillight_lens");
    const runTail = makePart("lights_red", "taillight_glass");
    const brakeTail = makePart("lights_brake", "taillight_brake");
    const mirror = makePart("mirror_glass", "mirror_glass");

    scene.customGltfLoader = async () => root;
    await scene.loadVehicleModel("gravel_rs");

    expect(body.material).toBe(bodyMaterial);
    expect(runTail.material).toBe(tailLightMaterial);
    expect(brakeTail.material).toBe(brakeLightMaterial);
    expect(glass.material).not.toBe(bodyMaterial);
    expect(glass.castShadow).toBe(false);
    expect(lens.castShadow).toBe(false);
    expect((mirror.material as THREE.MeshStandardMaterial).metalness).toBeGreaterThan(0.9);
  });

  it("砾石 RS 与岬湾 GT 导出 GLB 包含完整车轮枢轴、方向盘、窗框与四层灯组节点", () => {
    for (const rel of ["public/horizon/gravel_rs.glb", "public/horizon/cape_gt.glb"]) {
      const { sizeBytes, gltf } = parseGlbJson(rel);
      expect(sizeBytes).toBeGreaterThan(350_000);
      expect(sizeBytes).toBeLessThan(1_800_000);

      const nodeNames = new Set((gltf.nodes ?? []).map((n: { name?: string }) => n.name));
      for (const reqNode of [
        "body",
        "window_trim",
        "glass",
        "wheel_liners",
        "interior_cabin",
        "mirror_caps",
        "mirror_stalks",
        "mirror_glass",
        "lights_red",
        "lights_brake",
        "lamp_lenses",
        "steering_wheel",
        "wheel_fl",
        "wheel_fr",
        "wheel_rl",
        "wheel_rr",
      ]) {
        expect(nodeNames.has(reqNode), `${rel} missing node ${reqNode}`).toBe(true);
      }

      const matNames = new Set((gltf.materials ?? []).map((m: { name?: string }) => m.name));
      for (const reqMat of [
        "body_color",
        "glass_tinted",
        "rim_alloy",
        "tire_rubber",
        "taillight_glass",
        "taillight_brake",
        "taillight_lens",
        "mirror_glass",
      ]) {
        expect(matNames.has(reqMat), `${rel} missing material ${reqMat}`).toBe(true);
      }
    }
  });
});

it("切图释放实例缓冲，重复引用的材质和贴图只释放一次", () => {
  const { scene } = createScene();
  const group = new THREE.Group();
  const map = new THREE.Texture();
  const material = new THREE.MeshStandardMaterial({ map, emissiveMap: map });
  const geometry = new THREE.BoxGeometry();
  const instanced = new THREE.InstancedMesh(geometry, material, 1);
  group.add(instanced, new THREE.Mesh(geometry, material));
  const disposals = [map, material, geometry, instanced].map((item) => vi.spyOn(item, "dispose"));
  Object.assign(scene, { worldGroup: group });
  (scene as unknown as { clearWorldGroup(): void }).clearWorldGroup();
  expect(group.children).toHaveLength(0);
  for (const spy of disposals) expect(spy).toHaveBeenCalledTimes(1);
});

it("沿潮汐海岸每段中点核对桥底与洞壁连续，确保车道净空", () => {
  const track = TIDAL_COAST_TRACK;
  const group = new THREE.Group();
  buildCoast(group, track, () => 0.5);
  group.updateMatrixWorld(true);
  const shells = group.children.filter((item) => !(item instanceof THREE.InstancedMesh));
  const ray = new THREE.Raycaster();
  function distance(origin: THREE.Vector3, direction: THREE.Vector3) {
    ray.set(origin, direction.normalize());
    return ray.intersectObjects(shells, false)[0]?.distance ?? Number.POSITIVE_INFINITY;
  }
  for (const s of track.samples) {
    const tunnel = track.isTunnelZone(s.zone);
    if (!tunnel && !track.isBridgeZone(s.zone)) continue;
    const next = getRoadSampleAt(s.index + 1, track);
    const point = new THREE.Vector3((s.x + next.x) / 2, (s.y + next.y) / 2 + 1, (s.z + next.z) / 2);
    if (tunnel) {
      const ceiling = distance(point, new THREE.Vector3(0, 1, 0));
      expect(ceiling).toBeGreaterThan(8);
      expect(ceiling).toBeLessThan(9);
      for (const side of [-1, 1]) {
        const wall = distance(point, new THREE.Vector3(s.nx * side, 0, s.nz * side));
        expect(wall).toBeGreaterThan(track.guardrailOffset);
        expect(wall).toBeLessThan(11);
      }
    } else {
      expect(distance(point, new THREE.Vector3(0, -1, 0))).toBeCloseTo(2.6, 1);
    }
  }
});
