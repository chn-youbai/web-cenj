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
        const trackDark = (track1 + track2) * 14;

        // 细密沥青矿石颗粒 + 低频湿度云斑
        const fine = hash2d(x, y);
        const coarse =
          Math.sin(x * 0.035 + Math.cos(y * 0.02)) * 0.5 + Math.cos(y * 0.045 - x * 0.015) * 0.5;
        const h = fine * 0.72 + coarse * 0.14;
        hField[y * size + x] = h;

        const base = 56 + fine * 20 + coarse * 5 - trackDark;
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
    const strength = 2.6;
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
    for (let y = 24; y < size; y += 256) {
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
    // 纵向黄昏到蓝调天顶渐变
    const grad = ctx.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0.0, "#0b1429");
    grad.addColorStop(0.18, "#162646");
    grad.addColorStop(0.34, "#2f3d62");
    grad.addColorStop(0.45, "#744c5d");
    grad.addColorStop(0.5, "#d4734d");
    grad.addColorStop(0.535, "#ffb86c");
    grad.addColorStop(0.57, "#5e4352");
    grad.addColorStop(0.68, "#1a2232");
    grad.addColorStop(1.0, "#0a0f1a");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1024, 512);

    // 夕阳低角度金色光晕（位于西偏南地平线）
    const sunX = 760;
    const sunY = 258;
    const halo = ctx.createRadialGradient(sunX, sunY, 6, sunX, sunY, 210);
    halo.addColorStop(0.0, "rgba(255, 248, 224, 1)");
    halo.addColorStop(0.12, "rgba(255, 214, 140, 0.92)");
    halo.addColorStop(0.35, "rgba(255, 138, 76, 0.45)");
    halo.addColorStop(0.7, "rgba(180, 82, 92, 0.12)");
    halo.addColorStop(1.0, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, 1024, 512);

    // 轻薄金色晚霞流云条带
    for (let i = 0; i < 26; i++) {
      const cx = (i * 157) % 1024;
      const cy = 172 + ((i * 43) % 72);
      const cw = 90 + ((i * 37) % 140);
      const ch = 6 + (i % 7) * 2;
      const cloudGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, cw * 0.55);
      cloudGrad.addColorStop(0, "rgba(255, 200, 146, 0.24)");
      cloudGrad.addColorStop(1, "rgba(255, 160, 110, 0)");
      ctx.fillStyle = cloudGrad;
      ctx.beginPath();
      ctx.ellipse(cx, cy, cw, ch, 0, 0, Math.PI * 2);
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

/** 高精细常青松树透明卡片贴图（带树干与夕阳暖光边缘） */
export function createPineTreeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 384;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, 256, 384);

    // 树干
    ctx.fillStyle = "#3a271c";
    ctx.fillRect(119, 310, 18, 72);

    // 7 层丰满针叶松冠（带右侧黄昏暖色高光）
    const layers = 7;
    for (let l = 0; l < layers; l++) {
      const t = l / (layers - 1);
      const yBase = 328 - t * 265;
      const w = 104 * (1 - t * 0.72) + 14;
      const h = 76 * (1 - t * 0.35);

      for (let k = 0; k < 28; k++) {
        const frac = k / 27;
        const bx = 128 + (frac - 0.5) * w * 1.85;
        const by = yBase - Math.sin(frac * Math.PI) * h * 0.65 + (hash2d(l, k) - 0.5) * 18;
        const r = 13 + hash2d(k, l) * 14 * (1 - t * 0.35);

        const isSunSide = bx > 134;
        ctx.fillStyle = isSunSide ? (l > 3 ? "#3f5f3c" : "#314c33") : l > 3 ? "#213827" : "#17291e";
        ctx.beginPath();
        ctx.arc(bx, by, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 电影感金红秋叶枫树透明卡片贴图 */
export function createAutumnMapleTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 320;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, 256, 320);

    // 弯曲深色树干与分枝
    ctx.strokeStyle = "#3b261b";
    ctx.lineWidth = 14;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(128, 316);
    ctx.quadraticCurveTo(122, 240, 128, 175);
    ctx.stroke();

    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(126, 220);
    ctx.lineTo(84, 170);
    ctx.moveTo(128, 205);
    ctx.lineTo(170, 158);
    ctx.stroke();

    // 丰满红橙金秋叶团簇
    const palette = ["#9b2d1c", "#c84b1f", "#e07124", "#f0a22e", "#d65d24", "#7a2318"];
    for (let i = 0; i < 88; i++) {
      const ang = hash2d(i, 3) * Math.PI * 2;
      const dist = Math.sqrt(hash2d(i, 7)) * 88;
      const cx = 128 + Math.cos(ang) * dist;
      const cy = 132 + Math.sin(ang) * dist * 0.82;
      const r = 14 + hash2d(i, 11) * 18;
      const warmShift = cx > 132 ? 3 : 0;
      ctx.fillStyle = palette[(i + warmShift) % palette.length] ?? "#d65d24";
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 路边灌木丛透明卡片贴图 */
export function createShrubTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 160;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, 256, 160);
    const cols = ["#243d24", "#335229", "#4b692f", "#6a6e2d", "#2c4727"];
    for (let i = 0; i < 55; i++) {
      const fx = hash2d(i, 5);
      const fy = hash2d(i, 13);
      const x = 36 + fx * 184;
      const y = 78 + fy * 64 - Math.sin(fx * Math.PI) * 38;
      const r = 16 + hash2d(i, 19) * 18;
      ctx.fillStyle = cols[i % cols.length] ?? "#335229";
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 赛道侧边荧光黄绿竖旗贴图（参考 APEX 刀旗的利落赛事感） */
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
