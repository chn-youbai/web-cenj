/**
 * 地平线（Horizon）— 高精度程序化 PBR 纹理工厂（暮光湖黄昏 + 潮汐海岸清晨双主题）
 * - 1024×1024 真实沥青路面漫反射 + 法线贴图 + 粗糙度贴图
 * - 暮光湖黄昏晚霞天穹 vs 潮汐海岸清晨白崖海雾天穹（同时供 PMREM 金属清漆环境反射烘焙）
 * - 立体松树 / 金红枫树 / 海岸柏树 / 海崖灌丛透贴 + 赛事刀旗 + 车底接触阴影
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

    const hField = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const track1 = Math.exp(-(((u - 0.26) / 0.055) ** 2));
        const track2 = Math.exp(-(((u - 0.74) / 0.055) ** 2));
        const trackDark = (track1 + track2) * 9;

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

        const rough = Math.max(70, Math.min(235, 175 + fine * 35 - (track1 + track2) * 58));
        rd[idx] = rough;
        rd[idx + 1] = rough;
        rd[idx + 2] = rough;
        rd[idx + 3] = 255;
      }
    }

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

    dCtx.fillStyle = "rgba(238, 242, 248, 0.9)";
    dCtx.fillRect(42, 0, 14, size);
    dCtx.fillRect(size - 56, 0, 14, size);

    dCtx.fillStyle = "rgba(244, 247, 252, 0.92)";
    for (let y = 24; y < size; y += 512) {
      dCtx.fillRect(size / 2 - 7, y, 14, 136);
    }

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

/** 01 暮光湖环线：电影感黄昏 / 蓝调时刻天空贴图 */
export function createTwilightSkyTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 4096;
  canvas.height = 2048;
  const ctx = canvas.getContext("2d");

  if (ctx) {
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

/** 02 潮汐海岸：清透清晨侧光 + 海雾天青色天空与远海白崖剪影（与暮光湖一眼区分） */
export function createMorningCoastSkyTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 4096;
  canvas.height = 2048;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.scale(4, 4);
    const grad = ctx.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0, "#15528d");
    grad.addColorStop(0.24, "#4b95c9");
    grad.addColorStop(0.39, "#a7d7ec");
    grad.addColorStop(0.47, "#e5f3f9");
    grad.addColorStop(0.505, "#fff2dc");
    grad.addColorStop(0.54, "#245b7d");
    grad.addColorStop(1, "#0b2238");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1024, 512);

    // 清晨东海面跃出的清冽白金色朝阳（提供侧向高光与通透海雾感）
    const sunX = 720;
    const sunY = 222;
    const halo = ctx.createRadialGradient(sunX, sunY, 5, sunX, sunY, 145);
    halo.addColorStop(0.0, "rgba(255, 253, 245, 1)");
    halo.addColorStop(0.14, "rgba(255, 239, 198, 0.88)");
    halo.addColorStop(0.38, "rgba(186, 232, 248, 0.34)");
    halo.addColorStop(0.72, "rgba(125, 196, 232, 0.12)");
    halo.addColorStop(1.0, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, 1024, 512);

    // 海风高空羽状层云
    for (let i = 0; i < 420; i++) {
      const x = hash2d(i + 91, 1) * 1024;
      const y = 128 + hash2d(i + 91, 2) * 86 + Math.cos(x / 58) * 11;
      const w = hash2d(i + 91, 3) * 52 + 5;
      ctx.fillStyle = "rgba(255, 255, 255, 0.11)";
      ctx.beginPath();
      ctx.ellipse(x, y, w, hash2d(i + 91, 4) * 1.9 + 0.25, 0.03, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(sunX, sunY, 3.6, 0, Math.PI * 2);
    ctx.fill();

    // 远海海平线薄海雾与淡白海角轮廓（留出大片开阔海洋）
    for (const [layer, tone] of ["#c9dfe9", "#aac8d9", "#87aebf"].entries()) {
      const mist = ctx.createLinearGradient(0, 224 + layer * 7, 0, 262);
      mist.addColorStop(0, tone);
      mist.addColorStop(1, "#e7f4f8");
      ctx.fillStyle = mist;
      ctx.beginPath();
      ctx.moveTo(0, 266);
      for (let i = 0; i <= 2048; i++) {
        const a = (i / 2048) * Math.PI * 2;
        // 仅在半圈陆域方向隆起远海白崖，另一半保持无垠海平线
        const landMask = Math.max(0, Math.sin(a * 1.2 + 0.9));
        let y = 247 + layer * 4 - landMask * (12 - layer * 2.5);
        for (let k = 0; k < 6; k++) {
          y += Math.sin(a * (5 << k) + layer * 9) * (3.2 * 0.58 ** k) * landMask;
        }
        ctx.lineTo(i / 2, y);
      }
      ctx.lineTo(1024, 266);
      ctx.fill();
    }

    // 海平线晨雾柔光带
    const seaFog = ctx.createLinearGradient(0, 236, 0, 268);
    seaFog.addColorStop(0, "rgba(232, 245, 251, 0)");
    seaFog.addColorStop(0.5, "rgba(234, 246, 252, 0.55)");
    seaFog.addColorStop(1, "rgba(196, 226, 240, 0)");
    ctx.fillStyle = seaFog;
    ctx.fillRect(0, 236, 1024, 32);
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

/** 潮汐海岸专属：层状白色石灰岩与海蚀岩脉纹理（配合顶点色呈现清爽白崖质感） */
export function createCoastalCliffDetailTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#d9e0e7";
    ctx.fillRect(0, 0, size, size);
    // 横向沉积岩层理条纹
    for (let y = 0; y < size; y += 6) {
      const band = hash2d(y, 17);
      ctx.fillStyle =
        band > 0.62
          ? "rgba(255, 255, 255, 0.28)"
          : band < 0.28
            ? "rgba(128, 142, 158, 0.24)"
            : "rgba(196, 206, 218, 0.16)";
      ctx.fillRect(0, y, size, 3 + (y % 4));
    }
    for (let i = 0; i < 11000; i++) {
      const x = (i * 89 + (i % 17) * 19) % size;
      const y = (i * 131 + (i % 29) * 7) % size;
      ctx.fillStyle = i % 3 === 0 ? "rgba(255, 255, 255, 0.22)" : "rgba(110, 124, 140, 0.18)";
      ctx.fillRect(x, y, 5 + (i % 5), 3 + (i % 3));
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(34, 34);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function foliage(kind: "pine" | "maple" | "shrub" | "coastal_pine" | "coastal_scrub") {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 768;
  const ctx = canvas.getContext("2d");
  const pine = kind === "pine" || kind === "coastal_pine";
  const bush = kind === "shrub" || kind === "coastal_scrub";
  const colors =
    kind === "coastal_pine"
      ? ["#10333a", "#1c4d50", "#2f6b64", "#558c79", "#8eb59b"]
      : kind === "coastal_scrub"
        ? ["#2d4438", "#3f604b", "#5c7e62", "#86a27d", "#b5c8a2"]
        : pine
          ? ["#152f33", "#284740", "#405d48", "#78905f", "#a9a66b"]
          : bush
            ? ["#383b21", "#525e28", "#788138", "#a1a650", "#c4b564"]
            : ["#692e23", "#a9431d", "#d5611d", "#ef9629", "#ffd45b"];
  if (ctx) {
    let seed =
      kind === "coastal_pine" ? 412 : kind === "coastal_scrub" ? 519 : pine ? 72 : bush ? 231 : 15;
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
export const createCoastalPineTexture = () => foliage("coastal_pine");
export const createCoastalScrubTexture = () => foliage("coastal_scrub");

export function createRaceBannerTexture(coastal = false): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 160;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = coastal ? "#38f2ff" : "#c1fc34";
    ctx.fillRect(0, 0, 160, 512);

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

    ctx.save();
    ctx.translate(92, 220);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = "#0c131d";
    ctx.font = "900 italic 52px 'Plus Jakarta Sans Variable', Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(coastal ? "TIDAL 02" : "HORIZON", 0, 0);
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
