/**
 * 昼夜光影系统：太阳/月亮轨道、星辰、漂浮体素云层与天空雾色平滑插值
 */

import * as THREE from "three";
import { hash2D } from "./noise";

export interface SkySystem {
  /** 标准化时间 [0, 1)：0.25 = 清晨，0.5 = 正午，0.75 = 黄昏，0.0 = 午夜 */
  timeOfDay: number;
  paused: boolean;
  /** 昼夜循环总时长（秒），默认 300 秒一昼夜 */
  dayDurationSeconds: number;
  update: (
    dt: number,
    playerX: number,
    playerZ: number,
    fogNear: number,
    fogFar: number,
    eyeY: number,
  ) => void;
  setPreset: (preset: "morning" | "noon" | "sunset" | "night") => void;
  getTimeLabel: () => string;
  dispose: () => void;
}

interface SkyPalette {
  sky: THREE.Color;
  fog: THREE.Color;
  sun: THREE.Color;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  sunIntensity: number;
  hemiIntensity: number;
}

const PALETTES: Record<"night" | "dawn" | "noon" | "sunset", SkyPalette> = {
  night: {
    sky: new THREE.Color(0x0f1629),
    fog: new THREE.Color(0x131d36),
    sun: new THREE.Color(0x88a8e8),
    hemiSky: new THREE.Color(0x283a66),
    hemiGround: new THREE.Color(0x121622),
    sunIntensity: 0.35,
    hemiIntensity: 0.45,
  },
  dawn: {
    sky: new THREE.Color(0xe6a17c),
    fog: new THREE.Color(0xf0bfa0),
    sun: new THREE.Color(0xffc088),
    hemiSky: new THREE.Color(0xffd5b0),
    hemiGround: new THREE.Color(0x5c493e),
    sunIntensity: 0.92,
    hemiIntensity: 0.72,
  },
  noon: {
    sky: new THREE.Color(0x50b6f5),
    fog: new THREE.Color(0xd3edfa),
    sun: new THREE.Color(0xfff8e8),
    hemiSky: new THREE.Color(0xcce6ff),
    hemiGround: new THREE.Color(0x5c684f),
    sunIntensity: 1.2,
    hemiIntensity: 0.85,
  },
  sunset: {
    sky: new THREE.Color(0x676fa1),
    fog: new THREE.Color(0xffb57d),
    sun: new THREE.Color(0xffac5c),
    hemiSky: new THREE.Color(0xffe8d9),
    hemiGround: new THREE.Color(0x907476),
    sunIntensity: 0.85,
    hemiIntensity: 0.94,
  },
};

function lerpPalette(a: SkyPalette, b: SkyPalette, t: number, out: SkyPalette): void {
  out.sky.copy(a.sky).lerp(b.sky, t);
  out.fog.copy(a.fog).lerp(b.fog, t);
  out.sun.copy(a.sun).lerp(b.sun, t);
  out.hemiSky.copy(a.hemiSky).lerp(b.hemiSky, t);
  out.hemiGround.copy(a.hemiGround).lerp(b.hemiGround, t);
  out.sunIntensity = a.sunIntensity + (b.sunIntensity - a.sunIntensity) * t;
  out.hemiIntensity = a.hemiIntensity + (b.hemiIntensity - a.hemiIntensity) * t;
}

export function createSkySystem(scene: THREE.Scene): SkySystem {
  const skyColor = new THREE.Color(0x50b6f5);
  const fog = new THREE.Fog(0xd3edfa, 36, 92);
  scene.background = skyColor;
  scene.fog = fog;

  const hemiLight = new THREE.HemisphereLight(0xcce6ff, 0x5c684f, 0.85);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xfff8e8, 1.2);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  Object.assign(sunLight.shadow.camera, {
    left: -26,
    right: 26,
    top: 26,
    bottom: -26,
    near: 0.1,
    far: 125,
  });
  sunLight.shadow.camera.updateProjectionMatrix();
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.035;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // 天体群组（随玩家位置居中，避免走到天边）
  const skyGroup = new THREE.Group();
  scene.add(skyGroup);
  const sunDirection = new THREE.Vector3();
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(175, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        zenith: { value: skyColor },
        horizon: { value: fog.color },
        sunDir: { value: sunDirection },
      },
      vertexShader:
        "varying vec3 ray; void main(){ray=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}",
      fragmentShader: `uniform vec3 zenith,horizon,sunDir;
    varying vec3 ray;
    void main(){
      vec3 dir=normalize(ray);
      float h=dir.y;
      vec3 sky=mix(horizon,zenith,smoothstep(.02,.49,h));
      float light=max(0.,dot(dir,sunDir));
      sky+=vec3(1.,.68,.29)*(pow(light,14.)*.33+pow(light,112.)*.62);
      gl_FragColor=vec4(sky,1.);
      #include <colorspace_fragment>
    }`,
    }),
  );
  dome.renderOrder = -10;
  skyGroup.add(dome);

  const sunMat = new THREE.MeshBasicMaterial({ color: 0xfffffa, fog: false });
  const sunMesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), sunMat);
  skyGroup.add(sunMesh);

  const moonMat = new THREE.MeshBasicMaterial({ color: 0xdbe8ff, fog: false });
  const moonMesh = new THREE.Mesh(new THREE.BoxGeometry(7.5, 7.5, 7.5), moonMat);
  skyGroup.add(moonMesh);

  // 星空粒子
  const starPositions: number[] = [];
  for (let i = 0; i < 240; i++) {
    const theta = hash2D(991, i, 1) * Math.PI * 2;
    const phi = Math.acos(0.15 + hash2D(991, i, 2) * 0.85);
    const r = 135;
    starPositions.push(
      r * Math.sin(phi) * Math.cos(theta),
      r * Math.cos(phi),
      r * Math.sin(phi) * Math.sin(theta),
    );
  }
  const starGeom = new THREE.BufferGeometry();
  starGeom.setAttribute("position", new THREE.Float32BufferAttribute(starPositions, 3));
  const starMat = new THREE.PointsMaterial({
    color: 0xffffff,
    size: 1.5,
    transparent: true,
    opacity: 0,
    fog: false,
  });
  const stars = new THREE.Points(starGeom, starMat);
  skyGroup.add(stars);

  // 经典扁平方块云层（InstancedMesh 仅 1 次 Draw Call）
  const cloudCount = 34;
  const cloudGeom = new THREE.BoxGeometry(1, 1, 1);
  const cloudMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.52,
    fog: false,
  });
  const cloudMesh = new THREE.InstancedMesh(cloudGeom, cloudMat, cloudCount);
  const cloudSeeds: Array<{ ox: number; oz: number; sx: number; sz: number; y: number }> = [];
  for (let i = 0; i < cloudCount; i++) {
    cloudSeeds.push({
      ox: (hash2D(503, i, 1) - 0.5) * 200,
      oz: (hash2D(503, i, 2) - 0.5) * 200,
      sx: 8 + Math.floor(hash2D(503, i, 3) * 14),
      sz: 5 + Math.floor(hash2D(503, i, 4) * 10),
      y: 57 + Math.floor(hash2D(503, i, 5) * 5),
    });
  }
  scene.add(cloudMesh);

  const dummy = new THREE.Object3D();
  const blended: SkyPalette = {
    sky: new THREE.Color(),
    fog: new THREE.Color(),
    sun: new THREE.Color(),
    hemiSky: new THREE.Color(),
    hemiGround: new THREE.Color(),
    sunIntensity: 1,
    hemiIntensity: 0.8,
  };

  let cloudDrift = 0;

  const system: SkySystem = {
    timeOfDay: 0.42, // 默认明媚上午
    paused: false,
    dayDurationSeconds: 300,

    setPreset(preset) {
      if (preset === "morning") this.timeOfDay = 0.27;
      else if (preset === "noon") this.timeOfDay = 0.5;
      else if (preset === "sunset") this.timeOfDay = 0.75;
      else this.timeOfDay = 0.04;
    },

    getTimeLabel() {
      const totalMinutes = Math.floor(this.timeOfDay * 24 * 60);
      const hh = Math.floor(totalMinutes / 60) % 24;
      const mm = totalMinutes % 60;
      const phase =
        hh >= 5 && hh < 8
          ? "清晨"
          : hh >= 8 && hh < 17
            ? "白昼"
            : hh >= 17 && hh < 20
              ? "黄昏"
              : "夜晚";
      return `${phase} ${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    },

    update(dt, playerX, playerZ, fogNear, fogFar, eyeY) {
      if (!this.paused) {
        this.timeOfDay = (this.timeOfDay + dt / this.dayDurationSeconds) % 1;
      }
      cloudDrift += dt * 1.15;

      const t = this.timeOfDay;
      // 0.00 午夜 -> 0.25 清晨 -> 0.50 正午 -> 0.75 黄昏 -> 1.00 午夜
      if (t < 0.2) {
        lerpPalette(PALETTES.night, PALETTES.night, 0, blended);
      } else if (t < 0.3) {
        lerpPalette(PALETTES.night, PALETTES.dawn, (t - 0.2) / 0.1, blended);
      } else if (t < 0.4) {
        lerpPalette(PALETTES.dawn, PALETTES.noon, (t - 0.3) / 0.1, blended);
      } else if (t < 0.6) {
        lerpPalette(PALETTES.noon, PALETTES.noon, 0, blended);
      } else if (t < 0.72) {
        lerpPalette(PALETTES.noon, PALETTES.sunset, (t - 0.6) / 0.12, blended);
      } else if (t < 0.84) {
        lerpPalette(PALETTES.sunset, PALETTES.night, (t - 0.72) / 0.12, blended);
      } else {
        lerpPalette(PALETTES.night, PALETTES.night, 0, blended);
      }

      skyColor.copy(blended.sky);
      fog.color.copy(blended.fog);
      fog.near = fogNear;
      fog.far = fogFar;

      hemiLight.color.copy(blended.hemiSky);
      hemiLight.groundColor.copy(blended.hemiGround);
      hemiLight.intensity = blended.hemiIntensity * 2.1;

      // 太阳轨道角（t=0.5 位于天顶）
      const sunAngle = (t - 0.25) * Math.PI * 2;
      const orbitR = 125;
      const sx = Math.cos(sunAngle) * orbitR;
      const sy = Math.sin(sunAngle) * orbitR;
      const sz = -28;

      skyGroup.position.set(playerX, eyeY, playerZ);
      sunMesh.position.set(sx, sy, sz);
      sunDirection.copy(sunMesh.position).normalize();
      moonMesh.position.set(-sx, -sy, -sz);

      const isNight = sy < -4;
      sunLight.color.copy(blended.sun);
      sunLight.intensity = blended.sunIntensity * 1.75;
      if (isNight) {
        sunLight.position.set(playerX - sx * 0.4, Math.max(24, -sy * 0.5), playerZ - sz * 0.4);
      } else {
        sunLight.position.set(playerX + sx * 0.4, Math.max(20, sy * 0.5), playerZ + sz * 0.4);
      }
      sunLight.target.position.set(playerX, 18, playerZ);
      sunLight.target.updateMatrixWorld();

      // 夜间繁星渐显
      const starVisibility = sy < 6 ? Math.min(1, (6 - sy) / 28) : 0;
      starMat.opacity = starVisibility * 0.9;
      stars.visible = starVisibility > 0.02;

      // 云层随时间微调色调并围绕玩家循环漂浮
      cloudMat.color.copy(blended.hemiSky).lerp(new THREE.Color(0xffffff), isNight ? 0.02 : 0.32);
      const wrapSpan = 200;
      for (let i = 0; i < cloudCount; i++) {
        const c = cloudSeeds[i]!;
        let cx = c.ox + cloudDrift;
        const relX =
          ((((cx - playerX + wrapSpan / 2) % wrapSpan) + wrapSpan) % wrapSpan) - wrapSpan / 2;
        const relZ =
          ((((c.oz - playerZ + wrapSpan / 2) % wrapSpan) + wrapSpan) % wrapSpan) - wrapSpan / 2;
        cx = playerX + relX;
        const cz = playerZ + relZ;
        dummy.position.set(cx, c.y, cz);
        dummy.scale.set(c.sx, 1.8, c.sz);
        dummy.updateMatrix();
        cloudMesh.setMatrixAt(i, dummy.matrix);
      }
      cloudMesh.instanceMatrix.needsUpdate = true;
    },

    dispose() {
      dome.geometry.dispose();
      dome.material.dispose();
      sunLight.shadow.dispose();
      sunMesh.geometry.dispose();
      sunMat.dispose();
      moonMesh.geometry.dispose();
      moonMat.dispose();
      starGeom.dispose();
      starMat.dispose();
      cloudGeom.dispose();
      cloudMat.dispose();
    },
  };

  return system;
}
