import * as THREE from "three";

const wheels = ["wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr"] as const;

/** 展厅原件原样保留，只在驶入地平线时建立可转向的轮组。 */
export function prepareConceptCar(model: THREE.Group): void {
  const originalNames = ["WheelFrontL", "WheelFrontR", "WheelRearL", "WheelRearR"];
  model.updateMatrixWorld(true);
  const axis = new THREE.Vector3();
  const orientation = new THREE.Quaternion();
  const correction = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);

  for (const [index, name] of wheels.entries()) {
    const original = model.getObjectByName(originalNames[index] ?? "");
    if (!original) throw new Error("概念车缺少轮组");
    const pivot = new THREE.Group();
    pivot.name = name;
    pivot.position.copy(model.worldToLocal(original.getWorldPosition(new THREE.Vector3())));
    model.add(pivot);
    pivot.attach(original);

    // 概念车原展姿前轮已转向 30°。先把轮轴摆正，再交给驾驶动画。
    axis.set(1, 0, 0).applyQuaternion(original.getWorldQuaternion(orientation));
    correction.setFromAxisAngle(up, Math.atan2(axis.z, axis.x));
    original.quaternion.premultiply(correction);
  }
}

function findRoot(parents: Uint32Array, id: number): number {
  let node = id;
  while (parents[node] !== node) {
    const parent = parents[node] ?? node;
    parents[node] = parents[parent] ?? parent;
    node = parent;
  }
  return node;
}

/** Toy Car 的单张网格包含互不相连的轮胎、轮盖和车身。按连通块分组可保留 UV 接缝。 */
export function prepareToyCar(model: THREE.Group): void {
  const mesh = model.getObjectByName("ToyCar");
  if (!(mesh instanceof THREE.Mesh)) throw new Error("玩具车缺少车身网格");
  const geometry: THREE.BufferGeometry = mesh.geometry;
  const positions = geometry.getAttribute("position");
  const index = geometry.getIndex();
  if (!positions || !index) throw new Error("玩具车缺少索引");

  const parents = Uint32Array.from({ length: positions.count }, (_, i) => i);
  const seen = new Map<string, number>();
  const point = new THREE.Vector3();
  for (let i = 0; i < positions.count; i++) {
    const key = `${Math.round(positions.getX(i) * 1000)},${Math.round(positions.getY(i) * 1000)},${Math.round(positions.getZ(i) * 1000)}`;
    const first = seen.get(key);
    if (first === undefined) seen.set(key, i);
    else parents[i] = first;
  }
  for (let i = 0; i < index.count; i += 3) {
    const root = findRoot(parents, index.getX(i));
    parents[findRoot(parents, index.getX(i + 1))] = root;
    parents[findRoot(parents, index.getX(i + 2))] = root;
  }

  const components = new Map<number, THREE.Box3>();
  for (let i = 0; i < positions.count; i++) {
    const root = findRoot(parents, i);
    let bounds = components.get(root);
    if (!bounds) {
      bounds = new THREE.Box3();
      components.set(root, bounds);
    }
    bounds.expandByPoint(point.fromBufferAttribute(positions, i));
  }

  const wheelIndex = new Map<number, number>();
  const wheelBounds = wheels.map(() => new THREE.Box3());
  for (const [root, bounds] of components) {
    const { min, max } = bounds;
    // 原模型网格的 X 为横向、Y 为前后、-Z 为高度。
    const left = min.x >= 56;
    const right = max.x <= -56;
    const front = min.y >= 105 && max.y <= 162;
    const rear = min.y >= -137 && max.y <= -77;
    if ((!left && !right) || (!front && !rear) || min.z < -65 || max.z > -8) continue;
    const slot = (front ? 0 : 2) + (left ? 0 : 1);
    wheelIndex.set(root, slot);
    wheelBounds[slot]?.union(bounds);
  }

  const subsets = wheels.map((): number[] => []);
  const body: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    const slot = wheelIndex.get(findRoot(parents, index.getX(i)));
    const target = slot === undefined ? body : (subsets[slot] ?? body);
    target.push(index.getX(i), index.getX(i + 1), index.getX(i + 2));
  }
  if (subsets.some((subset) => subset.length === 0)) throw new Error("玩具车轮组拆分失败");

  const fabric = model.getObjectByName("Fabric");
  if (fabric instanceof THREE.Mesh) {
    fabric.removeFromParent();
    fabric.geometry.dispose();
    const materials = Array.isArray(fabric.material) ? fabric.material : [fabric.material];
    for (const material of materials) {
      if ("map" in material && material.map instanceof THREE.Texture) material.map.dispose();
      if ("sheenColorMap" in material && material.sheenColorMap instanceof THREE.Texture) {
        material.sheenColorMap.dispose();
      }
      material.dispose();
    }
  }

  model.updateMatrixWorld(true);
  for (const [i, name] of wheels.entries()) {
    const bounds = wheelBounds[i];
    const indices = subsets[i];
    if (!bounds || !indices) continue;
    const wheelGeometry = new THREE.BufferGeometry();
    for (const [key, attribute] of Object.entries(geometry.attributes)) {
      wheelGeometry.setAttribute(key, attribute);
    }
    wheelGeometry.setIndex(indices);
    wheelGeometry.boundingBox = bounds;
    wheelGeometry.boundingSphere = bounds.getBoundingSphere(new THREE.Sphere());

    const wheel = mesh.clone(false);
    wheel.geometry = wheelGeometry;
    mesh.parent?.add(wheel);
    const pivot = new THREE.Group();
    pivot.name = name;
    pivot.position.copy(model.worldToLocal(mesh.localToWorld(bounds.getCenter(point))));
    model.add(pivot);
    pivot.attach(wheel);
  }
  geometry.setIndex(body);
}
