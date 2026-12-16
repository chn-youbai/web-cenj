import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

const models = {
  "ferrari-458": "./horizon/ferrari.glb",
  "cape-gt": "./horizon/cape_gt.glb",
  "gravel-rs": "./horizon/gravel_rs.glb",
  "car-concept": "./models/cars/car-concept.glb",
  "toy-car": "./models/cars/toy-car.glb",
} as const;

const requested = new URLSearchParams(location.search).get("model");
const modelId =
  requested && Object.prototype.hasOwnProperty.call(models, requested)
    ? (requested as keyof typeof models)
    : "ferrari-458";
const status = document.getElementById("status");
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xe8e4dc);
const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.01, 100);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.6));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
document.body.append(renderer.domElement);

const room = new RoomEnvironment();
const pmrem = new THREE.PMREMGenerator(renderer);
const reflections = pmrem.fromScene(room);
scene.environment = reflections.texture;
room.dispose();
pmrem.dispose();

scene.add(new THREE.HemisphereLight(0xffffff, 0x7a8491, 2.3));
const light = new THREE.DirectionalLight(0xffffff, 2.5);
light.position.set(4, 8, 6);
scene.add(light);
const fill = new THREE.DirectionalLight(0xd4e5ff, 1.4);
fill.position.set(-6, 3, -5);
scene.add(fill);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.minPolarAngle = 0.15;
controls.maxPolarAngle = Math.PI / 2 + 0.05;
controls.enablePan = false;
camera.position.set(5, 3, 7);
controls.update();

const draco = new DRACOLoader();
draco.setDecoderPath("./horizon/draco/");
const loader = new GLTFLoader().setDRACOLoader(draco);
async function loadCar(): Promise<void> {
  try {
    const gltf = await loader.loadAsync(models[modelId]);
    const car = gltf.scene;
    const bounds = new THREE.Box3().setFromObject(car);
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const extent = Math.max(size.x, size.y, size.z);
    if (!Number.isFinite(extent) || extent <= 0) throw new Error("模型尺寸无效");
    car.position.sub(center);
    car.scale.setScalar(4 / extent);
    car.position.multiplyScalar(4 / extent);
    scene.add(car);
    controls.target.set(0, 0, 0);
    controls.minDistance = 2.5;
    controls.maxDistance = 15;
    camera.position.set(5, 3, 6);
    controls.update();
    scheduleRender();
    if (status) status.textContent = "拖动旋转 · 双指或滚轮缩放";
  } catch {
    if (status) status.textContent = "模型加载失败，请重新加载页面";
  } finally {
    draco.dispose();
  }
}
void loadCar();

function resize(): void {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  scheduleRender();
}

let nextFrame: number | null = null;
function scheduleRender(): void {
  if (nextFrame !== null) return;
  nextFrame = requestAnimationFrame(() => {
    nextFrame = null;
    controls.update();
    renderer.render(scene, camera);
  });
}

window.addEventListener("resize", resize);
controls.addEventListener("change", scheduleRender);
scheduleRender();
window.addEventListener("pagehide", (event) => {
  if (event.persisted) return;
  if (nextFrame !== null) cancelAnimationFrame(nextFrame);
  controls.dispose();
  reflections.dispose();
  renderer.dispose();
});
