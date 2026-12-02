import * as THREE from 'three';

/**
 * Interactive 3D Archival Cotton Signature Card & Rollerball Ink Engine
 */
export function createPaperSystem() {
  const PAPER_W = 17.6;
  const PAPER_D = 10.6;
  const PAPER_THICKNESS = 0.09;
  const SURFACE_Y = -1.35; // Top writing surface world Y when active

  const group = new THREE.Group();
  group.name = 'SignaturePaperGroup';
  group.visible = false;
  group.position.y = -4.5;

  // High-DPI Dynamic Ink Canvas
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 1234;
  const ctx = canvas.getContext('2d');

  const paperTexture = new THREE.CanvasTexture(canvas);
  paperTexture.colorSpace = THREE.SRGBColorSpace;
  paperTexture.anisotropy = 8;

  function drawFreshPaperBackground() {
    // Warm archival cotton rag base
    ctx.fillStyle = '#f2ebdd';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Subtle organic cotton paper fibers
    for (let i = 0; i < 4500; i++) {
      const x = Math.random() * canvas.width;
      const y = Math.random() * canvas.height;
      const alpha = 0.02 + Math.random() * 0.028;
      ctx.fillStyle = Math.random() > 0.5 ? `rgba(148, 134, 114, ${alpha})` : `rgba(255, 253, 248, ${alpha * 1.2})`;
      ctx.fillRect(x, y, 2 + Math.random() * 3, 1.5);
    }

    // Crisp outer border frame
    ctx.strokeStyle = 'rgba(108, 96, 80, 0.42)';
    ctx.lineWidth = 3;
    ctx.strokeRect(56, 56, canvas.width - 112, canvas.height - 112);

    // Header specimen caption
    ctx.fillStyle = 'rgba(88, 78, 65, 0.78)';
    ctx.font = '600 24px "SF Mono", Menlo, monospace';
    ctx.fillText('SPECIMEN CARD  ·  0.5mm DIRECT-LIQUID PIGMENT INK', 96, 114);

    ctx.textAlign = 'right';
    ctx.fillText('ARCHIVAL COTTON 300 GSM', canvas.width - 96, 114);
    ctx.textAlign = 'left';

    // Signature baseline & caption
    const baseLineY = canvas.height - 235;
    ctx.strokeStyle = 'rgba(108, 96, 80, 0.48)';
    ctx.lineWidth = 2.2;
    ctx.setLineDash([12, 9]);
    ctx.beginPath();
    ctx.moveTo(140, baseLineY);
    ctx.lineTo(canvas.width - 140, baseLineY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = 'rgba(92, 82, 68, 0.78)';
    ctx.font = '500 26px "PingFang SC", "Noto Sans SC", sans-serif';
    ctx.fillText('签名试写区  SIGNATURE', 140, baseLineY + 48);

    paperTexture.needsUpdate = true;
  }

  drawFreshPaperBackground();

  // Paper Card Materials (Top has dynamic ink canvas, sides/bottom warm cream stock)
  const sideMat = new THREE.MeshStandardMaterial({
    color: 0xe6decb,
    roughness: 0.9,
    metalness: 0.0,
    envMapIntensity: 0.3,
  });

  const topMat = new THREE.MeshStandardMaterial({
    map: paperTexture,
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.25,
  });

  const cardGeo = new THREE.BoxGeometry(PAPER_W, PAPER_THICKNESS, PAPER_D);
  const cardMesh = new THREE.Mesh(cardGeo, [sideMat, sideMat, topMat, sideMat, sideMat, sideMat]);
  cardMesh.position.y = -PAPER_THICKNESS / 2;
  cardMesh.receiveShadow = true;
  cardMesh.castShadow = true;
  group.add(cardMesh);

  // Subtle Dark Walnut / Slate Desk Backing Pad underneath the cotton card
  const padGeo = new THREE.BoxGeometry(PAPER_W + 0.9, 0.14, PAPER_D + 0.9);
  const padMat = new THREE.MeshStandardMaterial({
    color: 0x2a2724,
    roughness: 0.68,
    metalness: 0.06,
  });
  const padMesh = new THREE.Mesh(padGeo, padMat);
  padMesh.position.y = -PAPER_THICKNESS - 0.07;
  padMesh.receiveShadow = true;
  group.add(padMesh);

  // ============================================================================
  // INK DRAWING STATE & SMOOTH QUADRATIC SPLINE RENDERER
  // ============================================================================
  let isActive = false;
  let isPointerWriting = false;
  let lastUV = null;
  let midUV = null;
  let lastDrawTime = 0;

  const targetNibWorld = new THREE.Vector3(0, SURFACE_Y + 0.35, 0);
  const currentNibWorld = new THREE.Vector3(0, SURFACE_Y + 0.35, 0);
  const nibVelocity = new THREE.Vector2(0, 0);

  function uvToCanvas(uv) {
    return {
      x: uv.x * canvas.width,
      y: (1 - uv.y) * canvas.height,
    };
  }

  function uvToWorld(u, v, lift = 0) {
    return new THREE.Vector3(
      (u - 0.5) * PAPER_W,
      SURFACE_Y + lift,
      (1 - v - 0.5) * PAPER_D
    );
  }

  function beginStrokeAtUV(uv, inkHex) {
    const pt = uvToCanvas(uv);
    lastUV = uv.clone();
    midUV = uv.clone();
    lastDrawTime = performance.now();

    // Subtle rollerball touchdown micro-dot
    ctx.fillStyle = inkHex;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 3.2, 0, Math.PI * 2);
    ctx.fill();
    paperTexture.needsUpdate = true;
  }

  function extendStrokeToUV(uv, inkHex) {
    if (!lastUV) {
      beginStrokeAtUV(uv, inkHex);
      return 0;
    }

    const pPrev = uvToCanvas(lastUV);
    const pCurr = uvToCanvas(uv);
    const distPx = Math.hypot(pCurr.x - pPrev.x, pCurr.y - pPrev.y);
    if (distPx < 1.0) return 0;

    const now = performance.now();
    const dt = Math.max(5, now - lastDrawTime);
    const speed = distPx / dt; // px per ms

    // Direct-liquid 0.5mm rollerball line weight modulation
    const lineWidth = THREE.MathUtils.clamp(6.8 - speed * 1.1, 3.6, 6.8);

    const newMidUV = new THREE.Vector2(
      (lastUV.x + uv.x) * 0.5,
      (lastUV.y + uv.y) * 0.5
    );
    const pStartMid = uvToCanvas(midUV);
    const pEndMid = uvToCanvas(newMidUV);

    ctx.strokeStyle = inkHex;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pStartMid.x, pStartMid.y);
    ctx.quadraticCurveTo(pPrev.x, pPrev.y, pEndMid.x, pEndMid.y);
    ctx.stroke();

    paperTexture.needsUpdate = true;

    const worldDelta = distPx * (PAPER_W / canvas.width);
    lastUV.copy(uv);
    midUV.copy(newMidUV);
    lastDrawTime = now;
    return worldDelta;
  }

  function endStroke() {
    lastUV = null;
    midUV = null;
  }

  // ============================================================================
  // AUTO-SIGNATURE CALLIGRAPHIC DEMO SEQUENCE
  // ============================================================================
  // Generates a fluid multi-stroke cursive signature ("Atelier · 0.5" + underline flourish)
  function buildSignatureDemoStrokes() {
    const strokes = [];

    // Stroke 1: Sweeping calligraphic 'A' arch
    const s1 = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.20, 0.42, 0),
      new THREE.Vector3(0.245, 0.67, 0),
      new THREE.Vector3(0.275, 0.41, 0),
      new THREE.Vector3(0.215, 0.52, 0),
      new THREE.Vector3(0.315, 0.55, 0),
    ]).getPoints(55);
    strokes.push(s1);

    // Stroke 2: Flowing cursive 'telier' wave
    const s2 = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.320, 0.54, 0),
      new THREE.Vector3(0.335, 0.65, 0),
      new THREE.Vector3(0.342, 0.46, 0),
      new THREE.Vector3(0.372, 0.53, 0),
      new THREE.Vector3(0.360, 0.46, 0),
      new THREE.Vector3(0.402, 0.66, 0),
      new THREE.Vector3(0.408, 0.46, 0),
      new THREE.Vector3(0.438, 0.53, 0),
      new THREE.Vector3(0.468, 0.46, 0),
      new THREE.Vector3(0.498, 0.54, 0),
      new THREE.Vector3(0.532, 0.47, 0),
    ]).getPoints(85);
    strokes.push(s2);

    // Stroke 3: Crisp '0'
    const s3Pts = [];
    for (let i = 0; i <= 32; i++) {
      const a = (i / 32) * Math.PI * 2 + 0.8;
      s3Pts.push(new THREE.Vector3(0.615 + Math.cos(a) * 0.024, 0.52 + Math.sin(a) * 0.062, 0));
    }
    strokes.push(s3Pts);

    // Stroke 4: Decimal dot '.'
    strokes.push([
      new THREE.Vector3(0.656, 0.465, 0),
      new THREE.Vector3(0.658, 0.463, 0),
    ]);

    // Stroke 5: Crisp '5'
    const s5 = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.722, 0.585, 0),
      new THREE.Vector3(0.684, 0.582, 0),
      new THREE.Vector3(0.680, 0.532, 0),
      new THREE.Vector3(0.720, 0.518, 0),
      new THREE.Vector3(0.715, 0.458, 0),
      new THREE.Vector3(0.676, 0.465, 0),
    ]).getPoints(42);
    strokes.push(s5);

    // Stroke 6: Expressive tapered signature underline loop flourish
    const s6 = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.22, 0.37, 0),
      new THREE.Vector3(0.48, 0.395, 0),
      new THREE.Vector3(0.77, 0.385, 0),
      new THREE.Vector3(0.72, 0.345, 0),
      new THREE.Vector3(0.58, 0.355, 0),
    ]).getPoints(60);
    strokes.push(s6);

    return strokes;
  }

  let autoState = null;

  function triggerAutoSignature() {
    autoState = {
      strokes: buildSignatureDemoStrokes(),
      strokeIndex: 0,
      pointFloat: 0,
      hopTimer: 0,
      inHop: true,
    };
    endStroke();
  }

  function cancelAutoSignature() {
    if (autoState) {
      autoState = null;
      endStroke();
    }
  }

  // ============================================================================
  // POINTER RAYCAST HANDLERS
  // ============================================================================
  const raycaster = new THREE.Raycaster();

  function raycastPaperUV(ndcPointer, camera) {
    raycaster.setFromCamera(ndcPointer, camera);
    const hits = raycaster.intersectObject(cardMesh, false);
    // Face materialIndex 2 is the top (+Y) surface of BoxGeometry
    for (const hit of hits) {
      if (hit.uv && hit.face && hit.face.normal.y > 0.8) {
        return hit.uv;
      }
    }
    return null;
  }

  function handlePointerDown(ndcPointer, camera, inkHex) {
    if (!isActive) return false;
    const uv = raycastPaperUV(ndcPointer, camera);
    if (!uv) return false;

    cancelAutoSignature();
    isPointerWriting = true;
    beginStrokeAtUV(uv, inkHex);
    targetNibWorld.copy(uvToWorld(uv.x, uv.y, 0.004));
    return true;
  }

  function handlePointerMove(ndcPointer, camera, inkHex, onBallSpin) {
    if (!isActive) return;
    const uv = raycastPaperUV(ndcPointer, camera);
    if (!uv) return;

    if (isPointerWriting) {
      const dist = extendStrokeToUV(uv, inkHex);
      if (dist > 0 && onBallSpin) onBallSpin(dist);
      targetNibWorld.copy(uvToWorld(uv.x, uv.y, 0.004));
    } else if (!autoState) {
      // Hover smoothly slightly above paper
      targetNibWorld.copy(uvToWorld(uv.x, uv.y, 0.28));
    }
  }

  function handlePointerUp() {
    if (isPointerWriting) {
      isPointerWriting = false;
      endStroke();
      targetNibWorld.y = SURFACE_Y + 0.28;
    }
  }

  // ============================================================================
  // FRAME UPDATE
  // ============================================================================
  function setActive(flag) {
    isActive = flag;
    if (flag) {
      group.visible = true;
      targetNibWorld.set(0, SURFACE_Y + 0.32, 0.2);
      currentNibWorld.copy(targetNibWorld);
    } else {
      cancelAutoSignature();
      isPointerWriting = false;
      endStroke();
    }
  }

  function clearPaper() {
    cancelAutoSignature();
    drawFreshPaperBackground();
  }

  function update(dt, inkHex, onBallSpin) {
    // Animate paper card entrance / exit
    const targetGroupY = isActive ? SURFACE_Y : -5.5;
    group.position.y = THREE.MathUtils.damp(group.position.y, targetGroupY, 7.5, dt);
    if (!isActive && Math.abs(group.position.y - targetGroupY) < 0.08) {
      group.visible = false;
    }

    if (!isActive) return null;

    // Advance Auto-Signature Demo if active
    if (autoState) {
      const currentStroke = autoState.strokes[autoState.strokeIndex];
      if (!currentStroke) {
        autoState = null;
        endStroke();
        targetNibWorld.y = SURFACE_Y + 0.32;
      } else if (autoState.inHop) {
        const startPt = currentStroke[0];
        targetNibWorld.copy(uvToWorld(startPt.x, startPt.y, 0.26));
        autoState.hopTimer += dt;
        if (autoState.hopTimer >= 0.14) {
          autoState.inHop = false;
          autoState.hopTimer = 0;
          const uv = new THREE.Vector2(startPt.x, startPt.y);
          beginStrokeAtUV(uv, inkHex);
          targetNibWorld.copy(uvToWorld(uv.x, uv.y, 0.004));
        }
      } else {
        // Advance along stroke points smoothly
        const speedPtsPerSec = 135;
        const prevIdx = Math.floor(autoState.pointFloat);
        autoState.pointFloat += dt * speedPtsPerSec;
        const maxIdx = Math.min(currentStroke.length - 1, Math.floor(autoState.pointFloat));

        for (let k = prevIdx + 1; k <= maxIdx; k++) {
          const p = currentStroke[k];
          const uv = new THREE.Vector2(p.x, p.y);
          const dist = extendStrokeToUV(uv, inkHex);
          if (dist > 0 && onBallSpin) onBallSpin(dist);
          targetNibWorld.copy(uvToWorld(uv.x, uv.y, 0.004));
        }

        if (autoState.pointFloat >= currentStroke.length - 1) {
          endStroke();
          autoState.strokeIndex += 1;
          autoState.pointFloat = 0;
          autoState.inHop = true;
          autoState.hopTimer = 0;
        }
      }
    }

    const prevX = currentNibWorld.x;
    const prevZ = currentNibWorld.z;
    const followSpeed = isPointerWriting || autoState ? 28 : 14;

    currentNibWorld.x = THREE.MathUtils.damp(currentNibWorld.x, targetNibWorld.x, followSpeed, dt);
    currentNibWorld.y = THREE.MathUtils.damp(currentNibWorld.y, targetNibWorld.y, 22, dt);
    currentNibWorld.z = THREE.MathUtils.damp(currentNibWorld.z, targetNibWorld.z, followSpeed, dt);

    const safeDt = Math.max(dt, 0.001);
    const vx = (currentNibWorld.x - prevX) / safeDt;
    const vz = (currentNibWorld.z - prevZ) / safeDt;
    nibVelocity.x = THREE.MathUtils.damp(nibVelocity.x, vx, 12, dt);
    nibVelocity.y = THREE.MathUtils.damp(nibVelocity.y, vz, 12, dt);

    return {
      nibPosition: currentNibWorld,
      velocity: nibVelocity,
    };
  }

  return {
    group,
    setActive,
    isActive: () => isActive,
    isWritingStroke: () => isPointerWriting,
    clearPaper,
    triggerAutoSignature,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    update,
  };
}
