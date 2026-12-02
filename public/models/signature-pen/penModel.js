import * as THREE from 'three';

/**
 * Curated Finish & Ink Specifications for the 0.5mm Direct-Liquid Signature Pen
 */
export const PEN_FINISHES = {
  clear: {
    id: 'clear',
    name: '冰川全透',
    isTransparentBarrel: true,
    barrelColor: 0xffffff,
    barrelRoughness: 0.05,
    barrelMetalness: 0.01,
    barrelOpacity: 0.17,
    gripColor: 0x262a30,
    gripOpacity: 0.46,
    trimColor: 0xdce1e8,
    trimMetalness: 0.94,
    trimRoughness: 0.13,
    darkPrint: true,
  },
  obsidian: {
    id: 'obsidian',
    name: '曜石黑金',
    isTransparentBarrel: false,
    barrelColor: 0x181817,
    barrelRoughness: 0.34,
    barrelMetalness: 0.18,
    barrelClearcoat: 0.65,
    gripColor: 0x141413,
    gripOpacity: 1.0,
    trimColor: 0xd4ad68,
    trimMetalness: 0.92,
    trimRoughness: 0.18,
    darkPrint: false,
  },
  titanium: {
    id: 'titanium',
    name: '钛灰银铬',
    isTransparentBarrel: false,
    barrelColor: 0x6c7178,
    barrelRoughness: 0.26,
    barrelMetalness: 0.82,
    barrelClearcoat: 0.35,
    gripColor: 0x25272b,
    gripOpacity: 1.0,
    trimColor: 0xe3e7ed,
    trimMetalness: 0.96,
    trimRoughness: 0.12,
    darkPrint: false,
  },
  ivory: {
    id: 'ivory',
    name: '雾凇白银',
    isTransparentBarrel: false,
    barrelColor: 0xede8dd,
    barrelRoughness: 0.28,
    barrelMetalness: 0.06,
    barrelClearcoat: 0.82,
    gripColor: 0xd8d2c5,
    gripOpacity: 1.0,
    trimColor: 0xcfd4dc,
    trimMetalness: 0.92,
    trimRoughness: 0.16,
    darkPrint: true,
  },
};

export const INK_COLORS = {
  black: {
    id: 'black',
    name: '碳素黑',
    hex: '#15171a',
    threeColor: 0x121417,
    regulatorTint: 0x181b20,
  },
  blue: {
    id: 'blue',
    name: '签字蓝',
    hex: '#103b8c',
    threeColor: 0x0e3682,
    regulatorTint: 0x133f96,
  },
  red: {
    id: 'red',
    name: '批改红',
    hex: '#b31b22',
    threeColor: 0xa8161d,
    regulatorTint: 0xb81d25,
  },
};

/**
 * Generates a fine circumferential lathe-brushed roughness map
 */
function createBrushedRoughnessMap() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 256, 512);

  for (let y = 0; y < 512; y++) {
    const v = 115 + Math.floor(Math.sin(y * 0.9) * 10 + (Math.random() - 0.5) * 26);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(0, y, 256, 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 3);
  return tex;
}

/**
 * Alpha mask cutting out two opposing stadium-shaped ink viewing windows on opaque barrels
 */
function createBarrelWindowAlphaMap() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');

  // White = opaque shell, Black = cut-out stadium viewing window
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 1024, 1024);

  ctx.fillStyle = '#000000';
  const drawStadium = (cx, cy, w, h) => {
    const r = w / 2;
    ctx.beginPath();
    ctx.roundRect(cx - w / 2, cy - h / 2, w, h, r);
    ctx.fill();
  };

  // Barrel spans y = 5.12..13.24 (length 8.12). Window spans roughly y = 6.05..10.95
  // Note: Canvas y=0 corresponds to top of cylinder (v=1 -> y=13.24), y=1024 -> v=0 (y=5.12)
  const winCenterY = 585;
  const winHeight = 560;
  const winWidth = 86;

  drawStadium(256, winCenterY, winWidth, winHeight);
  drawStadium(768, winCenterY, winWidth, winHeight);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * High-DPI silk-screened scale markings & technical typography along the barrel
 */
function createBarrelSilkscreenTexture(isDarkPrint) {
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 2048;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, 2048, 2048);

  const mainStroke = isDarkPrint ? 'rgba(28, 30, 34, 0.82)' : 'rgba(238, 232, 218, 0.86)';
  const subtleStroke = isDarkPrint ? 'rgba(28, 30, 34, 0.42)' : 'rgba(238, 232, 218, 0.45)';

  // Draw stadium window hairline borders & ink level graduation ticks around u=0.25 (x=512) and u=0.75 (x=1536)
  const winCenterY = 1170;
  const winHeight = 1120;
  const winWidth = 176;

  [512, 1536].forEach((cx) => {
    ctx.strokeStyle = subtleStroke;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(cx - winWidth / 2, winCenterY - winHeight / 2, winWidth, winHeight, winWidth / 2);
    ctx.stroke();

    // Volumetric scale ticks along the right edge of each window
    const topY = winCenterY - winHeight / 2 + 120;
    const botY = winCenterY + winHeight / 2 - 120;
    const steps = 16;
    ctx.font = '600 22px "SF Mono", Menlo, monospace';
    ctx.fillStyle = mainStroke;
    ctx.textBaseline = 'middle';

    for (let i = 0; i <= steps; i++) {
      const ty = botY - (i / steps) * (botY - topY);
      const isMajor = i % 4 === 0;
      const tickLen = isMajor ? 26 : 13;
      ctx.strokeStyle = isMajor ? mainStroke : subtleStroke;
      ctx.lineWidth = isMajor ? 3.5 : 2;
      ctx.beginPath();
      ctx.moveTo(cx + winWidth / 2 + 10, ty);
      ctx.lineTo(cx + winWidth / 2 + 10 + tickLen, ty);
      ctx.stroke();

      if (isMajor && i > 0) {
        const pct = `${i * 6 + 4}%`;
        ctx.fillText(pct === '100%' ? 'MAX' : `${(i / steps * 100) | 0}`, cx + winWidth / 2 + 44, ty);
      }
    }
  });

  // Longitudinal brand & technical typography centered at u=0.0/1.0 (x=1024) and u=0.5 (x=0/2048)
  const drawVerticalBrand = (centerX) => {
    ctx.save();
    ctx.translate(centerX, 1120);
    ctx.rotate(-Math.PI / 2);

    ctx.fillStyle = mainStroke;
    ctx.font = '600 40px "PingFang SC", "Noto Sans SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.letterSpacing = '6px';
    ctx.fillText('ATELIER · 零伍直液签字笔', 0, -16);

    ctx.fillStyle = subtleStroke;
    ctx.font = '500 22px "SF Mono", Menlo, monospace';
    ctx.letterSpacing = '3px';
    ctx.fillText('0.5mm TUNGSTEN BALL  |  PIGMENT INK', 0, 28);
    ctx.restore();
  };

  drawVerticalBrand(810);
  drawVerticalBrand(1834);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Helper to create a Vector2 array for LatheGeometry from [r, y] pairs
 */
function lathePoints(pairs) {
  return pairs.map(([r, y]) => new THREE.Vector2(r, y));
}

/**
 * Builds the complete parametric 3D Signature Pen model.
 * Coordinate convention inside `penAssembly`:
 *   y = 0.000 is the exact contact point of the Ø0.5mm tungsten carbide ball!
 *   +Y points along the barrel toward the tail (y = 13.96).
 */
export function createSignaturePen() {
  const root = new THREE.Group();
  root.name = 'SignaturePenRoot';

  const penAssembly = new THREE.Group();
  root.add(penAssembly);

  const brushedMap = createBrushedRoughnessMap();
  const windowAlphaMap = createBarrelWindowAlphaMap();
  const silkDarkTex = createBarrelSilkscreenTexture(true);
  const silkLightTex = createBarrelSilkscreenTexture(false);

  // Shared & Dynamic Materials
  const materials = {
    tungstenBall: new THREE.MeshPhysicalMaterial({
      color: 0x36393f,
      metalness: 0.98,
      roughness: 0.05,
      clearcoat: 1.0,
      envMapIntensity: 2.0,
    }),
    stainlessTip: new THREE.MeshStandardMaterial({
      color: 0xdde2e8,
      metalness: 0.95,
      roughness: 0.14,
      roughnessMap: brushedMap,
      envMapIntensity: 1.6,
    }),
    trimMetal: new THREE.MeshStandardMaterial({
      color: 0xd8dde4,
      metalness: 0.94,
      roughness: 0.15,
      roughnessMap: brushedMap,
      envMapIntensity: 1.65,
    }),
    darkThreadMetal: new THREE.MeshStandardMaterial({
      color: 0x8b9098,
      metalness: 0.88,
      roughness: 0.28,
      roughnessMap: brushedMap,
    }),
    oRingRubber: new THREE.MeshStandardMaterial({
      color: 0x151515,
      metalness: 0.02,
      roughness: 0.82,
    }),
    inkLiquid: new THREE.MeshPhysicalMaterial({
      color: 0x121417,
      metalness: 0.04,
      roughness: 0.12,
      clearcoat: 0.9,
      clearcoatRoughness: 0.08,
    }),
    regulatorInkFins: new THREE.MeshPhysicalMaterial({
      color: 0x181b20,
      metalness: 0.08,
      roughness: 0.22,
      transparent: true,
      opacity: 0.94,
    }),
    regulatorDryFins: new THREE.MeshPhysicalMaterial({
      color: 0x5c626b,
      metalness: 0.05,
      roughness: 0.25,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
    }),
    followerGel: new THREE.MeshPhysicalMaterial({
      color: 0xdca446,
      metalness: 0.0,
      roughness: 0.12,
      transparent: true,
      opacity: 0.84,
      clearcoat: 0.9,
    }),
    refillTube: new THREE.MeshPhysicalMaterial({
      color: 0xf6f9fc,
      metalness: 0.0,
      roughness: 0.22,
      transparent: true,
      opacity: 0.16,
      clearcoat: 0.7,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    clearInnerAcrylic: new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      metalness: 0.01,
      roughness: 0.05,
      transparent: true,
      opacity: 0.13,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      envMapIntensity: 1.9,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    gripRubber: new THREE.MeshPhysicalMaterial({
      color: 0x26292e,
      metalness: 0.02,
      roughness: 0.72,
      transparent: true,
      opacity: 0.46,
    }),
    barrelOuter: new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      metalness: 0.01,
      roughness: 0.05,
      transparent: true,
      opacity: 0.17,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMapIntensity: 2.0,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    barrelSilkDecal: new THREE.MeshBasicMaterial({
      map: silkDarkTex,
      transparent: true,
      depthWrite: false,
    }),
    siliconeSeal: new THREE.MeshPhysicalMaterial({
      color: 0xebf0f5,
      metalness: 0.0,
      roughness: 0.34,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    capOuter: new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      metalness: 0.01,
      roughness: 0.05,
      transparent: true,
      opacity: 0.21,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMapIntensity: 2.0,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  };

  // ============================================================================
  // 1. NIB & NOSE CONE GROUP (y = 0.00 .. 2.04)
  // ============================================================================
  const nibGroup = new THREE.Group();
  nibGroup.name = 'NibGroup';

  // Ø0.5mm Tungsten Carbide Ball (r = 0.028, center at y = 0.028 -> bottom touches y = 0.000)
  const ballMesh = new THREE.Mesh(new THREE.SphereGeometry(0.028, 32, 32), materials.tungstenBall);
  ballMesh.position.y = 0.028;
  ballMesh.castShadow = true;
  nibGroup.add(ballMesh);

  // Micro Ink Meniscus Ring around the ball socket
  const meniscusMesh = new THREE.Mesh(
    new THREE.TorusGeometry(0.026, 0.006, 12, 32),
    materials.inkLiquid
  );
  meniscusMesh.rotation.x = Math.PI / 2;
  meniscusMesh.position.y = 0.026;
  nibGroup.add(meniscusMesh);

  // Stainless Steel Half-Needle Bullet Tip Sleeve (y = 0.018 .. 0.54)
  const tipProfile = lathePoints([
    [0.026, 0.018],
    [0.036, 0.048],
    [0.043, 0.250],
    [0.048, 0.270],
    [0.092, 0.335],
    [0.096, 0.510],
    [0.136, 0.535],
    [0.000, 0.535],
  ]);
  const tipSleeveMesh = new THREE.Mesh(new THREE.LatheGeometry(tipProfile, 48), materials.stainlessTip);
  tipSleeveMesh.castShadow = true;
  nibGroup.add(tipSleeveMesh);

  // Machined Metal Nose Cone (y = 0.52 .. 1.58)
  const conePts = [
    [0.000, 0.520],
    [0.142, 0.520],
    [0.156, 0.550],
    [0.215, 0.720],
    [0.205, 0.735], // Precision decorative micro-groove 1
    [0.222, 0.750],
    [0.232, 0.785],
    [0.222, 0.800], // Precision decorative micro-groove 2
    [0.238, 0.815],
    [0.345, 1.180],
    [0.432, 1.480],
    [0.448, 1.535],
    [0.456, 1.560], // Cap snap retention ridge
    [0.445, 1.580],
    [0.340, 1.580],
  ];
  // Add male screw threads (y = 1.58 .. 2.02) revealed during Exploded View
  for (let i = 0; i < 6; i++) {
    const base = 1.63 + i * 0.062;
    conePts.push([0.340, base]);
    conePts.push([0.368, base + 0.031]);
  }
  conePts.push([0.335, 2.020]);
  conePts.push([0.000, 2.020]);

  const noseConeMesh = new THREE.Mesh(new THREE.LatheGeometry(lathePoints(conePts), 64), materials.trimMetal);
  noseConeMesh.castShadow = true;
  noseConeMesh.receiveShadow = true;
  nibGroup.add(noseConeMesh);

  // Black FKM Sealing O-Ring at base of nose cone threads
  const frontORing = new THREE.Mesh(new THREE.TorusGeometry(0.348, 0.019, 16, 48), materials.oRingRubber);
  frontORing.rotation.x = Math.PI / 2;
  frontORing.position.y = 1.605;
  nibGroup.add(frontORing);

  penAssembly.add(nibGroup);

  // ============================================================================
  // 2. DIRECT-LIQUID COMB INK REGULATOR GROUP (y = 1.45 .. 4.52)
  // ============================================================================
  const regulatorGroup = new THREE.Group();
  regulatorGroup.name = 'RegulatorGroup';

  // Central Capillary Feed Rod
  const feedRod = new THREE.Mesh(
    new THREE.CylinderGeometry(0.078, 0.078, 3.05, 32),
    materials.inkLiquid
  );
  feedRod.position.y = 2.98;
  feedRod.renderOrder = 1;
  regulatorGroup.add(feedRod);

  // 16 Ink-Saturated Lower Collector Fins (y = 1.72 .. 3.16)
  const wetFinPts = [[0.075, 1.70]];
  for (let i = 0; i < 16; i++) {
    const fy = 1.72 + i * 0.09;
    wetFinPts.push([0.078, fy]);
    wetFinPts.push([0.334, fy + 0.006]);
    wetFinPts.push([0.334, fy + 0.042]);
    wetFinPts.push([0.078, fy + 0.048]);
  }
  wetFinPts.push([0.075, 3.18]);
  const wetFinsMesh = new THREE.Mesh(
    new THREE.LatheGeometry(lathePoints(wetFinPts), 56),
    materials.regulatorInkFins
  );
  wetFinsMesh.renderOrder = 2;
  regulatorGroup.add(wetFinsMesh);

  // 10 Upper Air-Exchange Buffer Fins + Collector Collar (y = 3.20 .. 4.48)
  const dryFinPts = [[0.075, 3.20]];
  for (let i = 0; i < 10; i++) {
    const fy = 3.22 + i * 0.09;
    dryFinPts.push([0.078, fy]);
    dryFinPts.push([0.334, fy + 0.006]);
    dryFinPts.push([0.334, fy + 0.040]);
    dryFinPts.push([0.078, fy + 0.046]);
  }
  dryFinPts.push([0.260, 4.18], [0.260, 4.46], [0.075, 4.46]);
  const dryFinsMesh = new THREE.Mesh(
    new THREE.LatheGeometry(lathePoints(dryFinPts), 56),
    materials.regulatorDryFins
  );
  dryFinsMesh.renderOrder = 2;
  regulatorGroup.add(dryFinsMesh);

  penAssembly.add(regulatorGroup);

  // ============================================================================
  // 3. ERGONOMIC GRIP & TRANSPARENT FEED SLEEVE GROUP (y = 1.56 .. 5.12)
  // ============================================================================
  const gripGroup = new THREE.Group();
  gripGroup.name = 'GripGroup';

  // Inner Transparent Polycarbonate Grip Tube (shows comb ink regulator inside!)
  const gripInnerPts = lathePoints([
    [0.352, 1.56],
    [0.426, 1.56],
    [0.426, 4.94],
    [0.388, 4.94],
    [0.388, 5.10],
    [0.352, 5.10],
    [0.352, 1.56],
  ]);
  const gripInnerMesh = new THREE.Mesh(
    new THREE.LatheGeometry(gripInnerPts, 56),
    materials.clearInnerAcrylic
  );
  gripInnerMesh.renderOrder = 3;
  gripGroup.add(gripInnerMesh);

  // Contoured Soft-Touch TPE Rubber Grip with 12 Tactile Anti-Slip Grooves (y = 1.62 .. 3.74)
  // Leaves y = 3.74 .. 4.92 uncovered as a 360° regulator inspection window!
  const gripPts = [[0.427, 1.60], [0.456, 1.62]];
  const gripStart = 1.68;
  const gripEnd = 3.68;
  const steps = 64;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const y = gripStart + t * (gripEnd - gripStart);
    // Subtle ergonomic hourglass contour
    let r = 0.495 - 0.018 * Math.sin(t * Math.PI) + 0.012 * t;
    // 12 precision anti-slip micro-grooves between t=0.12 and t=0.88
    if (t > 0.1 && t < 0.9) {
      const groovePhase = ((t - 0.1) / 0.8) * 12 * Math.PI * 2;
      if (Math.cos(groovePhase) > 0.35) {
        r -= 0.014;
      }
    }
    gripPts.push([r, y]);
  }
  gripPts.push([0.468, 3.73], [0.427, 3.75], [0.427, 1.60]);

  const gripSleeveMesh = new THREE.Mesh(new THREE.LatheGeometry(lathePoints(gripPts), 64), materials.gripRubber);
  gripSleeveMesh.castShadow = true;
  gripSleeveMesh.receiveShadow = true;
  gripSleeveMesh.renderOrder = 4;
  gripGroup.add(gripSleeveMesh);

  // Metallic Center Trim Ring separating Grip & Barrel (y = 4.92 .. 5.12)
  const centerBandPts = lathePoints([
    [0.420, 4.92],
    [0.518, 4.92],
    [0.526, 4.94],
    [0.526, 5.10],
    [0.518, 5.12],
    [0.420, 5.12],
    [0.420, 4.92],
  ]);
  const centerBandMesh = new THREE.Mesh(new THREE.LatheGeometry(centerBandPts, 64), materials.trimMetal);
  centerBandMesh.castShadow = true;
  gripGroup.add(centerBandMesh);

  penAssembly.add(gripGroup);

  // ============================================================================
  // 4. HIGH-CAPACITY INK REFILL & FOLLOWER GEL GROUP (y = 4.46 .. 12.64)
  // ============================================================================
  const refillGroup = new THREE.Group();
  refillGroup.name = 'RefillGroup';

  // Liquid Pigment Ink Column (y = 4.52 .. 11.08)
  const inkColumnMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.246, 0.246, 6.56, 40),
    materials.inkLiquid
  );
  inkColumnMesh.position.y = 4.52 + 6.56 / 2;
  inkColumnMesh.renderOrder = 1;
  refillGroup.add(inkColumnMesh);

  // Translucent Lithium-Silicone Follower Gel Seal Plug (y = 11.10 .. 11.68) with concave meniscus
  const gelPts = lathePoints([
    [0.000, 11.10],
    [0.246, 11.10],
    [0.246, 11.68],
    [0.180, 11.63],
    [0.090, 11.59],
    [0.000, 11.58],
  ]);
  const followerGelMesh = new THREE.Mesh(new THREE.LatheGeometry(gelPts, 40), materials.followerGel);
  followerGelMesh.renderOrder = 2;
  refillGroup.add(followerGelMesh);

  // Polypropylene Frosted Refill Cartridge Tube (y = 4.46 .. 12.64)
  const refillTubePts = lathePoints([
    [0.160, 4.34],
    [0.225, 4.34],
    [0.225, 4.48],
    [0.304, 4.52],
    [0.304, 12.64],
    [0.252, 12.64],
    [0.252, 4.52],
    [0.160, 4.48],
    [0.160, 4.34],
  ]);
  const refillTubeMesh = new THREE.Mesh(new THREE.LatheGeometry(refillTubePts, 48), materials.refillTube);
  refillTubeMesh.renderOrder = 3;
  refillGroup.add(refillTubeMesh);

  penAssembly.add(refillGroup);

  // ============================================================================
  // 5. MAIN BARREL WITH INK LEVEL VIEWING WINDOWS (y = 5.12 .. 13.24)
  // ============================================================================
  const barrelGroup = new THREE.Group();
  barrelGroup.name = 'BarrelGroup';

  // Crystal Clear Inner Acrylic Barrel Liner (visible through stadium windows!)
  const innerBarrelPts = lathePoints([
    [0.385, 5.12],
    [0.484, 5.12],
    [0.484, 13.22],
    [0.385, 13.22],
    [0.385, 5.12],
  ]);
  const innerBarrelMesh = new THREE.Mesh(
    new THREE.LatheGeometry(innerBarrelPts, 64),
    materials.clearInnerAcrylic
  );
  innerBarrelMesh.renderOrder = 4;
  barrelGroup.add(innerBarrelMesh);

  // Outer Barrel Finish Sleeve (CylinderGeometry rotated so stadium window faces front camera)
  const barrelHeight = 13.24 - 5.12;
  const barrelFrontYaw = -Math.PI / 2 + 0.26;
  const outerBarrelGeo = new THREE.CylinderGeometry(0.518, 0.520, barrelHeight, 72, 1, false);
  const outerBarrelMesh = new THREE.Mesh(outerBarrelGeo, materials.barrelOuter);
  outerBarrelMesh.position.y = 5.12 + barrelHeight / 2;
  outerBarrelMesh.rotation.y = barrelFrontYaw;
  outerBarrelMesh.castShadow = true;
  outerBarrelMesh.receiveShadow = true;
  outerBarrelMesh.renderOrder = 5;
  barrelGroup.add(outerBarrelMesh);

  // Silk-screened Scale & Brand Typography Decal Layer
  const decalGeo = new THREE.CylinderGeometry(0.5215, 0.5235, barrelHeight, 72, 1, true);
  const decalMesh = new THREE.Mesh(decalGeo, materials.barrelSilkDecal);
  decalMesh.position.y = 5.12 + barrelHeight / 2;
  decalMesh.rotation.y = barrelFrontYaw;
  decalMesh.renderOrder = 6;
  barrelGroup.add(decalMesh);

  penAssembly.add(barrelGroup);

  // ============================================================================
  // 6. REAR TAIL PLUG & INK COLOR INDICATOR GROUP (y = 12.86 .. 13.96)
  // ============================================================================
  const tailGroup = new THREE.Group();
  tailGroup.name = 'TailGroup';

  // Tail Metallic Body + Internal Threads + Cap-Posting Step
  const tailPts = [[0.000, 12.86], [0.350, 12.86]];
  for (let i = 0; i < 4; i++) {
    const ty = 12.90 + i * 0.065;
    tailPts.push([0.376, ty + 0.03]);
    tailPts.push([0.350, ty + 0.06]);
  }
  tailPts.push(
    [0.380, 13.24],
    [0.516, 13.24],
    [0.516, 13.30],
    [0.468, 13.34], // Precision step where posted cap grips
    [0.446, 13.72],
    [0.390, 13.72],
    [0.390, 13.84],
    [0.444, 13.84],
    [0.436, 13.91],
    [0.360, 13.95],
    [0.000, 13.96]
  );
  const tailBodyMesh = new THREE.Mesh(new THREE.LatheGeometry(lathePoints(tailPts), 64), materials.trimMetal);
  tailBodyMesh.castShadow = true;
  tailGroup.add(tailBodyMesh);

  // Tail O-Ring
  const tailORing = new THREE.Mesh(new THREE.TorusGeometry(0.368, 0.018, 14, 44), materials.oRingRubber);
  tailORing.rotation.x = Math.PI / 2;
  tailORing.position.y = 13.20;
  tailGroup.add(tailORing);

  // Ink Color Indicator Jewel Band (y = 13.72 .. 13.84)
  const tailColorRing = new THREE.Mesh(
    new THREE.CylinderGeometry(0.446, 0.448, 0.115, 56),
    materials.inkLiquid
  );
  tailColorRing.position.y = 13.78;
  tailGroup.add(tailColorRing);

  penAssembly.add(tailGroup);

  // ============================================================================
  // 7 & 8. DETACHABLE PEN CAP + INNER SILICONE SEAL + 3D SPRING POCKET CLIP
  // ============================================================================
  const capAssembly = new THREE.Group();
  capAssembly.name = 'CapAssembly';
  penAssembly.add(capAssembly);

  // 7. Inner Air-Tight Silicone Nib Liner Seal (prevents 0.5mm ink dry-out)
  const innerCapSealGroup = new THREE.Group();
  innerCapSealGroup.name = 'InnerCapSealGroup';
  const sealPts = lathePoints([
    [0.000, -0.20],
    [0.210, -0.20],
    [0.235, -0.14],
    [0.235, 0.45],
    [0.365, 1.15],
    [0.468, 1.46],
    [0.425, 1.46],
    [0.325, 1.12],
    [0.185, 0.44],
    [0.185, -0.11],
    [0.000, -0.11],
  ]);
  const sealMesh = new THREE.Mesh(new THREE.LatheGeometry(sealPts, 48), materials.siliconeSeal);
  sealMesh.renderOrder = 6;
  innerCapSealGroup.add(sealMesh);
  capAssembly.add(innerCapSealGroup);

  // 8. Outer Cap Body + Metallic Bands + Crown Finial + 3D Pocket Clip
  const capOuterGroup = new THREE.Group();
  capOuterGroup.name = 'CapOuterGroup';

  // Cap Main Sleeve (y = -0.08 .. 4.76)
  const capBodyPts = lathePoints([
    [0.525, -0.08],
    [0.588, -0.04],
    [0.602, 2.20],
    [0.606, 4.76],
    [0.545, 4.76],
    [0.538, 2.20],
    [0.515, -0.04],
    [0.525, -0.08],
  ]);
  const capBodyMesh = new THREE.Mesh(new THREE.LatheGeometry(capBodyPts, 64), materials.capOuter);
  capBodyMesh.castShadow = true;
  capBodyMesh.receiveShadow = true;
  capBodyMesh.renderOrder = 7;
  capOuterGroup.add(capBodyMesh);

  // Cap Mouth Lip Band (y = 4.76 .. 5.12)
  const capBandPts = lathePoints([
    [0.544, 4.76],
    [0.612, 4.76],
    [0.616, 4.80],
    [0.616, 5.09],
    [0.606, 5.12],
    [0.544, 5.12],
    [0.544, 4.76],
  ]);
  const capBandMesh = new THREE.Mesh(new THREE.LatheGeometry(capBandPts, 64), materials.trimMetal);
  capBandMesh.castShadow = true;
  capOuterGroup.add(capBandMesh);

  // Cap Crown Collar & Top Finial (y = -0.48 .. 0.14)
  const crownPts = lathePoints([
    [0.000, -0.48],
    [0.360, -0.47],
    [0.545, -0.41],
    [0.585, -0.12],
    [0.622, -0.10], // Clip mounting collar ring
    [0.622, 0.12],
    [0.588, 0.14],
    [0.515, 0.14],
    [0.515, -0.25],
    [0.000, -0.25],
  ]);
  const crownMesh = new THREE.Mesh(new THREE.LatheGeometry(crownPts, 64), materials.trimMetal);
  crownMesh.castShadow = true;
  capOuterGroup.add(crownMesh);

  // Crown Top Ink-Color Inset Disc
  const crownInset = new THREE.Mesh(
    new THREE.CylinderGeometry(0.28, 0.28, 0.02, 40),
    materials.inkLiquid
  );
  crownInset.position.y = -0.475;
  capOuterGroup.add(crownInset);

  // Sculpted 3D Bent Spring-Steel Pocket Clip (along +X side of cap)
  const clipShape = new THREE.Shape();
  clipShape.moveTo(0.595, -0.09);
  clipShape.lineTo(0.745, -0.09);
  clipShape.quadraticCurveTo(0.790, -0.07, 0.792, 0.12);
  clipShape.lineTo(0.756, 3.35);
  clipShape.quadraticCurveTo(0.748, 3.76, 0.775, 3.96); // Slight outward entry flare
  clipShape.lineTo(0.735, 3.99);
  clipShape.quadraticCurveTo(0.692, 3.74, 0.706, 3.34);
  clipShape.lineTo(0.740, 0.15);
  clipShape.quadraticCurveTo(0.740, 0.04, 0.595, 0.04);
  clipShape.closePath();

  const clipGeo = new THREE.ExtrudeGeometry(clipShape, {
    depth: 0.145,
    bevelEnabled: true,
    bevelThickness: 0.018,
    bevelSize: 0.015,
    bevelSegments: 4,
    curveSegments: 28,
  });
  clipGeo.translate(0, 0, -0.0725);
  const clipMesh = new THREE.Mesh(clipGeo, materials.trimMetal);
  clipMesh.castShadow = true;
  capOuterGroup.add(clipMesh);

  // Rolled Tension Ball tucked under the pocket clip tip
  const clipBall = new THREE.Mesh(new THREE.SphereGeometry(0.058, 24, 24), materials.trimMetal);
  clipBall.position.set(0.675, 3.66, 0);
  clipBall.castShadow = true;
  capOuterGroup.add(clipBall);

  capAssembly.add(capOuterGroup);

  // ============================================================================
  // 3D CALLOUT ANCHORS FOR COMPONENT LABELS
  // ============================================================================
  const calloutDefs = [
    {
      id: 'cap',
      title: '气密笔帽与弹簧钢笔夹',
      sub: 'CNC 金属顶冠 · 一体折弯夹',
      group: capOuterGroup,
      localPos: new THREE.Vector3(0.74, 1.9, 0),
      normalDir: new THREE.Vector3(0.85, 0.5, 0),
    },
    {
      id: 'seal',
      title: '防干墨硅胶内胆',
      sub: '高弹性气密锁墨密封仓',
      group: innerCapSealGroup,
      localPos: new THREE.Vector3(0, 0.65, 0.3),
      normalDir: new THREE.Vector3(-0.3, -0.95, 0),
      onlyWhenExploded: true,
    },
    {
      id: 'nib',
      title: 'Ø0.5mm 碳化钨滚珠笔尖',
      sub: '半针管精钢护套 · 螺纹金属笔嘴',
      group: nibGroup,
      localPos: new THREE.Vector3(0, 0.28, 0),
      normalDir: new THREE.Vector3(-0.6, -0.8, 0),
    },
    {
      id: 'regulator',
      title: '26阶梳式直液控墨器',
      sub: '毛细导墨芯 · 气压平衡鳍片',
      group: regulatorGroup,
      localPos: new THREE.Vector3(0, 2.65, 0.32),
      normalDir: new THREE.Vector3(0.1, 0.98, 0),
    },
    {
      id: 'grip',
      title: '人体工学防滑握位',
      sub: 'TPE 软胶微槽 · 透明观墨前窗',
      group: gripGroup,
      localPos: new THREE.Vector3(-0.48, 2.65, 0),
      normalDir: new THREE.Vector3(-0.35, -0.92, 0),
    },
    {
      id: 'refill',
      title: '高阻隔储墨管与随动硅油',
      sub: '颜料型签字墨水 · 锂基密封胶塞',
      group: refillGroup,
      localPos: new THREE.Vector3(0, 9.8, 0.28),
      normalDir: new THREE.Vector3(0.2, 0.95, 0),
    },
    {
      id: 'barrel',
      title: '双视窗精密笔杆',
      sub: '丝印容积标尺 · 跑道型观墨窗',
      group: barrelGroup,
      localPos: new THREE.Vector3(0.52, 9.2, 0),
      normalDir: new THREE.Vector3(-0.15, -0.96, 0),
    },
    {
      id: 'tail',
      title: '金属尾塞与墨色识别环',
      sub: '尾插配重台阶 · O型密封圈',
      group: tailGroup,
      localPos: new THREE.Vector3(0, 13.78, 0.42),
      normalDir: new THREE.Vector3(0.5, 0.85, 0),
    },
  ];

  // ============================================================================
  // FINISH & INK APPLICATION API
  // ============================================================================
  let currentFinishId = 'clear';
  let currentInkId = 'black';

  function setFinish(finishId) {
    const spec = PEN_FINISHES[finishId] || PEN_FINISHES.clear;
    currentFinishId = spec.id;

    materials.trimMetal.color.setHex(spec.trimColor);
    materials.trimMetal.metalness = spec.trimMetalness;
    materials.trimMetal.roughness = spec.trimRoughness;

    materials.gripRubber.color.setHex(spec.gripColor);
    materials.gripRubber.opacity = spec.gripOpacity;
    materials.gripRubber.transparent = spec.gripOpacity < 1.0;

    materials.barrelSilkDecal.map = spec.darkPrint ? silkDarkTex : silkLightTex;
    materials.barrelSilkDecal.needsUpdate = true;

    if (spec.isTransparentBarrel) {
      materials.barrelOuter.color.setHex(spec.barrelColor);
      materials.barrelOuter.roughness = spec.barrelRoughness;
      materials.barrelOuter.metalness = spec.barrelMetalness;
      materials.barrelOuter.alphaMap = null;
      materials.barrelOuter.alphaTest = 0;
      materials.barrelOuter.transparent = true;
      materials.barrelOuter.opacity = spec.barrelOpacity;
      materials.barrelOuter.depthWrite = false;

      materials.capOuter.color.setHex(spec.barrelColor);
      materials.capOuter.roughness = spec.barrelRoughness;
      materials.capOuter.metalness = spec.barrelMetalness;
      materials.capOuter.transparent = true;
      materials.capOuter.opacity = 0.21;
      materials.capOuter.depthWrite = false;
    } else {
      materials.barrelOuter.color.setHex(spec.barrelColor);
      materials.barrelOuter.roughness = spec.barrelRoughness;
      materials.barrelOuter.metalness = spec.barrelMetalness;
      materials.barrelOuter.clearcoat = spec.barrelClearcoat ?? 0.5;
      materials.barrelOuter.alphaMap = windowAlphaMap;
      materials.barrelOuter.alphaTest = 0.5;
      materials.barrelOuter.transparent = false;
      materials.barrelOuter.opacity = 1.0;
      materials.barrelOuter.depthWrite = true;

      materials.capOuter.color.setHex(spec.barrelColor);
      materials.capOuter.roughness = spec.barrelRoughness;
      materials.capOuter.metalness = spec.barrelMetalness;
      materials.capOuter.clearcoat = spec.barrelClearcoat ?? 0.5;
      materials.capOuter.transparent = false;
      materials.capOuter.opacity = 1.0;
      materials.capOuter.depthWrite = true;
    }

    materials.barrelOuter.needsUpdate = true;
    materials.capOuter.needsUpdate = true;
  }

  function setInkColor(inkId) {
    const ink = INK_COLORS[inkId] || INK_COLORS.black;
    currentInkId = ink.id;
    materials.inkLiquid.color.setHex(ink.threeColor);
    materials.regulatorInkFins.color.setHex(ink.regulatorTint);
  }

  // ============================================================================
  // KINEMATICS: 3-STAGE PHYSICAL CAP TRAJECTORY & 8-PART EXPLODED VIEW
  // ============================================================================
  const CAP_STATE_TARGETS = {
    capped: 0.0,
    side: 0.5,
    posted: 1.0,
  };

  let targetCapProgress = 0.0;
  let currentCapProgress = 0.0;
  let targetExplode = 0.0;
  let currentExplode = 0.0;

  function sampleCapPose(u) {
    const pos = new THREE.Vector3();
    let rotZ = 0;

    if (u <= 0.22) {
      // Stage 1: Slide coaxially off the front nib along -Y (0 -> -2.55)
      const t = THREE.MathUtils.smoothstep(u / 0.22, 0, 1);
      pos.set(0, THREE.MathUtils.lerp(0, -2.55, t), 0);
      rotZ = 0;
    } else if (u <= 0.50) {
      // Stage 2: Glide from front clearance (-2.55) to centered parallel side rest (x=1.65, y=4.35)
      const t = THREE.MathUtils.smoothstep((u - 0.22) / 0.28, 0, 1);
      pos.set(
        THREE.MathUtils.lerp(0, 1.65, t),
        THREE.MathUtils.lerp(-2.55, 4.35, t),
        THREE.MathUtils.lerp(0, 0.16, t)
      );
      rotZ = THREE.MathUtils.lerp(0, -0.02, t);
    } else if (u <= 0.80) {
      // Stage 3: Arc around outside from side rest up above rear tail while flipping 180°
      const t = THREE.MathUtils.smoothstep((u - 0.50) / 0.30, 0, 1);
      const lateralOut = 1.65 + Math.sin(t * Math.PI) * 0.65;
      pos.set(
        THREE.MathUtils.lerp(lateralOut, 0, t * t),
        THREE.MathUtils.lerp(4.35, 19.45, t),
        THREE.MathUtils.lerp(0.16, 0, t)
      );
      rotZ = THREE.MathUtils.lerp(-0.02, Math.PI, t);
    } else {
      // Stage 4: Slide coaxially down onto rear tail step (mouth y_parent = 17.27 - 5.12 = 12.15)
      const t = THREE.MathUtils.smoothstep((u - 0.80) / 0.20, 0, 1);
      pos.set(0, THREE.MathUtils.lerp(19.45, 17.27, t), 0);
      rotZ = Math.PI;
    }

    return { pos, rotZ };
  }

  // Exact non-overlapping axial offsets at explode = 1.0
  const EXPLODE_OFFSETS = {
    capOuter: -9.5,
    innerCapSeal: -3.6,
    nib: -1.5,
    regulator: -0.3,
    grip: 3.3,
    refill: 4.7,
    barrel: 12.9,
    tail: 13.9,
  };

  function updateKinematics(dt) {
    const dampSpeed = 6.5;
    currentCapProgress = THREE.MathUtils.damp(currentCapProgress, targetCapProgress, dampSpeed, dt);
    currentExplode = THREE.MathUtils.damp(currentExplode, targetExplode, 7.5, dt);

    const e = currentExplode;
    // As explode increases, smoothly align cap coaxially at front (u -> 0) so all 8 parts line up cleanly
    const effectiveCapU = currentCapProgress * (1 - THREE.MathUtils.smoothstep(e, 0.0, 0.35));
    const capPose = sampleCapPose(effectiveCapU);

    capAssembly.position.copy(capPose.pos);
    capAssembly.rotation.set(0, 0, capPose.rotZ);

    capOuterGroup.position.y = EXPLODE_OFFSETS.capOuter * e;
    innerCapSealGroup.position.y = EXPLODE_OFFSETS.innerCapSeal * e;
    nibGroup.position.y = EXPLODE_OFFSETS.nib * e;
    regulatorGroup.position.y = EXPLODE_OFFSETS.regulator * e;
    gripGroup.position.y = EXPLODE_OFFSETS.grip * e;
    refillGroup.position.y = EXPLODE_OFFSETS.refill * e;
    barrelGroup.position.y = EXPLODE_OFFSETS.barrel * e;
    tailGroup.position.y = EXPLODE_OFFSETS.tail * e;
  }

  function setCapState(stateName) {
    if (stateName in CAP_STATE_TARGETS) {
      targetCapProgress = CAP_STATE_TARGETS[stateName];
    }
  }

  function setExplodeTarget(val) {
    targetExplode = THREE.MathUtils.clamp(val, 0, 1);
  }

  function spinRollerball(distanceDelta) {
    ballMesh.rotation.x += distanceDelta * 18;
    ballMesh.rotation.z += distanceDelta * 12;
  }

  // Initialize default finish & ink
  setFinish('clear');
  setInkColor('black');

  return {
    root,
    penAssembly,
    calloutDefs,
    setFinish,
    setInkColor,
    setCapState,
    setExplodeTarget,
    getExplodeValue: () => currentExplode,
    getPostedFactor: () => THREE.MathUtils.smoothstep(currentCapProgress, 0.55, 1.0),
    getInkHex: () => INK_COLORS[currentInkId].hex,
    getFinishId: () => currentFinishId,
    getInkId: () => currentInkId,
    spinRollerball,
    updateKinematics,
  };
}
