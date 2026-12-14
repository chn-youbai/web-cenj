/**
 * 地平线 · 暮光湖环线 — 高精度程序化 PBR 纹理工厂
 * - 1024×1024 真实沥青路面漫反射 + 法线贴图 + 粗糙度贴图（颗粒骨料、车辙压痕、双白实边线、虚线车道）
 * - 电影感黄昏 / 蓝调时刻天空穹顶贴图（同时供 PMREM 金属车漆环境反射烘焙）
 * - 立体层次松树 / 金红秋叶枫树 / 路边灌木 Alpha 透贴 + 赛事荧光黄绿刀旗 + 柔和车底接触阴影
 */

import * as THREE from "three";

function hash2d(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

export interface PbrAsphaltMaps {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

/** 生成 1024×1024 高清 PBR 沥青公路三通道贴图 */
export function createPbrAsphaltMaps(): PbrAsphaltMaps {
  const size = 1024;
  const diffCanvas = document.createElement("canvas");
  diffCanvas.width = size;
  diffCanvas.height = size;
  const dCtx = diffCanvas.getContext("2d");

  const normCanvas = document.createElement("canvas");
  normCanvas.width = size;
  normCanvas.height = size;
  const nCtx = normCanvas.getContext("2d");

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext("2d");

  if (dCtx && nCtx && rCtx) {
    const dImg = dCtx.createImageData(size, size);
    const nImg = nCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const dd = dImg.data;
    const nd = nImg.data;
    const rd = rImg.data;

    // 高度场缓冲用于法线梯度差分
    const hField = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = x / size;
        // 两条轮胎压痕车辙（左车道 0.25/0.38、右车道 0.62/0.75）
        const track1 = Math.exp(-(((u - 0.26) / 0.055) ** 2));
        const track2 = Math.exp(-(((u - 0.74) / 0.055) ** 2));
        const trackDark = (track1 + track2) * 9;

        // 细密沥青矿石颗粒 + 低频湿度云斑
        const fine = hash2d(x, y);
        const coarse =
          Math.sin(x * 0.035 + Math.cos(y * 0.02)) * 0.5 + Math.cos(y * 0.045 - x * 0.015) * 0.5;
        const h = fine * 0.72 + coarse * 0.14;
        hField[y * size + x] = h;

        const base = 68 + fine * 13 + coarse * 3 - trackDark;
        const idx = (y * size + x) * 4;
        dd[idx] = Math.max(24, Math.min(110, base));
        dd[idx + 1] = Math.max(26, Math.min(115, base + 2));
        dd[idx + 2] = Math.max(30, Math.min(125, base + 7));
        dd[idx + 3] = 255;

        // 车辙区域更光滑（反光更强），边缘更粗糙
        const rough = Math.max(70, Math.min(235, 175 + fine * 35 - (track1 + track2) * 58));
        rd[idx] = rough;
        rd[idx + 1] = rough;
        rd[idx + 2] = rough;
        rd[idx + 3] = 255;
      }
    }

    // 根据高度场差分生成切线空间法线贴图
    const strength = 0.58;
    for (let y = 0; y < size; y++) {
      const ym = (y - 1 + size) % size;
      const yp = (y + 1) % size;
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) % size;
        const xp = (x + 1) % size;
        const dx = ((hField[y * size + xp] ?? 0) - (hField[y * size + xm] ?? 0)) * strength;
        const dy = ((hField[yp * size + x] ?? 0) - (hField[ym * size + x] ?? 0)) * strength;
        const invLen = 1 / Math.hypot(dx, dy, 1);
        const idx = (y * size + x) * 4;
        nd[idx] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
        nd[idx + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
        nd[idx + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
        nd[idx + 3] = 255;
      }
    }

    dCtx.putImageData(dImg, 0, 0);
    nCtx.putImageData(nImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    // 路肩沥青深色磨边
    const edgeGradL = dCtx.createLinearGradient(0, 0, 62, 0);
    edgeGradL.addColorStop(0, "rgba(28, 32, 36, 0.72)");
    edgeGradL.addColorStop(1, "rgba(28, 32, 36, 0)");
    dCtx.fillStyle = edgeGradL;
    dCtx.fillRect(0, 0, 62, size);

    const edgeGradR = dCtx.createLinearGradient(size, 0, size - 62, 0);
    edgeGradR.addColorStop(0, "rgba(28, 32, 36, 0.72)");
    edgeGradR.addColorStop(1, "rgba(28, 32, 36, 0)");
    dCtx.fillStyle = edgeGradR;
    dCtx.fillRect(size - 62, 0, 62, size);

    // 清晰双侧白色实线边线
    dCtx.fillStyle = "rgba(238, 242, 248, 0.9)";
    dCtx.fillRect(42, 0, 14, size);
    dCtx.fillRect(size - 56, 0, 14, size);

    // 清晰中心白色虚线
    dCtx.fillStyle = "rgba(244, 247, 252, 0.92)";
    for (let y = 24; y < size; y += 512) {
      dCtx.fillRect(size / 2 - 7, y, 14, 136);
    }

    // 细微纵向焦油修补接缝
    dCtx.strokeStyle = "rgba(20, 22, 26, 0.38)";
    dCtx.lineWidth = 3;
    dCtx.beginPath();
    dCtx.moveTo(270, 0);
    dCtx.bezierCurveTo(286, 340, 252, 680, 270, size);
    dCtx.stroke();
  }

  const map = new THREE.CanvasTexture(diffCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 8;
  map.colorSpace = THREE.SRGBColorSpace;

  const normalMap = new THREE.CanvasTexture(normCanvas);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.anisotropy = 8;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;

  return { map, normalMap, roughnessMap };
}

/** 电影感黄昏 / 蓝调时刻天空贴图（兼作 PMREM 车漆环境反射贴图） */
export function createTwilightSkyTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    canvas.width = 4096;
    canvas.height = 2048;
    ctx.scale(4, 4);
    const grad = ctx.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0, "#3560a1");
    grad.addColorStop(0.31, "#78abd9");
    grad.addColorStop(0.415, "#c4d8ee");
    grad.addColorStop(0.48, "#ffd7ae");
    grad.addColorStop(0.51, "#ffdfb8");
    grad.addColorStop(0.54, "#525f71");
    grad.addColorStop(1, "#151827");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1024, 512);
    // 夕阳低角度金色光晕（位于西偏南地平线）
    const sunX = 350;
    const sunY = 217;
    const halo = ctx.createRadialGradient(sunX, sunY, 6, sunX, sunY, 125);
    halo.addColorStop(0.0, "rgba(255, 248, 224, 1)");
    halo.addColorStop(0.12, "rgba(255, 214, 140, 0.92)");
    halo.addColorStop(0.35, "rgba(255, 177, 113, 0.28)");
    halo.addColorStop(0.7, "rgba(180, 82, 92, 0.12)");
    halo.addColorStop(1.0, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, 1024, 512);

    // 枝状云丝与多层山脊共用天空环境图，车漆与水面反射同一片天。
    for (let i = 0; i < 460; i++) {
      const x = hash2d(i, 1) * 1024;
      const y = 151 + hash2d(i, 2) * 70 + Math.sin(x / 49) * 13;
      const w = hash2d(i, 3) * 43 + 3;
      ctx.fillStyle = "rgba(255,240,221,.08)";
      ctx.beginPath();
      ctx.ellipse(x, y, w, hash2d(i, 4) * 1.5 + 0.1, Math.sin(x * 0.02) * 0.06, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "#fffde6";
    ctx.beginPath();
    ctx.arc(sunX, sunY, 3.3, 0, Math.PI * 2);
    ctx.fill();
    for (const [layer, tone] of ["#b3a0a0", "#948d99", "#747f8c", "#516974"].entries()) {
      const mist = ctx.createLinearGradient(0, 203 + layer * 10, 0, 260);
      mist.addColorStop(0, tone);
      mist.addColorStop(1, "#f4ceb2");
      ctx.fillStyle = mist;
      ctx.beginPath();
      ctx.moveTo(0, 270);
      for (let i = 0; i <= 4096; i++) {
        const a = (i / 4096) * Math.PI * 2;
        let y = 221 + layer * 8;
        for (let k = 0; k < 8; k++)
          y += Math.sin(a * (7 << k) + layer * 13 + k * 4) * (6 * 0.6 ** k);
        ctx.lineTo(i / 4, y + hash2d(i, layer) * 0.65);
      }
      ctx.lineTo(1024, 270);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 细腻山体草岩地表纹理 */
export function createTerrainDetailTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#5c6848";
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 14000; i++) {
      const x = (i * 73 + (i % 19) * 13) % size;
      const y = (i * 137 + (i % 23) * 11) % size;
      const tone =
        i % 3 === 0
          ? "rgba(130, 112, 74, 0.22)"
          : i % 3 === 1
            ? "rgba(46, 62, 38, 0.28)"
            : "rgba(166, 140, 92, 0.16)";
      ctx.fillStyle = tone;
      ctx.fillRect(x, y, 4 + (i % 4), 4 + (i % 5));
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(36, 36);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// 枝干先分叉再绘制透光叶簇，避免树冠成为连续色块。
function foliage(kind: "pine" | "maple" | "shrub") {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 768;
  const ctx = canvas.getContext("2d");
  const pine = kind === "pine";
  const bush = kind === "shrub";
  const colors = pine
    ? ["#152f33", "#284740", "#405d48", "#78905f", "#a9a66b"]
    : bush
      ? ["#383b21", "#525e28", "#788138", "#a1a650", "#c4b564"]
      : ["#692e23", "#a9431d", "#d5611d", "#ef9629", "#ffd45b"];
  if (ctx) {
    let seed = pine ? 72 : bush ? 231 : 15;
    const rand = () => hash2d(++seed, 2);
    function branch(x: number, y: number, xx: number, yy: number, w: number) {
      if (!ctx) return;
      ctx.strokeStyle = "#493729";
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(xx, yy);
      ctx.stroke();
    }
    if (!bush) branch(256, 768, 256, pine ? 45 : 245, 13);
    const count = pine ? 74 : 60;
    for (let i = 0; i < count; i++) {
      const v = i / count;
      const y = (bush ? 758 : 638) - v * (bush ? 572 : 564);
      const dir = i % 2 ? 1 : -1;
      const size =
        (pine ? 221 * (1 - v * 0.975) : 192 * Math.sqrt(1 - v * v)) * (0.66 + 0.34 * rand());
      const bx = 256 + size * dir;
      const by = y + (pine ? size * 0.38 : -size * 0.3);
      branch(256, y + (pine ? -22 : 70), bx, by, 5 * (1 - v) + 1);
      for (let j = 0; j < 13; j++) {
        const t = Math.sqrt(rand());
        const x = 256 + (bx - 256) * t;
        const cy = y + (by - y) * t - rand() * (pine ? 31 : 60);
        const radius = pine ? (12 + rand() * 23) * (1 - v * 0.65) : 24 + rand() * 37;
        for (let k = 0; k < 65; k++) {
          const a = rand() * 6.283;
          const r = Math.sqrt(rand()) * radius;
          const dx = Math.cos(a) * r;
          const dy = Math.sin(a) * r;
          const shade = Math.floor(
            1.6 + rand() * 2.3 - (dy / radius) * 1.8 + (dx / radius) * 0.6 - (1 - v) * 1.25,
          );
          ctx.fillStyle = colors[Math.min(4, Math.max(0, shade))] ?? "#54683d";
          ctx.fillRect(x + dx, cy + dy * (pine ? 0.65 : 1), 2 + rand() * 7, 3 + rand() * 9);
        }
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
export const createPineTreeTexture = () => foliage("pine");
export const createAutumnMapleTexture = () => foliage("maple");
export const createShrubTexture = () => foliage("shrub");

export function createRaceBannerTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 160;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#c1fc34";
    ctx.fillRect(0, 0, 160, 512);

    // 底部斜纹装饰
    ctx.fillStyle = "#0e151f";
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(0, 410 + i * 24);
      ctx.lineTo(160, 386 + i * 24);
      ctx.lineTo(160, 398 + i * 24);
      ctx.lineTo(0, 422 + i * 24);
      ctx.closePath();
      ctx.fill();
    }

    // 竖排粗体 HORIZON 标识
    ctx.save();
    ctx.translate(92, 220);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = "#0c131d";
    ctx.font = "900 italic 54px 'Plus Jakarta Sans Variable', Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("HORIZON", 0, 0);
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 柔和车底接触 AO 阴影贴图 */
export function createCarContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, 256, 512);
    const grad = ctx.createRadialGradient(128, 256, 40, 128, 256, 210);
    grad.addColorStop(0.0, "rgba(0, 0, 0, 0.78)");
    grad.addColorStop(0.55, "rgba(0, 0, 0, 0.42)");
    grad.addColorStop(1.0, "rgba(0, 0, 0, 0)");
    ctx.save();
    ctx.scale(0.58, 1.0);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 440, 512);
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(canvas);
  return tex;
}
