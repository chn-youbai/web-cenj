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

// 隧道净空随弯道和横坡连续变化，侧墙下段遮住路肩外的地形开口。
function buildTunnel(group: THREE.Group, track: HorizonTrackData, rand: () => number) {
  const tunnel = track.samples.filter((s) => track.isTunnelZone(s.zone));
  const panels = new Panels();
  const details = new Scenery();
  const profile = [
    [10.45, 1.4, 0x354957],
    [10.45, 1.8, 0xa35b2d],
    [10.45, 5.3, 0x819098],
    [9, 7.4, 0x485966],
    [6.2, 8.85, 0x374955],
    [3, 9.55, 0x324451],
    [0, 9.68, 0x324451],
  ] as const;
  for (const [i, s] of tunnel.entries()) {
    const next = getRoadSampleAt(s.index + 1, track);
    const portal = i === 0 || i === tunnel.length - 1;
    for (const side of sides) {
      const p = (x: number, y: number) => at(s, side * x, y);
      const q = (x: number, y: number) => at(next, side * x, y);
      let a = p(10.45, -2);
      let b = q(10.45, -2);
      for (const [x, y, color] of profile) {
        const c = p(x, y);
        const d = q(x, y);
        panels.quad(a, c, b, d, color);
        if (portal || i % 2 === 0)
          details.beam(
            a,
            c,
            portal ? chalk : 0x263a48,
            portal ? 1.15 : 0.36,
            portal ? 1.15 : 0.34,
            "structure",
          );
        a = c;
        b = d;
      }
      details.beam(p(9.76, 0.12), q(9.76, 0.12), 0x637986, 1.42, 0.55, "structure");
      details.beam(p(9.15, 0.39), q(9.15, 0.39), 0x69ecff, 0.13, 0.1, "light");
      details.beam(p(10.25, 2.1), q(10.25, 2.1), 0x253e4c, 0.24, 0.24);
      details.beam(
        p(10.09, 2.12),
        p(10.09, 2.12).lerp(q(10.09, 2.12), 0.52),
        0x82ebf8,
        0.16,
        0.14,
        "light",
      );
      details.beam(p(5.7, 8.55), q(5.7, 8.55), steel, 0.72, 0.2);
      details.beam(p(5.7, 8.39), p(5.7, 8.39).lerp(q(5.7, 8.39), 0.74), light, 0.44, 0.12, "light");
      if (portal) {
        details.box(p(14.8, 3.6), 0x9f9888, 4.6, 11, 6, rand(), "rock");
        details.box(p(10.6, 10.4), 0xd6cdba, 5.3, 3.9, 7, rand(), "rock");
        details.box(p(4.1, 12.8), 0xc3baaa, 8, 3.1, 7, rand(), "rock");
      }
    }
  }
  panels.build(group);
  details.build(group);
}

function buildViaduct(group: THREE.Group, track: HorizonTrackData) {
  const span = track.samples.filter((s) => track.isBridgeZone(s.zone));
  const bridge = new Scenery();
  const panels = new Panels();
  const edge = track.guardrailOffset + 1.05;
  const tower = edge + 1;
  for (const [i, s] of span.entries()) {
    const next = getRoadSampleAt(s.index + 1, track);
    const yaw = yawFromTangent(s.tx, s.tz);
    const p = (x: number, y: number) => at(s, x, y);
    const q = (x: number, y: number) => at(next, x, y);
    panels.quad(p(-edge, -1.6), p(edge, -1.6), q(-edge, -1.6), q(edge, -1.6), 0x455a68);
    for (const side of sides) {
      const x = edge * side;
      panels.quad(p(x, 0), p(x, -1.6), q(x, 0), q(x, -1.6), 0x8597a0);
      panels.quad(p(x, 0), p(8.7 * side, 0), q(x, 0), q(8.7 * side, 0), 0x71828d);
      bridge.beam(p(x, -0.2), q(x, -0.2), safety, 0.15, 0.25);
      if (i % 6 === 0) {
        bridge.box(p(x, -0.12), steel, 0.82, 0.82, 1.4, yaw);
        bridge.beam(p(x, 0), p(x, 5.6), steel, 0.18);
        bridge.beam(p(x, 5.6), p(x - 1.5 * side, 5.6), light, 0.38, 0.16, "light");
      }
    }
    if (i % 6 === 0) {
      bridge.box(p(0, -2.3), 0x7e939f, edge * 2, 1.5, 3, yaw);
      for (const side of sides) bridge.box(p(5.4 * side, -10), 0x85939d, 2.5, 16, 2.9, yaw);
      for (const offset of [-0.12, 0.12]) {
        bridge.beam(at(s, -8, 0.052, offset), at(s, 8, 0.052, offset), 0x252f34, 0.16, 0.025);
      }
    }
  }
  for (const frac of [0.27, 0.73]) {
    const index = Math.floor(span.length * frac);
    const s = span[index];
    if (!s) continue;
    const yaw = yawFromTangent(s.tx, s.tz);
    bridge.box(at(s, 0, -2.7), steel, 2 * tower + 3, 2.5, 6, yaw);
    bridge.box(at(s, 0, 29.3), chalk, 2 * tower, 1.8, 3, yaw);
    bridge.box(at(s, 0, 28.3), 0x176081, 2 * tower, 0.53, 3.15, yaw);
    for (const side of sides) {
      const x = tower * side;
      bridge.box(at(s, x, 15.4), chalk, 2.18, 61, 3.7, yaw);
      bridge.box(at(s, x, 1.2), steel, 2.65, 4.5, 4.3, yaw);
      bridge.box(at(s, x, 44), safety, 2.24, 2.6, 3.78, yaw);
      bridge.box(at(s, x, 46.3), 0xff3828, 0.76, 0.8, 0.76, yaw, "light");
      bridge.beam(at(s, x, 21), at(s, x * 0.52, 29.2), chalk, 1.4, 1.36, "structure");
      for (const direction of sides) {
        for (let j = 1; j <= 7; j++) {
          // 沿真实桥面取锚点，桥头弯道不能用索塔切线外推。
          const anchor = span[index + direction * j * 2];
          if (!anchor) continue;
          bridge.box(
            at(anchor, side * edge, 0.24),
            steel,
            1,
            1.3,
            2.3,
            yawFromTangent(anchor.tx, anchor.tz),
          );
          bridge.beam(at(s, x, 25 + 2.55 * j), at(anchor, side * edge, 0.75), 0x315469, 0.19);
        }
      }
    }
  }
  panels.build(group);
  bridge.build(group);
}

function buildReefs(group: THREE.Group, track: HorizonTrackData, rand: () => number) {
  const cape = track.lighthouseSpot;
  if (!cape) return;
  const rocks = new Scenery();
  // 近岸岩台，岸边用浅色浪线标记潮间带。
  for (let i = 0; i < 25; i++) {
    const angle = (i * 2 * Math.PI) / 25;
    const x = cape.x + Math.cos(angle) * 39;
    const z = cape.z + Math.sin(angle) * 39;
    if (queryClosestRoad(x, z, undefined, track).distance < 22) continue;
    const center = new THREE.Vector3(x, track.waterLevel + 0.3, z);
    rocks.box(
      center,
      i % 3 === 0 ? 0x59645d : 0x697771,
      6 + rand() * 4,
      4 + rand() * 7,
      8,
      angle,
      "rock",
    );
  }
  // 礁群环绕灯塔岬角，桥外保留能读出海湾尺度的近岸暗礁。
  for (let i = 0; i < 72; i++) {
    const angle = rand() * Math.PI * 2;
    const r = 45 + rand() * 45;
    const x = i < 48 ? cape.x + Math.sin(angle) * r : -610 - rand() * 84;
    const z = i < 48 ? cape.z + Math.cos(angle) * r : -100 - rand() * 290;
    if (
      queryClosestRoad(x, z, undefined, track).distance < 24 ||
      track.queryNaturalTerrainHeight(x, z) > 0
    )
      continue;
    const size = 1.6 + rand() ** 2 * 8;
    const center = new THREE.Vector3(x, track.waterLevel - 0.35, z);
    rocks.box(center, 0x425a62, size, size * (0.54 + rand() * 0.58), size * 0.82, angle, "rock");
    for (let k = 0; k < 9; k++) {
      const a = angle + k * 0.58;
      const rim = (offset: number) =>
        new THREE.Vector3(
          x + Math.cos(offset) * size * 1.04,
          track.waterLevel + 0.07,
          z + Math.sin(offset) * size * 1.04,
        );
      rocks.beam(
        rim(a),
        rim(a + rand() * 0.48),
        k % 3 ? 0xc9f2ef : 0x79bfca,
        0.4 + rand() * 0.7,
        0.085,
      );
    }
  }
  rocks.build(group);
}

export function seaColors(geometry: THREE.PlaneGeometry, track: HorizonTrackData) {
  const positions = geometry.getAttribute("position");
  const colors: number[] = [];
  const deep = new THREE.Color(0x07476c);
  const shallows = new THREE.Color(0x26a9ab);
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i);
    const z = positions.getZ(i);
    const floor = track.queryNaturalTerrainHeight(x, z);
    const surf = THREE.MathUtils.smoothstep(floor, -6.8, 1);
    const c = deep
      .clone()
      .lerp(shallows, surf)
      .multiplyScalar(1 + 0.12 * Math.cos(z * 0.06 + x * 0.012));
    colors.push(c.r, c.g, c.b);
  }
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
}

export function buildCoast(group: THREE.Group, track: HorizonTrackData, rand: () => number) {
  buildPort(group, track);
  buildBluffs(group, track, rand);
  buildTunnel(group, track, rand);
  buildViaduct(group, track);
  buildReefs(group, track, rand);
}

// 灯塔局部坐标，灯室窗棂、观景平台护栏、塔窗与小屋共用一个实例批次。
export function buildLighthouseDetails(lighthouse: THREE.Group) {
  const details = new Scenery();
  const ring = (index: number, r: number, h: number) =>
    new THREE.Vector3(Math.cos((index * Math.PI) / 6) * r, h, Math.sin((index * Math.PI) / 6) * r);
  for (let i = 0; i < 12; i++) {
    details.beam(ring(i, 1.83, 27), ring(i, 1.83, 30.25), steel, 0.15);
    details.beam(ring(i, 2.68, 27), ring(i, 2.68, 28.22), steel, 0.12);
    details.beam(ring(i, 2.68, 28.22), ring(i + 1, 2.68, 28.22), steel, 0.14);
  }
  for (let i = 0; i < 6; i++) {
    details.box(
      new THREE.Vector3(0, 2.1 + i * 4.4, 3.73 - i * 0.34),
      steel,
      0.85,
      1.58,
      0.3,
      0,
      "trim",
    );
  }
  for (const x of [4.2, 6.5, 8.8]) {
    details.box(new THREE.Vector3(x, 1.8, 5.61), steel, 1.23, 1.6, 0.17, 0, "trim");
  }
  details.box(new THREE.Vector3(6.5, 4.12, 2.5), steel, 8.8, 0.26, 6.6, 0, "trim");
  details.box(new THREE.Vector3(7, 5.45, 1), 0x813d32, 0.9, 2.9, 0.85, 0, "trim");
  details.build(lighthouse);
}
