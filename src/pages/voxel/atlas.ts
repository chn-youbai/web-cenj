/**
 * 程序化 16×16 像素风贴图图集生成器（零外部图片依赖）
 * - 生成单张 256×256（16×16 格）CanvasTexture 供 Three.js 一次性采样
 * - 同时提供等轴测 3D 小方块缩略图（Data URL）供底部快捷栏与方块库渲染
 */

import * as THREE from "three";
import { type BlockId, type TileKey, getBlockDef } from "./blocks";

export const ATLAS_GRID = 16;
export const TILE_SIZE = 16;
export const ATLAS_PX = ATLAS_GRID * TILE_SIZE; // 256

export const TILE_ORDER: readonly TileKey[] = [
  "grass_top",
  "grass_side",
  "dirt",
  "stone",
  "cobblestone",
  "oak_log_top",
  "oak_log_side",
  "oak_planks",
  "oak_leaves",
  "sand",
  "bricks",
  "glass",
  "water",
  "glowstone",
  "snow",
  "terracotta",
  "bedrock",
];

const TILE_INDEX_MAP = new Map<TileKey, number>(TILE_ORDER.map((k, i) => [k, i]));

export interface TileUV {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

/** 获取指定贴图在图集中的 UV 区间（带极小内缩防采样渗色） */
export function getTileUV(key: TileKey): TileUV {
  const index = TILE_INDEX_MAP.get(key) ?? 0;
  const col = index % ATLAS_GRID;
  const row = Math.floor(index / ATLAS_GRID);
  const step = 1 / ATLAS_GRID;
  const eps = 0.0008;
  // Canvas Y 轴向下，WebGL UV V 轴向上（CanvasTexture 默认 flipY = true）
  const u0 = col * step + eps;
  const u1 = (col + 1) * step - eps;
  const v1 = 1 - row * step - eps;
  const v0 = 1 - (row + 1) * step + eps;
  return { u0, v0, u1, v1 };
}

function pxRand(seed: number, x: number, y: number): number {
  let n = Math.imul(x + 17, 374761393) ^ Math.imul(y + 31, 668265263) ^ Math.imul(seed, 1274126177);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function rgba(r: number, g: number, b: number, a = 1): string {
  return `rgba(${clamp255(r)},${clamp255(g)},${clamp255(b)},${a})`;
}

function shade(base: readonly [number, number, number], delta: number, a = 1): string {
  return rgba(base[0] + delta, base[1] + delta, base[2] + delta, a);
}

type TilePainter = (ctx: CanvasRenderingContext2D, ox: number, oy: number) => void;

function fillNoisyTile(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  base: readonly [number, number, number],
  variance: number,
  seed: number,
  alpha = 1,
): void {
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const r = pxRand(seed, x, y);
      const d = (r - 0.5) * 2 * variance;
      ctx.fillStyle = shade(base, d, alpha);
      ctx.fillRect(ox + x, oy + y, 1, 1);
    }
  }
}

const TILE_PAINTERS: Record<TileKey, TilePainter> = {
  grass_top(ctx, ox, oy) {
    const base: readonly [number, number, number] = [108, 168, 72];
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const r = pxRand(11, x, y);
        const shift = r > 0.84 ? 18 : r < 0.16 ? -18 : (r - 0.5) * 22;
        const warm = r > 0.9 ? 8 : 0;
        ctx.fillStyle = rgba(base[0] + shift + warm, base[1] + shift, base[2] + shift * 0.6);
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  },

  grass_side(ctx, ox, oy) {
    TILE_PAINTERS.dirt(ctx, ox, oy);
    const grassBase: readonly [number, number, number] = [104, 164, 68];
    for (let x = 0; x < TILE_SIZE; x++) {
      const drop = 2 + Math.floor(pxRand(23, x, 0) * 4);
      for (let y = 0; y < drop; y++) {
        const r = pxRand(29, x, y);
        const d = (r - 0.5) * 26 + (y === drop - 1 ? -14 : 0);
        ctx.fillStyle = shade(grassBase, d);
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  },

  dirt(ctx, ox, oy) {
    const base: readonly [number, number, number] = [138, 98, 67];
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const r = pxRand(37, x, y);
        if (r > 0.92) {
          ctx.fillStyle = rgba(164, 134, 102);
        } else if (r < 0.1) {
          ctx.fillStyle = rgba(102, 70, 46);
        } else {
          ctx.fillStyle = shade(base, (r - 0.5) * 24);
        }
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  },

  stone(ctx, ox, oy) {
    const base: readonly [number, number, number] = [132, 136, 140];
    for (let y = 0; y < TILE_SIZE; y++) {
      const band = ((y % 4 === 0 ? 5 : 0) - (y % 5 === 0 ? 6 : 0)) as number;
      for (let x = 0; x < TILE_SIZE; x++) {
        const r = pxRand(43, x, y);
        const d = band + (r - 0.5) * 22;
        ctx.fillStyle = shade(base, d);
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  },

  cobblestone(ctx, ox, oy) {
    // 经典圆石拼接纹理
    const mortar = rgba(76, 79, 82);
    ctx.fillStyle = mortar;
    ctx.fillRect(ox, oy, TILE_SIZE, TILE_SIZE);
    const stones: ReadonlyArray<readonly [number, number, number, number, number]> = [
      [1, 1, 6, 4, 142],
      [8, 1, 7, 5, 126],
      [1, 6, 4, 5, 122],
      [6, 7, 5, 4, 148],
      [12, 7, 3, 5, 134],
      [1, 12, 7, 3, 136],
      [9, 12, 6, 3, 120],
    ];
    for (const [sx, sy, sw, sh, tone] of stones) {
      for (let y = sy; y < sy + sh; y++) {
        for (let x = sx; x < sx + sw; x++) {
          const edge = x === sx || y === sy ? 12 : x === sx + sw - 1 || y === sy + sh - 1 ? -14 : 0;
          const jitter = (pxRand(59, x, y) - 0.5) * 16;
          ctx.fillStyle = shade([tone, tone + 2, tone + 4], edge + jitter);
          ctx.fillRect(ox + x, oy + y, 1, 1);
        }
      }
    }
  },

  oak_log_side(ctx, ox, oy) {
    const bark: readonly [number, number, number] = [108, 79, 52];
    for (let x = 0; x < TILE_SIZE; x++) {
      const groove = x % 4 === 0 ? -18 : x % 4 === 2 ? 10 : 0;
      for (let y = 0; y < TILE_SIZE; y++) {
        const r = pxRand(71, x, y);
        const streak = (r - 0.5) * 18 + groove;
        ctx.fillStyle = shade(bark, streak);
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  },

  oak_log_top(ctx, ox, oy) {
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const dx = Math.abs(x - 7.5);
        const dy = Math.abs(y - 7.5);
        const dist = Math.max(dx, dy);
        const r = (pxRand(79, x, y) - 0.5) * 14;
        if (dist >= 6.5) {
          ctx.fillStyle = shade([96, 69, 45], r);
        } else if (Math.floor(dist) % 2 === 0) {
          ctx.fillStyle = shade([182, 146, 98], r);
        } else {
          ctx.fillStyle = shade([156, 120, 78], r);
        }
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  },

  oak_planks(ctx, ox, oy) {
    const wood: readonly [number, number, number] = [188, 149, 96];
    for (let y = 0; y < TILE_SIZE; y++) {
      const rowSeam = y % 4 === 0;
      const plankIdx = Math.floor(y / 4);
      const colSeamX = plankIdx % 2 === 0 ? 7 : 14;
      for (let x = 0; x < TILE_SIZE; x++) {
        if (rowSeam || x === colSeamX) {
          ctx.fillStyle = rgba(122, 92, 56);
        } else {
          const grain = Math.sin((x + plankIdx * 5) * 0.7) * 5;
          const r = (pxRand(83, x, y) - 0.5) * 16;
          ctx.fillStyle = shade(wood, grain + r + (y % 4 === 1 ? 8 : 0));
        }
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  },

  oak_leaves(ctx, ox, oy) {
    ctx.clearRect(ox, oy, TILE_SIZE, TILE_SIZE);
    const leaf: readonly [number, number, number] = [68, 134, 52];
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const r = pxRand(97, x, y);
        // 约 18% 像素留作透光叶缝，呈现经典 MC 树叶层次感
        if (r < 0.18 && (x + y) % 2 === 0) {
          continue;
        }
        const d = r > 0.78 ? 22 : r < 0.35 ? -22 : (r - 0.5) * 20;
        ctx.fillStyle = rgba(leaf[0] + d * 0.7, leaf[1] + d, leaf[2] + d * 0.55);
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  },

  sand(ctx, ox, oy) {
    fillNoisyTile(ctx, ox, oy, [223, 207, 152], 14, 107);
    for (let y = 0; y < TILE_SIZE; y += 3) {
      for (let x = 0; x < TILE_SIZE; x++) {
        if (pxRand(109, x, y) > 0.72) {
          ctx.fillStyle = rgba(204, 184, 128);
          ctx.fillRect(ox + x, oy + y, 1, 1);
        }
      }
    }
  },

  bricks(ctx, ox, oy) {
    const mortar = rgba(214, 208, 198);
    ctx.fillStyle = mortar;
    ctx.fillRect(ox, oy, TILE_SIZE, TILE_SIZE);
    const brickBase: readonly [number, number, number] = [166, 78, 62];
    for (let row = 0; row < 4; row++) {
      const y0 = row * 4;
      const offset = row % 2 === 0 ? 0 : 4;
      for (let y = y0; y < y0 + 3; y++) {
        for (let x = 0; x < TILE_SIZE; x++) {
          const shifted = (x + offset) % 8;
          if (shifted === 7) continue;
          const r = (pxRand(127, x, y) - 0.5) * 20;
          const shadeTop = y === y0 ? 10 : y === y0 + 2 ? -8 : 0;
          ctx.fillStyle = shade(brickBase, r + shadeTop);
          ctx.fillRect(ox + x, oy + y, 1, 1);
        }
      }
    }
  },

  glass(ctx, ox, oy) {
    ctx.clearRect(ox, oy, TILE_SIZE, TILE_SIZE);
    // 极淡半透明玻璃底
    ctx.fillStyle = "rgba(198, 232, 245, 0.22)";
    ctx.fillRect(ox + 1, oy + 1, TILE_SIZE - 2, TILE_SIZE - 2);
    // 像素窗框
    ctx.fillStyle = "rgba(218, 242, 250, 0.86)";
    ctx.fillRect(ox, oy, TILE_SIZE, 1);
    ctx.fillRect(ox, oy + TILE_SIZE - 1, TILE_SIZE, 1);
    ctx.fillRect(ox, oy, 1, TILE_SIZE);
    ctx.fillRect(ox + TILE_SIZE - 1, oy, 1, TILE_SIZE);
    // 斜向高光
    ctx.fillStyle = "rgba(255, 255, 255, 0.78)";
    ctx.fillRect(ox + 3, oy + 4, 1, 1);
    ctx.fillRect(ox + 4, oy + 3, 1, 1);
    ctx.fillRect(ox + 5, oy + 2, 1, 1);
    ctx.fillRect(ox + 10, oy + 12, 1, 1);
    ctx.fillRect(ox + 11, oy + 11, 1, 1);
  },

  water(ctx, ox, oy) {
    ctx.clearRect(ox, oy, TILE_SIZE, TILE_SIZE);
    const base: readonly [number, number, number] = [56, 146, 204];
    for (let y = 0; y < TILE_SIZE; y++) {
      const wave = Math.sin(y * 0.8) * 10;
      for (let x = 0; x < TILE_SIZE; x++) {
        const ripple = Math.sin((x + y * 2) * 0.55) * 9;
        const r = (pxRand(137, x, y) - 0.5) * 10;
        ctx.fillStyle = rgba(
          base[0] + wave * 0.4 + r,
          base[1] + wave + ripple + r,
          base[2] + ripple + r,
          0.72,
        );
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  },

  glowstone(ctx, ox, oy) {
    const amber: readonly [number, number, number] = [242, 198, 96];
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const border = x === 0 || y === 0 || x === 15 || y === 15;
        if (border) {
          ctx.fillStyle = rgba(168, 118, 52);
          ctx.fillRect(ox + x, oy + y, 1, 1);
          continue;
        }
        const r = pxRand(149, x, y);
        if (r > 0.72) {
          ctx.fillStyle = rgba(255, 245, 196);
        } else if (r < 0.2) {
          ctx.fillStyle = rgba(196, 134, 58);
        } else {
          ctx.fillStyle = shade(amber, (r - 0.5) * 26);
        }
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  },

  snow(ctx, ox, oy) {
    fillNoisyTile(ctx, ox, oy, [238, 244, 249], 8, 163);
  },

  terracotta(ctx, ox, oy) {
    // 致敬 web-cenj 暖赤陶主题色 #c96442
    const base: readonly [number, number, number] = [201, 100, 66];
    for (let y = 0; y < TILE_SIZE; y++) {
      const subtleBand = y % 4 === 0 ? -7 : y % 4 === 1 ? 5 : 0;
      for (let x = 0; x < TILE_SIZE; x++) {
        const r = (pxRand(173, x, y) - 0.5) * 14;
        ctx.fillStyle = shade(base, subtleBand + r);
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  },

  bedrock(ctx, ox, oy) {
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const r = pxRand(191, x, y);
        const tone = r > 0.72 ? 88 : r < 0.3 ? 34 : 58;
        ctx.fillStyle = rgba(tone, tone, tone + 2);
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  },
};

export interface VoxelAtlasBundle {
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  getIconDataUrl: (blockId: BlockId) => string;
}

export function createVoxelAtlas(): VoxelAtlasBundle {
  const canvas = document.createElement("canvas");
  canvas.width = ATLAS_PX;
  canvas.height = ATLAS_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("无法创建 2D Canvas 贴图上下文");
  }
  ctx.imageSmoothingEnabled = false;

  for (let i = 0; i < TILE_ORDER.length; i++) {
    const key = TILE_ORDER[i]!;
    const col = i % ATLAS_GRID;
    const row = Math.floor(i / ATLAS_GRID);
    TILE_PAINTERS[key](ctx, col * TILE_SIZE, row * TILE_SIZE);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;

  const iconCache = new Map<BlockId, string>();

  function drawTileRect(
    targetCtx: CanvasRenderingContext2D,
    tileKey: TileKey,
    brightness: number,
  ): void {
    const idx = TILE_INDEX_MAP.get(tileKey) ?? 0;
    const sx = (idx % ATLAS_GRID) * TILE_SIZE;
    const sy = Math.floor(idx / ATLAS_GRID) * TILE_SIZE;
    targetCtx.drawImage(canvas, sx, sy, TILE_SIZE, TILE_SIZE, 0, 0, 16, 16);
    if (brightness < 1) {
      targetCtx.fillStyle = `rgba(0, 0, 0, ${(1 - brightness).toFixed(2)})`;
      targetCtx.fillRect(0, 0, 16, 16);
    }
  }

  /** 将图集中的顶/侧面投影为等轴测 3D 小方块缩略图 */
  function getIconDataUrl(blockId: BlockId): string {
    const cached = iconCache.get(blockId);
    if (cached) return cached;

    const def = getBlockDef(blockId);
    const iconCanvas = document.createElement("canvas");
    iconCanvas.width = 48;
    iconCanvas.height = 48;
    const ictx = iconCanvas.getContext("2d");
    if (!ictx) return "";
    ictx.imageSmoothingEnabled = false;

    const cx = 24;
    const cy = 24;
    const s = 15; // 半径
    const h = 8.5;

    // 顶面菱形
    ictx.save();
    ictx.setTransform(s / 16, h / 16, -s / 16, h / 16, cx, cy - 2 * h);
    drawTileRect(ictx, def.tiles.top, 1.0);
    ictx.restore();

    // 左侧面
    ictx.save();
    ictx.setTransform(s / 16, h / 16, 0, (2 * h) / 16, cx - s, cy - h);
    drawTileRect(ictx, def.tiles.side, 0.84);
    ictx.restore();

    // 右侧面
    ictx.save();
    ictx.setTransform(s / 16, -h / 16, 0, (2 * h) / 16, cx, cy);
    drawTileRect(ictx, def.tiles.side, 0.68);
    ictx.restore();

    const url = iconCanvas.toDataURL("image/png");
    iconCache.set(blockId, url);
    return url;
  }

  return { canvas, texture, getIconDataUrl };
}
