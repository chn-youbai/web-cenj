/**
 * 方块破坏时的轻量体素碎屑粒子效果
 */

import * as THREE from "three";

interface ParticleItem {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
}

export class BreakParticleSystem {
  private readonly scene: THREE.Scene;
  private readonly geom: THREE.BoxGeometry;
  private readonly items: ParticleItem[] = [];

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.geom = new THREE.BoxGeometry(0.14, 0.14, 0.14);
  }

  spawn(wx: number, wy: number, wz: number, colorHex: number): void {
    const count = 10;
    const mat = new THREE.MeshLambertMaterial({ color: colorHex });
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(this.geom, mat);
      mesh.position.set(
        wx + 0.2 + Math.random() * 0.6,
        wy + 0.2 + Math.random() * 0.6,
        wz + 0.2 + Math.random() * 0.6,
      );
      this.scene.add(mesh);
      this.items.push({
        mesh,
        vx: (Math.random() - 0.5) * 3.8,
        vy: 1.6 + Math.random() * 2.8,
        vz: (Math.random() - 0.5) * 3.8,
        age: 0,
        maxAge: 0.35 + Math.random() * 0.28,
      });
    }
  }

  update(dt: number): void {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const p = this.items[i]!;
      p.age += dt;
      if (p.age >= p.maxAge) {
        this.scene.remove(p.mesh);
        this.items.splice(i, 1);
        continue;
      }
      p.vy -= 18 * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      const scale = Math.max(0.01, 1 - p.age / p.maxAge);
      p.mesh.scale.setScalar(scale);
    }
  }

  dispose(): void {
    for (const p of this.items) {
      this.scene.remove(p.mesh);
    }
    this.items.length = 0;
    this.geom.dispose();
  }
}
