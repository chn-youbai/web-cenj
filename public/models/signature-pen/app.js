import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createSignaturePen } from './penModel.js';
import { createPaperSystem } from './paperSystem.js';

// ============================================================================
// DOM ELEMENTS
// ============================================================================
const stageContainer = document.getElementById('stage-container');
const canvas = document.getElementById('webgl-canvas');
const calloutsLayer = document.getElementById('callouts-layer');
const calloutsSvg = document.getElementById('callouts-svg');
const calloutsCardsHost = document.getElementById('callouts-cards');

const btnLabels = document.getElementById('btn-toggle-labels');
const btnResetCam = document.getElementById('btn-reset-camera');
const btnTheme = document.getElementById('btn-toggle-theme');
const themeBtnText = document.getElementById('theme-btn-text');

const modeButtons = document.querySelectorAll('[data-mode]');
const explodeSlider = document.getElementById('explode-slider');
const explodeReadout = document.getElementById('explode-readout');
const finishButtons = document.querySelectorAll('[data-finish]');
const inkButtons = document.querySelectorAll('[data-ink]');

const writingBar = document.getElementById('writing-bar');
const btnAutoSign = document.getElementById('btn-auto-sign');
const btnClearPaper = document.getElementById('btn-clear-paper');
const specStatusEl = document.getElementById('spec-live-status');

// ============================================================================
// THREE.JS RENDERER, SCENE & STUDIO ENVIRONMENT
// ============================================================================
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();

const pmremGenerator = new THREE.PMREMGenerator(renderer);
const roomEnvTexture = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environment = roomEnvTexture;

// Camera & OrbitControls
const camera = new THREE.PerspectiveCamera(35, window.innerWidth / window.innerHeight, 0.1, 200);
camera.position.set(0.8, 2.6, 16.5);

const controls = new OrbitControls(camera, stageContainer);
controls.enableDamping = true;
controls.dampingFactor = 0.065;
controls.minDistance = 5.5;
controls.maxDistance = 68;
controls.maxPolarAngle = Math.PI * 0.82;
controls.target.set(0, 0.15, 0);
controls.update();

// Studio 3-Point Lighting
const hemiLight = new THREE.HemisphereLight(0xfffcf5, 0xd8d2c7, 0.65);
scene.add(hemiLight);

const keyLight = new THREE.DirectionalLight(0xfffaf0, 2.2);
keyLight.position.set(8, 16, 12);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.camera.near = 2;
keyLight.shadow.camera.far = 48;
keyLight.shadow.camera.left = -22;
keyLight.shadow.camera.right = 22;
keyLight.shadow.camera.top = 14;
keyLight.shadow.camera.bottom = -14;
keyLight.shadow.bias = -0.0004;
keyLight.shadow.radius = 3.5;
scene.add(keyLight);

const rimLight = new THREE.DirectionalLight(0xeef4ff, 1.25);
rimLight.position.set(-12, 9, -11);
scene.add(rimLight);

const underFillLight = new THREE.DirectionalLight(0xf7efe2, 0.45);
underFillLight.position.set(0, -10, 6);
scene.add(underFillLight);

// Soft Studio Shadow Catcher Plane (for floating inspection mode)
const shadowFloorMat = new THREE.ShadowMaterial({ opacity: 0.13 });
const shadowFloor = new THREE.Mesh(new THREE.PlaneGeometry(80, 40), shadowFloorMat);
shadowFloor.rotation.x = -Math.PI / 2;
shadowFloor.position.y = -2.35;
shadowFloor.receiveShadow = true;
scene.add(shadowFloor);

// ============================================================================
// BUILD 3D PEN & INTERACTIVE SIGNATURE PAPER
// ============================================================================
const pen = createSignaturePen();
scene.add(pen.root);

const paper = createPaperSystem();
scene.add(paper.group);

// ============================================================================
// STUDIO CAMERA & PEN POSE CHOREOGRAPHY
// ============================================================================
let currentMode = 'capped'; // 'capped' | 'posted' | 'side' | 'write'
let labelsEnabled = false;
let isDarkTheme = false;
let idleFloatPhase = 0;

// Camera smooth glide state
let cameraGlide = null;

function computeResponsiveStudioDistance(explodeVal, mode = currentMode) {
  const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
  const aspectScale = aspect < 1.25 ? 1.25 / Math.max(aspect, 0.52) : 1.0;
  const closedDist = mode === 'posted' ? 19.6 : 16.2;
  const baseDist = THREE.MathUtils.lerp(closedDist, 41.5, explodeVal);
  return baseDist * aspectScale;
}

function glideCameraTo(targetPos, targetLookAt, duration = 0.75) {
  cameraGlide = {
    startPos: camera.position.clone(),
    endPos: targetPos.clone(),
    startTarget: controls.target.clone(),
    endTarget: targetLookAt.clone(),
    elapsed: 0,
    duration,
  };
}

function setIdealStudioCamera(explodeVal = pen.getExplodeValue(), instant = false) {
  const dist = computeResponsiveStudioDistance(explodeVal, currentMode);
  const pos = new THREE.Vector3(0.8, 2.6, dist);
  const look = new THREE.Vector3(0, 0.15, 0);
  if (instant) {
    camera.position.copy(pos);
    controls.target.copy(look);
    controls.update();
  } else {
    glideCameraTo(pos, look, 0.72);
  }
}

setIdealStudioCamera(0, true);

// ============================================================================
// 3D-TO-2D ARCHITECTURAL CALLOUT SYSTEM
// ============================================================================
const calloutElements = pen.calloutDefs.map((def) => {
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  line.setAttribute('class', 'callout-leader');
  calloutsSvg.appendChild(line);

  const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  dot.setAttribute('class', 'callout-anchor-dot');
  dot.setAttribute('r', '3.2');
  calloutsSvg.appendChild(dot);

  const card = document.createElement('div');
  card.className = 'callout-card';
  card.innerHTML = `<div class="callout-title">${def.title}</div><div class="callout-sub">${def.sub}</div>`;
  calloutsCardsHost.appendChild(card);

  return { def, line, dot, card };
});

const tempVec = new THREE.Vector3();

function updateCalloutsOverlay() {
  if (!labelsEnabled || currentMode === 'write') {
    calloutsLayer.classList.add('hidden');
    return;
  }
  calloutsLayer.classList.remove('hidden');

  const w = window.innerWidth;
  const h = window.innerHeight;
  const explodeVal = pen.getExplodeValue();

  const visibleItems = [];

  for (const item of calloutElements) {
    if (item.def.onlyWhenExploded && explodeVal < 0.25) {
      item.card.style.display = 'none';
      item.line.style.display = 'none';
      item.dot.style.display = 'none';
      continue;
    }

    tempVec.copy(item.def.localPos);
    item.def.group.localToWorld(tempVec);
    const projected = tempVec.clone().project(camera);

    if (projected.z > 1 || projected.z < -1) {
      item.card.style.display = 'none';
      item.line.style.display = 'none';
      item.dot.style.display = 'none';
      continue;
    }

    const sx = (projected.x * 0.5 + 0.5) * w;
    const sy = (-projected.y * 0.5 + 0.5) * h;

    visibleItems.push({ item, sx, sy });
  }

  // Sort left-to-right to distribute cleanly into alternating top/bottom rails
  visibleItems.sort((a, b) => a.sx - b.sx);

  const rails = { top: [], bottom: [] };
  visibleItems.forEach((entry, idx) => {
    const isTop = idx % 2 === 0;
    const railName = isTop ? 'top' : 'bottom';
    const tierOffset = (Math.floor(idx / 2) % 2) * 38;
    const rawCardY = isTop
      ? Math.max(96, entry.sy - 96 - tierOffset)
      : Math.min(h - 142, entry.sy + 96 + tierOffset);
    const cardX = THREE.MathUtils.clamp(entry.sx, 95, w - 95);

    rails[railName].push({
      ...entry,
      isTop,
      cardX,
      cardY: rawCardY,
    });
  });

  // Relax horizontal collisions within each rail
  const minHorizontalGap = 162;
  ['top', 'bottom'].forEach((railKey) => {
    const list = rails[railKey];
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 1; i < list.length; i++) {
        const diff = list[i].cardX - list[i - 1].cardX;
        if (diff < minHorizontalGap) {
          const push = (minHorizontalGap - diff) * 0.5;
          list[i - 1].cardX = Math.max(92, list[i - 1].cardX - push);
          list[i].cardX = Math.min(w - 92, list[i].cardX + push);
        }
      }
    }

    for (const node of list) {
      const { item, sx, sy, cardX, cardY, isTop } = node;
      item.card.style.display = 'block';
      item.line.style.display = 'block';
      item.dot.style.display = 'block';

      item.card.style.left = `${cardX}px`;
      item.card.style.top = `${cardY}px`;

      item.dot.setAttribute('cx', sx.toFixed(1));
      item.dot.setAttribute('cy', sy.toFixed(1));

      const cardEdgeY = isTop ? cardY + 21 : cardY - 21;
      const midY = isTop ? sy - 26 : sy + 26;
      item.line.setAttribute(
        'points',
        `${sx.toFixed(1)},${sy.toFixed(1)} ${sx.toFixed(1)},${midY.toFixed(1)} ${cardX.toFixed(1)},${cardEdgeY.toFixed(1)}`
      );
    }
  });
}

// ============================================================================
// UI INTERACTION CONTROLLERS
// ============================================================================
function updateStatusCaption() {
  const modeNames = {
    capped: '合盖收纳态 · 143.5 mm',
    posted: '尾插配重态 · 177.5 mm',
    side: '拔帽展示态 · Ø0.5mm 露锋',
    write: '纸面挥毫态 · 实时导墨试写',
  };
  specStatusEl.textContent = modeNames[currentMode] || modeNames.capped;
}

function setMode(newMode) {
  currentMode = newMode;
  modeButtons.forEach((btn) => {
    const active = btn.dataset.mode === newMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  if (newMode === 'write') {
    // Collapse exploded view, post cap onto back, present cotton paper & glide camera
    explodeSlider.value = '0';
    explodeReadout.textContent = '0%';
    pen.setExplodeTarget(0);
    pen.setCapState('posted');

    paper.setActive(true);
    shadowFloor.visible = false;
    writingBar.classList.add('visible');
    stageContainer.classList.add('writing-cursor');

    const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
    const camScale = aspect < 1.1 ? 1.28 : 1.0;
    glideCameraTo(
      new THREE.Vector3(0.4, 11.2 * camScale, 13.8 * camScale),
      new THREE.Vector3(0, -1.2, 0.4),
      0.8
    );

    // Trigger automatic fluid signature demo on first entry if paper is clean
    if (!hasPlayedInitialDemo) {
      hasPlayedInitialDemo = true;
      setTimeout(() => {
        if (currentMode === 'write') paper.triggerAutoSignature();
      }, 480);
    }
  } else {
    paper.setActive(false);
    shadowFloor.visible = true;
    writingBar.classList.remove('visible');
    stageContainer.classList.remove('writing-cursor');
    controls.enabled = true;

    pen.setCapState(newMode);
    const eVal = parseFloat(explodeSlider.value) / 100;
    setIdealStudioCamera(eVal, false);
  }

  updateStatusCaption();
}

let hasPlayedInitialDemo = false;

modeButtons.forEach((btn) => {
  btn.addEventListener('click', () => setMode(btn.dataset.mode));
});

// Exploded View Slider
function applyExplodePercent(pct, adjustCamera = true) {
  const clamped = THREE.MathUtils.clamp(pct, 0, 100);
  explodeSlider.value = String(Math.round(clamped));
  explodeReadout.textContent = `${Math.round(clamped)}%`;

  if (clamped > 0 && currentMode === 'write') {
    setMode('capped');
  }

  const norm = clamped / 100;
  pen.setExplodeTarget(norm);

  if (adjustCamera && currentMode !== 'write') {
    const targetDist = computeResponsiveStudioDistance(norm);
    const dir = camera.position.clone().sub(controls.target).normalize();
    if (dir.lengthSq() < 0.001) dir.set(0.05, 0.16, 0.98).normalize();
    glideCameraTo(
      controls.target.clone().addScaledVector(dir, targetDist),
      new THREE.Vector3(0, 0.15, 0),
      0.35
    );
  }
}

explodeSlider.addEventListener('input', (e) => {
  applyExplodePercent(parseFloat(e.target.value), true);
});

explodeReadout.addEventListener('click', () => {
  const next = parseFloat(explodeSlider.value) > 10 ? 0 : 100;
  applyExplodePercent(next, true);
  if (next === 100 && !labelsEnabled) {
    setLabelsEnabled(true);
  }
});

// Finish Swatches
finishButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.finish;
    pen.setFinish(id);
    finishButtons.forEach((b) => b.classList.toggle('active', b === btn));
  });
});

// Ink Color Swatches
inkButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.ink;
    pen.setInkColor(id);
    inkButtons.forEach((b) => b.classList.toggle('active', b === btn));
  });
});

// Component Callout Labels Toggle
function setLabelsEnabled(flag) {
  labelsEnabled = flag;
  btnLabels.setAttribute('aria-pressed', String(flag));
}

btnLabels.addEventListener('click', () => {
  if (currentMode === 'write') {
    setMode('capped');
  }
  setLabelsEnabled(!labelsEnabled);
});

// Reset Camera
btnResetCam.addEventListener('click', () => {
  if (currentMode === 'write') {
    const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
    const camScale = aspect < 1.1 ? 1.28 : 1.0;
    glideCameraTo(
      new THREE.Vector3(0.4, 11.2 * camScale, 13.8 * camScale),
      new THREE.Vector3(0, -1.2, 0.4),
      0.65
    );
  } else {
    setIdealStudioCamera(pen.getExplodeValue(), false);
  }
});

// Studio Light / Dark Theme Toggle
btnTheme.addEventListener('click', () => {
  isDarkTheme = !isDarkTheme;
  document.documentElement.setAttribute('data-theme', isDarkTheme ? 'dark' : 'light');
  themeBtnText.textContent = isDarkTheme ? '明室展台' : '暗房展台';
  shadowFloorMat.opacity = isDarkTheme ? 0.34 : 0.13;
  renderer.toneMappingExposure = isDarkTheme ? 1.16 : 1.08;
});

// Writing Bar Actions
btnAutoSign.addEventListener('click', () => {
  paper.triggerAutoSignature();
});

btnClearPaper.addEventListener('click', () => {
  paper.clearPaper();
});

// ============================================================================
// POINTER INTERACTION FOR 3D WRITING ON PAPER
// ============================================================================
const ndcPointer = new THREE.Vector2();

function updatePointerNDC(event) {
  const rect = stageContainer.getBoundingClientRect();
  ndcPointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  ndcPointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
}

stageContainer.addEventListener('pointerdown', (event) => {
  // Cancel camera auto-glide when user manually grabs viewport
  cameraGlide = null;

  if (currentMode === 'write' && event.button === 0) {
    updatePointerNDC(event);
    const hitPaper = paper.handlePointerDown(ndcPointer, camera, pen.getInkHex());
    if (hitPaper) {
      controls.enabled = false;
    }
  }
});

window.addEventListener('pointermove', (event) => {
  if (currentMode !== 'write') return;
  updatePointerNDC(event);
  paper.handlePointerMove(ndcPointer, camera, pen.getInkHex(), (dist) => {
    pen.spinRollerball(dist);
  });
});

window.addEventListener('pointerup', () => {
  if (currentMode === 'write') {
    paper.handlePointerUp();
    controls.enabled = true;
  }
});

// ============================================================================
// RESIZE HANDLING
// ============================================================================
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ============================================================================
// MAIN ANIMATION LOOP
// ============================================================================
const studioEuler = new THREE.Euler(0.16, 0.16, -Math.PI / 2 + 0.15, 'XYZ');
const studioTargetQuat = new THREE.Quaternion().setFromEuler(studioEuler);
const writeTargetQuat = new THREE.Quaternion();
const writeEuler = new THREE.Euler(0, 0, 0, 'XYZ');
const midLocalVec = new THREE.Vector3();
const desiredRootPos = new THREE.Vector3();

// Set exact initial studio pose prior to first rendered frame
pen.root.quaternion.copy(studioTargetQuat);
midLocalVec.set(0, 6.8, 0).applyQuaternion(pen.root.quaternion);
pen.root.position.set(0, 0.22, 0).sub(midLocalVec);

let lastFrameTime = performance.now();

function animate() {
  requestAnimationFrame(animate);
  const now = performance.now();
  const dt = THREE.MathUtils.clamp((now - lastFrameTime) / 1000, 0.001, 0.05);
  lastFrameTime = now;

  // 1. Update Pen Cap & Explode Kinematics
  pen.updateKinematics(dt);

  // 2. Update Paper System & Root Pen Pose
  const paperState = paper.update(dt, pen.getInkHex(), (dist) => pen.spinRollerball(dist));

  if (currentMode === 'write' && paperState) {
    // Position pen's y=0 rollerball tip directly at the paper contact/hover point!
    desiredRootPos.copy(paperState.nibPosition);
    pen.root.position.lerp(desiredRootPos, 1 - Math.exp(-26 * dt));

    // Ergonomic right-handed ~56° writing tilt + dynamic micro-sway with hand velocity
    const swayZ = THREE.MathUtils.clamp(-paperState.velocity.x * 0.018, -0.14, 0.14);
    const swayX = THREE.MathUtils.clamp(paperState.velocity.y * 0.018, -0.14, 0.14);
    writeEuler.set(-0.34 + swayX, 0.12, -0.58 + swayZ);
    writeTargetQuat.setFromEuler(writeEuler);
    pen.root.quaternion.slerp(writeTargetQuat, 1 - Math.exp(-16 * dt));
  } else {
    // Studio Inspection Pose: center geometric midpoint of pen at (0, 0.22, 0) with gentle breathing float
    idleFloatPhase += dt * 1.15;
    const explodeVal = pen.getExplodeValue();
    const gentleBobY = Math.sin(idleFloatPhase) * 0.06 * (1 - explodeVal * 0.6);
    const gentleRollX = 0.16 + Math.cos(idleFloatPhase * 0.7) * 0.025;

    studioEuler.set(gentleRollX, 0.16, -Math.PI / 2 + 0.15);
    studioTargetQuat.setFromEuler(studioEuler);
    pen.root.quaternion.slerp(studioTargetQuat, 1 - Math.exp(-10 * dt));

    const postedMid = THREE.MathUtils.lerp(6.8, 8.75, pen.getPostedFactor());
    const axialMid = THREE.MathUtils.lerp(postedMid, 8.95, explodeVal);
    midLocalVec.set(0, axialMid, 0).applyQuaternion(pen.root.quaternion);
    desiredRootPos.set(0, 0.22 + gentleBobY, 0).sub(midLocalVec);
    pen.root.position.lerp(desiredRootPos, 1 - Math.exp(-12 * dt));
  }

  // 3. Smooth Camera Glide
  if (cameraGlide) {
    cameraGlide.elapsed += dt;
    const rawT = Math.min(cameraGlide.elapsed / cameraGlide.duration, 1);
    const eased = 1 - Math.pow(1 - rawT, 3);
    camera.position.lerpVectors(cameraGlide.startPos, cameraGlide.endPos, eased);
    controls.target.lerpVectors(cameraGlide.startTarget, cameraGlide.endTarget, eased);
    if (rawT >= 1) cameraGlide = null;
  }

  controls.update();
  renderer.render(scene, camera);

  // 4. Update 3D-tracked SVG/HTML Callout Labels
  updateCalloutsOverlay();
}

requestAnimationFrame(animate);
