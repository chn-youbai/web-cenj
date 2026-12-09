/**
 * 方块注册表与属性定义（16 种经典体素方块）
 */

export const BLOCK = {
  AIR: 0,
  GRASS: 1,
  DIRT: 2,
  STONE: 3,
  COBBLESTONE: 4,
  OAK_LOG: 5,
  OAK_PLANKS: 6,
  OAK_LEAVES: 7,
  SAND: 8,
  BRICKS: 9,
  GLASS: 10,
  WATER: 11,
  GLOWSTONE: 12,
  SNOW: 13,
  TERRACOTTA: 14,
  BEDROCK: 15,
} as const;

export type BlockId = (typeof BLOCK)[keyof typeof BLOCK];

export type RenderPass = "none" | "opaque" | "cutout" | "transparent";

export type TileKey =
  | "grass_top"
  | "grass_side"
  | "dirt"
  | "stone"
  | "cobblestone"
  | "oak_log_top"
  | "oak_log_side"
  | "oak_planks"
  | "oak_leaves"
  | "sand"
  | "bricks"
  | "glass"
  | "water"
  | "glowstone"
  | "snow"
  | "terracotta"
  | "bedrock";

export interface BlockDefinition {
  id: BlockId;
  key: string;
  name: string;
  solid: boolean;
  /** 是否阻挡相邻不透明方块的面与 AO 光照 */
  occludes: boolean;
  renderPass: RenderPass;
  breakable: boolean;
  emissive?: boolean;
  tiles: {
    top: TileKey;
    side: TileKey;
    bottom: TileKey;
  };
  /** 破坏粒子基准颜色 */
  particleColor: number;
}

export const BLOCK_DEFS: readonly BlockDefinition[] = [
  {
    id: BLOCK.AIR,
    key: "air",
    name: "空气",
    solid: false,
    occludes: false,
    renderPass: "none",
    breakable: false,
    tiles: { top: "dirt", side: "dirt", bottom: "dirt" },
    particleColor: 0xffffff,
  },
  {
    id: BLOCK.GRASS,
    key: "grass",
    name: "草方块",
    solid: true,
    occludes: true,
    renderPass: "opaque",
    breakable: true,
    tiles: { top: "grass_top", side: "grass_side", bottom: "dirt" },
    particleColor: 0x6ba645,
  },
  {
    id: BLOCK.DIRT,
    key: "dirt",
    name: "泥土",
    solid: true,
    occludes: true,
    renderPass: "opaque",
    breakable: true,
    tiles: { top: "dirt", side: "dirt", bottom: "dirt" },
    particleColor: 0x8b6243,
  },
  {
    id: BLOCK.STONE,
    key: "stone",
    name: "石头",
    solid: true,
    occludes: true,
    renderPass: "opaque",
    breakable: true,
    tiles: { top: "stone", side: "stone", bottom: "stone" },
    particleColor: 0x868a8d,
  },
  {
    id: BLOCK.COBBLESTONE,
    key: "cobblestone",
    name: "圆石",
    solid: true,
    occludes: true,
    renderPass: "opaque",
    breakable: true,
    tiles: { top: "cobblestone", side: "cobblestone", bottom: "cobblestone" },
    particleColor: 0x7d8082,
  },
  {
    id: BLOCK.OAK_LOG,
    key: "oak_log",
    name: "橡木原木",
    solid: true,
    occludes: true,
    renderPass: "opaque",
    breakable: true,
    tiles: { top: "oak_log_top", side: "oak_log_side", bottom: "oak_log_top" },
    particleColor: 0x6f5136,
  },
  {
    id: BLOCK.OAK_PLANKS,
    key: "oak_planks",
    name: "橡木板",
    solid: true,
    occludes: true,
    renderPass: "opaque",
    breakable: true,
    tiles: { top: "oak_planks", side: "oak_planks", bottom: "oak_planks" },
    particleColor: 0xc29861,
  },
  {
    id: BLOCK.OAK_LEAVES,
    key: "oak_leaves",
    name: "橡树叶",
    solid: true,
    occludes: false,
    renderPass: "cutout",
    breakable: true,
    tiles: { top: "oak_leaves", side: "oak_leaves", bottom: "oak_leaves" },
    particleColor: 0x4b8736,
  },
  {
    id: BLOCK.SAND,
    key: "sand",
    name: "沙子",
    solid: true,
    occludes: true,
    renderPass: "opaque",
    breakable: true,
    tiles: { top: "sand", side: "sand", bottom: "sand" },
    particleColor: 0xdfd099,
  },
  {
    id: BLOCK.BRICKS,
    key: "bricks",
    name: "红砖",
    solid: true,
    occludes: true,
    renderPass: "opaque",
    breakable: true,
    tiles: { top: "bricks", side: "bricks", bottom: "bricks" },
    particleColor: 0xa44b3c,
  },
  {
    id: BLOCK.GLASS,
    key: "glass",
    name: "玻璃",
    solid: true,
    occludes: false,
    renderPass: "transparent",
    breakable: true,
    tiles: { top: "glass", side: "glass", bottom: "glass" },
    particleColor: 0xcfe9f5,
  },
  {
    id: BLOCK.WATER,
    key: "water",
    name: "清水",
    solid: false,
    occludes: false,
    renderPass: "transparent",
    breakable: false,
    tiles: { top: "water", side: "water", bottom: "water" },
    particleColor: 0x3b8ec2,
  },
  {
    id: BLOCK.GLOWSTONE,
    key: "glowstone",
    name: "暖光灯",
    solid: true,
    occludes: true,
    renderPass: "opaque",
    breakable: true,
    emissive: true,
    tiles: { top: "glowstone", side: "glowstone", bottom: "glowstone" },
    particleColor: 0xf4cc6e,
  },
  {
    id: BLOCK.SNOW,
    key: "snow",
    name: "白雪块",
    solid: true,
    occludes: true,
    renderPass: "opaque",
    breakable: true,
    tiles: { top: "snow", side: "snow", bottom: "snow" },
    particleColor: 0xeef5f9,
  },
  {
    id: BLOCK.TERRACOTTA,
    key: "terracotta",
    name: "赤陶砖",
    solid: true,
    occludes: true,
    renderPass: "opaque",
    breakable: true,
    tiles: { top: "terracotta", side: "terracotta", bottom: "terracotta" },
    particleColor: 0xc96442,
  },
  {
    id: BLOCK.BEDROCK,
    key: "bedrock",
    name: "基岩",
    solid: true,
    occludes: true,
    renderPass: "opaque",
    breakable: false,
    tiles: { top: "bedrock", side: "bedrock", bottom: "bedrock" },
    particleColor: 0x424245,
  },
] as const;

export const MAX_BLOCK_ID = BLOCK.BEDROCK;

/** 默认底部 9 格快捷栏方块 */
export const DEFAULT_HOTBAR: readonly BlockId[] = [
  BLOCK.GRASS,
  BLOCK.DIRT,
  BLOCK.COBBLESTONE,
  BLOCK.OAK_PLANKS,
  BLOCK.OAK_LOG,
  BLOCK.BRICKS,
  BLOCK.GLASS,
  BLOCK.GLOWSTONE,
  BLOCK.TERRACOTTA,
];

/** 方块库中可供创造模式自由选取的全部 14 种建造方块 */
export const BUILDABLE_BLOCKS: readonly BlockId[] = [
  BLOCK.GRASS,
  BLOCK.DIRT,
  BLOCK.STONE,
  BLOCK.COBBLESTONE,
  BLOCK.OAK_LOG,
  BLOCK.OAK_PLANKS,
  BLOCK.OAK_LEAVES,
  BLOCK.SAND,
  BLOCK.BRICKS,
  BLOCK.GLASS,
  BLOCK.WATER,
  BLOCK.GLOWSTONE,
  BLOCK.SNOW,
  BLOCK.TERRACOTTA,
];

export function getBlockDef(id: number): BlockDefinition {
  return BLOCK_DEFS[id] ?? BLOCK_DEFS[0]!;
}

export function isBlockSolid(id: number): boolean {
  return getBlockDef(id).solid;
}

export function isBlockOccluding(id: number): boolean {
  return getBlockDef(id).occludes;
}
