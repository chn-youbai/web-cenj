/**
 * 第一人称玩家 AABB 物理碰撞、行走/疾跑、游泳与创造模式自由飞行
 */

import { BLOCK, isBlockSolid } from "./blocks";
import type { BlockGetter } from "./raycast";
import { MAX_WORLD_COORD, WORLD_HEIGHT } from "./world";

export const PLAYER_HALF_WIDTH = 0.28;
export const PLAYER_HEIGHT = 1.78;
export const PLAYER_EYE_HEIGHT = 1.6;

const GRAVITY = -25;
const JUMP_VELOCITY = 8.8;
const WALK_SPEED = 5.4;
const SPRINT_SPEED = 8.2;
const FLY_SPEED = 10.5;
const FLY_SPRINT_SPEED = 15.0;
const FLY_VERTICAL_SPEED = 7.6;

export interface PlayerState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  onGround: boolean;
  inWater: boolean;
  flying: boolean;
}

export interface MoveInput {
  /** 前进/后退 [-1, 1]（+1 为前） */
  forward: number;
  /** 左右平移 [-1, 1]（+1 为右） */
  strafe: number;
  jump: boolean;
  descend: boolean;
  sprint: boolean;
}

export function createPlayerState(x: number, y: number, z: number): PlayerState {
  return {
    x,
    y,
    z,
    vx: 0,
    vy: 0,
    vz: 0,
    yaw: 0,
    pitch: -0.18,
    onGround: false,
    inWater: false,
    flying: false,
  };
}

function collidesAt(x: number, y: number, z: number, getBlock: BlockGetter): boolean {
  const minX = Math.floor(x - PLAYER_HALF_WIDTH);
  const maxX = Math.floor(x + PLAYER_HALF_WIDTH);
  const minY = Math.floor(y);
  const maxY = Math.floor(y + PLAYER_HEIGHT - 0.001);
  const minZ = Math.floor(z - PLAYER_HALF_WIDTH);
  const maxZ = Math.floor(z + PLAYER_HALF_WIDTH);

  for (let by = minY; by <= maxY; by++) {
    for (let bz = minZ; bz <= maxZ; bz++) {
      for (let bx = minX; bx <= maxX; bx++) {
        if (isBlockSolid(getBlock(bx, by, bz))) {
          return true;
        }
      }
    }
  }
  return false;
}

/** 判断指定整数坐标方块是否与玩家当前碰撞盒重叠（防止把方块放进自己身体里） */
export function blockOverlapsPlayer(
  bx: number,
  by: number,
  bz: number,
  player: PlayerState,
): boolean {
  const pMinX = player.x - PLAYER_HALF_WIDTH;
  const pMaxX = player.x + PLAYER_HALF_WIDTH;
  const pMinY = player.y;
  const pMaxY = player.y + PLAYER_HEIGHT;
  const pMinZ = player.z - PLAYER_HALF_WIDTH;
  const pMaxZ = player.z + PLAYER_HALF_WIDTH;

  return (
    bx + 1 > pMinX && bx < pMaxX && by + 1 > pMinY && by < pMaxY && bz + 1 > pMinZ && bz < pMaxZ
  );
}

/** 单步物理更新（内部限幅 dt 防止切后台穿模） */
export function stepPlayerPhysics(
  player: PlayerState,
  input: MoveInput,
  dtRaw: number,
  getBlock: BlockGetter,
): void {
  const dt = Math.min(Math.max(dtRaw, 0), 0.05);
  if (dt <= 0) return;

  // 检查玩家是否处于水中
  const feetBlock = getBlock(
    Math.floor(player.x),
    Math.floor(player.y + 0.35),
    Math.floor(player.z),
  );
  const headBlock = getBlock(
    Math.floor(player.x),
    Math.floor(player.y + 1.3),
    Math.floor(player.z),
  );
  player.inWater = feetBlock === BLOCK.WATER || headBlock === BLOCK.WATER;

  // 水平朝向向量（Three.js Camera YXZ 欧拉角约定：yaw=0 时朝向 -Z）
  const sinY = Math.sin(player.yaw);
  const cosY = Math.cos(player.yaw);
  const fwdX = -sinY;
  const fwdZ = -cosY;
  const rightX = cosY;
  const rightZ = -sinY;

  let wishX = fwdX * input.forward + rightX * input.strafe;
  let wishZ = fwdZ * input.forward + rightZ * input.strafe;
  const wishLen = Math.hypot(wishX, wishZ);
  if (wishLen > 1) {
    wishX /= wishLen;
    wishZ /= wishLen;
  }

  let speed = player.flying
    ? input.sprint
      ? FLY_SPRINT_SPEED
      : FLY_SPEED
    : input.sprint
      ? SPRINT_SPEED
      : WALK_SPEED;
  if (player.inWater && !player.flying) {
    speed *= 0.62;
  }

  const targetVx = wishX * speed;
  const targetVz = wishZ * speed;
  const accel = player.flying ? 12 : player.onGround ? 18 : 7;
  const blend = Math.min(1, accel * dt);
  player.vx += (targetVx - player.vx) * blend;
  player.vz += (targetVz - player.vz) * blend;

  if (player.flying) {
    let targetVy = 0;
    if (input.jump) targetVy += FLY_VERTICAL_SPEED;
    if (input.descend) targetVy -= FLY_VERTICAL_SPEED;
    player.vy += (targetVy - player.vy) * Math.min(1, 14 * dt);
    player.onGround = false;
  } else if (player.inWater) {
    if (input.jump) {
      player.vy = Math.min(4.6, player.vy + 18 * dt);
    } else {
      player.vy = Math.max(-3.0, player.vy - 6.5 * dt);
    }
  } else {
    if (input.jump && player.onGround) {
      player.vy = JUMP_VELOCITY;
      player.onGround = false;
    }
    player.vy = Math.max(-32, player.vy + GRAVITY * dt);
  }

  // 分轴结算碰撞（X -> Z -> Y）保证贴墙平滑滑行
  const nextX = player.x + player.vx * dt;
  if (Math.abs(nextX) < MAX_WORLD_COORD - 2 && !collidesAt(nextX, player.y, player.z, getBlock)) {
    player.x = nextX;
  } else {
    player.vx = 0;
  }

  const nextZ = player.z + player.vz * dt;
  if (Math.abs(nextZ) < MAX_WORLD_COORD - 2 && !collidesAt(player.x, player.y, nextZ, getBlock)) {
    player.z = nextZ;
  } else {
    player.vz = 0;
  }

  const nextY = player.y + player.vy * dt;
  if (nextY > WORLD_HEIGHT + 24) {
    player.y = WORLD_HEIGHT + 24;
    player.vy = 0;
  } else if (!collidesAt(player.x, nextY, player.z, getBlock)) {
    player.y = nextY;
    player.onGround = false;
  } else {
    if (player.vy < 0) {
      // 落到方块上表面并贴齐整数格顶面
      player.y = Math.floor(nextY) + 1 + 0.0001;
      player.onGround = true;
      if (player.flying && input.descend) {
        player.flying = false;
      }
    } else if (player.vy > 0) {
      // 顶到天花板
      player.y = Math.floor(nextY + PLAYER_HEIGHT) - PLAYER_HEIGHT - 0.001;
    }
    player.vy = 0;
  }
}
