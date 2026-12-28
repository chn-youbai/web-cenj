// 潮汐海岸的静态景物。尺寸用米，局部坐标依次为道路右侧、垂直高度、前进距离。
import * as THREE from "three";
import {
  type HorizonTrackData,
  type RoadSample,
  getRoadSampleAt,
  queryClosestRoad,
  yawFromTangent,
} from "./world-data";

function at(s: RoadSample, right: number, height: number, forward = 0) {
  return new THREE.Vector3(
    s.x + s.nx * right + s.tx * forward,
    s.y + height + right * Math.sin(s.bank) + s.ty * forward,
    s.z + s.nz * right + s.tz * forward,
  );
}
const steel = 0x254153;
const chalk = 0xe1e4db;
const safety = 0xe96523;
const light = 0xffedbc;
const sides = [-1, 1];
type Part = { matrix: THREE.Matrix4; color: number };
type Kind = "structure" | "light" | "rock" | "trim";

// 每段按几何类型合批，细小五金不参与阴影贴图。分区保留视锥剔除。
class Scenery {
  private parts = new Map<Kind, Part[]>();
  private object = new THREE.Object3D();
  private add(kind: Kind, color: number) {
    this.object.updateMatrix();
    const parts = this.parts.get(kind) ?? [];
    parts.push({ matrix: this.object.matrix.clone(), color });
    this.parts.set(kind, parts);
  }

  box(
    center: THREE.Vector3,
    color: number,
    w: number,
    h: number,
    d: number,
    yaw = 0,
    kind: Kind = "structure",
  ) {
    this.object.position.copy(center);
    this.object.rotation.set(0, yaw, 0);
    this.object.scale.set(w, h, d);
    this.add(kind, color);
  }

  beam(
    a: THREE.Vector3,
    b: THREE.Vector3,
    color: number,
    width: number,
    height = width,
    kind: Kind = "trim",
  ) {
    this.object.position.lerpVectors(a, b, 0.5);
    this.object.lookAt(b);
    this.object.scale.set(width, height, a.distanceTo(b));
    this.add(kind, color);
  }

  build(group: THREE.Group) {
    for (const [kind, parts] of this.parts) {
      const geometry =
        kind === "rock" ? new THREE.DodecahedronGeometry(1) : new THREE.BoxGeometry();
      const material =
        kind === "light"
          ? new THREE.MeshBasicMaterial({ toneMapped: false })
          : new THREE.MeshStandardMaterial({
              roughness: kind === "rock" ? 0.95 : 0.62,
              metalness: kind === "rock" ? 0 : 0.22,
              flatShading: kind === "rock",
            });
      const batch = new THREE.InstancedMesh(geometry, material, parts.length);
      for (const [index, part] of parts.entries()) {
        batch.setMatrixAt(index, part.matrix);
        batch.setColorAt(index, new THREE.Color(part.color));
      }
      batch.castShadow = kind === "structure" || kind === "rock";
      batch.receiveShadow = kind !== "light";
      batch.computeBoundingSphere();
      group.add(batch);
    }
  }
}

function buildPort(group: THREE.Group, track: HorizonTrackData) {
  const port = new Scenery();
  const span = track.guardrailOffset + 2.3;
  // 两侧承台、斜撑与连续纵梁。留出天窗，将天光引到发车格上方。
  for (let i = 2; i <= 12; i += 2) {
    const s = getRoadSampleAt(i, track);
    const yaw = yawFromTangent(s.tx, s.tz);
    const next = getRoadSampleAt(i + 2, track);
    for (const side of sides) {
      const x = span * side;
      port.box(at(s, x, -0.5), steel, 2.2, 1.3, 2.2, yaw);
      port.box(at(s, x, 0.6), 0x687987, 1.35, 1.3, 1.35, yaw);
      port.box(at(s, x, 1.18), safety, 1.4, 0.33, 1.4, yaw);
      port.box(at(s, x, 4.45), steel, 0.6, 6.6, 0.65, yaw);
      port.beam(at(s, x, 4.9), at(s, x * 0.72, 7.25), steel, 0.34);
      port.beam(at(s, x, 7.3), at(s, 0, 8.36), steel, 0.34);
      port.beam(at(s, x, 8.3), at(s, 0, 9.36), chalk, 0.28);
      for (let j = 0; j < 8; j++) {
        const point = (k: number) => at(s, x * (1 - k / 8), 7.3 + (k * 1.06) / 8 + (k % 2));
        port.beam(point(j), point(j + 1), steel, 0.14);
      }
      if (i === 12) continue;
      for (const [offset, y, w, h, color] of [
        [1, 8.27, 0.42, 0.64, safety],
        [0.66, 8.68, 7.6, 0.32, 0x8fa3ae],
        [0.33, 8.32, 0.28, 0.6, steel],
        [0.33, 8, 0.19, 0.09, light],
      ] as const) {
        port.beam(
          at(s, x * offset, y),
          at(next, x * offset, y),
          color,
          w,
          h,
          color === light ? "light" : "structure",
        );
      }
      port.beam(at(s, x, 5.1), at(s, x, 7.8, 4.6), steel, 0.28);
      port.beam(at(next, x, 5.1), at(next, x, 7.8, -4.6), steel, 0.28);
    }
  }
  const colors = [0x117da1, 0xba4424, 0x128b87, 0xdeb05d, 0x364c69];
  for (let i = 0; i < 12; i++) {
    const s = getRoadSampleAt(3 + i * 3, track);
    const yaw = yawFromTangent(s.tx, s.tz);
    const x = 15 + (i % 3) * 1.5;
    port.box(at(s, x, -1.3), 0x657782, 5, 2.5, 14, yaw);
    for (let tier = 0; tier < 1 + ((i * 2) % 3); tier++) {
      const y = 1.34 + tier * 2.7;
      const color = colors[(i + tier * 2) % colors.length] ?? steel;
      port.box(at(s, x, y), color, 2.6, 2.65, 12.2, yaw);
      // 面向来车的双门、锁杆与长侧面波纹
      for (const u of [-1.24, -0.64, 0, 0.64, 1.24]) {
        port.box(
          at(s, x + u, y, -6.14),
          Math.abs(u) === 0.64 ? chalk : steel,
          0.087,
          2.61,
          0.09,
          yaw,
          "trim",
        );
      }
      for (const sign of sides) {
        port.box(at(s, x, y + sign * 1.25, -6.14), steel, 2.6, 0.13, 0.09, yaw, "trim");
        port.box(at(s, x + sign * 0.7, y - 0.54, -6.22), chalk, 0.42, 0.09, 0.07, yaw, "trim");
      }
      for (let j = 0; j < 23; j++)
        port.box(at(s, x - 1.31, y, j * 0.51 - 5.6), color, 0.13, 2.44, 0.22, yaw, "trim");
    }
  }
  for (const crane of track.harborCranes ?? []) {
    const point = (x: number, y: number, z: number) =>
      new THREE.Vector3(x, y, z)
        .applyAxisAngle(new THREE.Vector3(0, 1, 0), crane.yaw)
        .add(new THREE.Vector3(crane.x, crane.y, crane.z));
    port.box(point(0, -1.8, 0), 0x62737c, 46, 3.6, 20, crane.yaw);
    for (const side of sides) {
      const x = 7 * side;
      for (const z of [-4.5, 4.5]) {
        port.box(point(x, 1, z), steel, 2.2, 2.1, 2.2);
        port.beam(point(x, 1, z), point(x * 0.7, 26, 0), safety, 1.1, 1.1, "structure");
      }
      port.box(point(x * 0.7, 26, -6), safety, 1.2, 1.7, 44, crane.yaw);
      port.box(point(x * 0.7, 31, 0), safety, 0.8, 10, 0.8, crane.yaw);
      for (const z of [-27, -16, 14])
        port.beam(point(x * 0.7, 36, 0), point(x * 0.7, 26, z), steel, 0.17);
      port.beam(point(side * 2, 25, -19), point(side * 2, 15, -19), steel, 0.16);
    }
    port.box(point(0, 15, -19), 0xf2ad37, 6, 0.94, 2.6);
    port.box(point(0, 36, 0), chalk, 11, 1, 1);
    port.box(point(0, 26, 10), steel, 11.5, 3.8, 7);
    port.box(point(0, 26, -2), safety, 11, 1.4, 17);
    port.box(point(0, 24, 3), chalk, 4.6, 3.3, 5.2);
    port.box(point(0, 24.3, 3), 0x20516c, 4.7, 1.75, 5.3);
  }
  port.build(group);
}

// 相邻道路采样共享断面端点，坡度和弯道变化时面板不会裂开。
class Panels {
  private positions: number[] = [];
  private colors: number[] = [];
  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, tint: number) {
    const color = new THREE.Color(tint);
    for (const p of [a, b, c, b, d, c]) {
      this.positions.push(p.x, p.y, p.z);
      this.colors.push(color.r, color.g, color.b);
    }
  }
  build(group: THREE.Group) {
    if (!this.positions.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    );
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    group.add(mesh);
  }
}

function buildBluffs(group: THREE.Group, track: HorizonTrackData, rand: () => number) {
  const bands = [
    0x877d72, 0xd4cbb8, 0xa89984, 0xe3dccd, 0xcac4b6, 0xf1ecdd, 0xb6a78d, 0xd8d4c5, 0x849063,
  ];
  const cliff = new Panels();
  const section = new Scenery();
  let previous: THREE.Vector3[] = [];
  for (const s of track.samples) {
    if (s.zone !== "cliff_climb" && s.zone !== "twin_hairpins") continue;
    const height = 17 + 5 * Math.sin(s.index * 0.19) + rand() * 4;
    const base = 14.8 + rand() * 2 + 1.3 * Math.sin(s.index * 0.6);
    const foot = at(s, base, 0);
    if (queryClosestRoad(foot.x, foot.z, undefined, track).distance < 12) {
      previous = [];
      continue;
    }
    const profile = [at(s, base, -3)];
    for (const [i, color] of bands.entries()) {
      const y = (height * (i + 1)) / bands.length + rand() * 0.85;
      const ledge = base + y * 0.26 + (i % 2 ? 0.3 : 1.1) + rand() * 0.85;
      profile.push(at(s, ledge, y), at(s, ledge + 0.3 + rand() * 1.3, y + 0.35));
      const j = i * 2;
      const a = profile[j];
      const b = profile[j + 1];
      const c = profile[j + 2];
      const u = previous[j];
      const v = previous[j + 1];
      const w = previous[j + 2];
      if (a && b && c && u && v && w) {
        cliff.quad(a, b, u, v, color);
        cliff.quad(b, c, v, w, i === 8 ? 0x72834f : 0xa89f90);
      }
    }
    previous = profile;
    if (rand() < 0.57)
      section.box(at(s, base + 1.5, 3), 0xbdb19a, 3, 5.8, 4 + rand() * 5, rand() * 3, "rock");
    for (let i = 0; i < 5; i++) {
      const scale = 0.5 + rand() ** 2 * 2.1;
      section.box(
        at(s, 12.4 + rand() * 1.5, -0.5, rand() * 9 - 4),
        i % 2 ? 0xb3a894 : 0xe7dec7,
        scale,
        scale * 1.4,
        scale * 1.6,
        rand() * 3,
        "rock",
      );
    }
  }
  cliff.build(group);
  section.build(group);
}

export function buildCoast(group: THREE.Group, track: HorizonTrackData, rand: () => number) {
  buildPort(group, track);
  buildBluffs(group, track, rand);
}
