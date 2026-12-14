import { BLOCK, BUILDABLE_BLOCKS, type BlockId, DEFAULT_HOTBAR, getBlockDef } from "./blocks";
import { type PlayerState, blockOverlapsPlayer } from "./physics";
import { MAX_WORLD_COORD, WORLD_HEIGHT } from "./world";

export interface Edit {
  x: number;
  y: number;
  z: number;
  before: BlockId;
  after: BlockId;
}

export function readHotbar(value: unknown): BlockId[] {
  if (
    !Array.isArray(value) ||
    value.length !== DEFAULT_HOTBAR.length ||
    !value.every((id) => BUILDABLE_BLOCKS.includes(id))
  )
    return [...DEFAULT_HOTBAR];
  return [...value];
}

export function canBuildAt(x: number, y: number, z: number, id: BlockId, player: PlayerState) {
  return (
    y > 0 &&
    y < WORLD_HEIGHT &&
    Math.abs(x) <= MAX_WORLD_COORD &&
    Math.abs(z) <= MAX_WORLD_COORD &&
    (!getBlockDef(id).solid || !blockOverlapsPlayer(x, y, z, player))
  );
}

export function canPlaceAt(
  x: number,
  y: number,
  z: number,
  id: BlockId,
  player: PlayerState,
  existing: BlockId,
) {
  return (
    existing !== id &&
    (existing === BLOCK.AIR || existing === BLOCK.WATER) &&
    canBuildAt(x, y, z, id, player)
  );
}

// 只保留当前世界的个人操作。其他人改动过的位置不再重放。
export class BuildHistory {
  private past: Edit[] = [];
  private future: Edit[] = [];
  clear() {
    this.past = [];
    this.future = [];
  }
  record(edit: Edit) {
    if (edit.before === edit.after) return;
    this.past.push(edit);
    if (this.past.length > 64) this.past.shift();
    this.future = [];
  }
  invalidate(x: number, y: number, z: number) {
    const keep = (e: Edit) => e.x !== x || e.y !== y || e.z !== z;
    this.past = this.past.filter(keep);
    this.future = this.future.filter(keep);
  }
  apply(redo: boolean, write: (op: Edit) => boolean) {
    const from = redo ? this.future : this.past;
    const to = redo ? this.past : this.future;
    const last = from.at(-1);
    if (!last) return "empty";
    if (!write(redo ? last : { ...last, before: last.after, after: last.before })) return "blocked";
    from.pop();
    to.push(last);
    return "ok";
  }
}
