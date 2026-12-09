/**
 * 确定性 2D 梯度噪声与空间哈希（零外部依赖，跨端同种子完全一致）
 */

export function hash2D(seed: number, x: number, z: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function hashInt(seed: number, a: number, b: number): number {
  let h = Math.imul(a, 1597334677) ^ Math.imul(b, 3812015801) ^ Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 15), 3266489917);
  return (h ^ (h >>> 16)) >>> 0;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

const GRAD_2D: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [Math.SQRT1_2, -Math.SQRT1_2],
  [-Math.SQRT1_2, -Math.SQRT1_2],
];

function gradDot(seed: number, ix: number, iz: number, dx: number, dz: number): number {
  const g = GRAD_2D[hashInt(seed, ix, iz) & 7]!;
  return g[0] * dx + g[1] * dz;
}

/** 返回约 [-1, 1] 范围内的平滑 2D Perlin 梯度噪声 */
export function noise2D(seed: number, x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;

  const u = fade(fx);
  const v = fade(fz);

  const n00 = gradDot(seed, ix, iz, fx, fz);
  const n10 = gradDot(seed, ix + 1, iz, fx - 1, fz);
  const n01 = gradDot(seed, ix, iz + 1, fx, fz - 1);
  const n11 = gradDot(seed, ix + 1, iz + 1, fx - 1, fz - 1);

  return lerp(lerp(n00, n10, u), lerp(n01, n11, u), v);
}

/** 分形布朗运动（FBM）2D 噪声，结果归一化到 [-1, 1] */
export function fbm2D(
  seed: number,
  x: number,
  z: number,
  octaves = 4,
  lacunarity = 2.0,
  gain = 0.5,
): number {
  let amplitude = 1;
  let frequency = 1;
  let total = 0;
  let norm = 0;

  for (let i = 0; i < octaves; i++) {
    total += noise2D(seed + i * 1013, x * frequency, z * frequency) * amplitude;
    norm += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }

  return norm > 0 ? total / norm : 0;
}
