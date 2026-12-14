/**
 * 双端输入控制系统：
 * - PC 桌面端：Pointer Lock 鼠标视角 + WASD 移动 + 双击空格/F 飞行 + 左右中键交互 + 滚轮/1-9 切方块
 * - 移动触屏端：左下虚拟摇杆 + 画面拖拽旋转视角 + 右下破坏/放置/跳跃/飞行独立按钮
 */

import type { MoveInput } from "./physics";

export interface ControlCallbacks {
  onLookDelta: (dx: number, dy: number) => void;
  onBreakBlock: () => void;
  onPlaceBlock: () => void;
  onPickBlock: () => void;
  onToggleFly: () => void;
  onSelectSlot: (index: number) => void;
  onStepSlot: (delta: number) => void;
  onToggleInventory: () => void;
  onToggleDebug?: () => void;
  onPointerLockChange: (locked: boolean) => void;
  onTouchModeDetected: (isTouch: boolean) => void;
}

export interface TouchControlElements {
  joystickZone: HTMLElement;
  joystickKnob: HTMLElement;
  btnBreak: HTMLButtonElement;
  btnPlace: HTMLButtonElement;
  btnJump: HTMLButtonElement;
  btnFly: HTMLButtonElement;
  btnDescend: HTMLButtonElement;
}

export class VoxelControls {
  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: ControlCallbacks;
  private readonly keys = new Set<string>();

  private pointerLocked = false;
  private touchMode = false;
  private lastSpaceDownAt = 0;

  // 触屏摇杆与视角拖拽状态
  private joyPointerId: number | null = null;
  private joyOriginX = 0;
  private joyOriginY = 0;
  private joyX = 0;
  private joyY = 0;

  private lookPointerId: number | null = null;
  private lastLookX = 0;
  private lastLookY = 0;

  private touchJumpHeld = false;
  private touchDescendHeld = false;
  private uiBlocked = false;

  private readonly touchEls: TouchControlElements | null;

  constructor(
    canvas: HTMLCanvasElement,
    callbacks: ControlCallbacks,
    touchEls: TouchControlElements | null,
  ) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.touchEls = touchEls;

    this.touchMode = window.matchMedia("(pointer: coarse)").matches;
    this.callbacks.onTouchModeDetected(this.touchMode);

    this.bindDesktopEvents();
    this.bindTouchEvents();
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  isTouchMode(): boolean {
    return this.touchMode;
  }

  setUiBlocked(blocked: boolean): void {
    this.uiBlocked = blocked;
    if (blocked) {
      this.handleWindowBlur();
    }
  }

  requestPointerLock(): void {
    if (this.touchMode) return;
    try {
      this.canvas.requestPointerLock?.()?.catch(() => {});
    } catch {
      // ignore browser security rejections
    }
  }

  exitPointerLock(): void {
    if (document.pointerLockElement === this.canvas) {
      document.exitPointerLock?.();
    }
  }

  getMoveInput(): MoveInput {
    if (this.uiBlocked) {
      return { forward: 0, strafe: 0, jump: false, descend: false, sprint: false };
    }

    let forward = 0;
    let strafe = 0;

    if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) forward += 1;
    if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) forward -= 1;
    if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) strafe += 1;
    if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) strafe -= 1;

    // 合并移动端摇杆输入
    if (Math.abs(this.joyY) > 0.05) forward -= this.joyY;
    if (Math.abs(this.joyX) > 0.05) strafe += this.joyX;

    return {
      forward: Math.max(-1, Math.min(1, forward)),
      strafe: Math.max(-1, Math.min(1, strafe)),
      jump: this.keys.has("Space") || this.touchJumpHeld,
      descend: this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") || this.touchDescendHeld,
      sprint:
        this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") || this.keys.has("ControlLeft"),
    };
  }

  private bindDesktopEvents(): void {
    document.addEventListener("pointerlockchange", this.handlePointerLockChange);
    document.addEventListener("mousemove", this.handleMouseMove);
    window.addEventListener("keydown", this.handleKeyDown);
    window.addEventListener("keyup", this.handleKeyUp);
    window.addEventListener("blur", this.handleWindowBlur);
    this.canvas.addEventListener("mousedown", this.handleMouseDown);
    this.canvas.addEventListener("contextmenu", this.handleContextMenu);
    this.canvas.addEventListener("wheel", this.handleWheel, { passive: false });
  }

  private bindTouchEvents(): void {
    this.canvas.addEventListener("pointerdown", this.handleCanvasPointerDown);
    window.addEventListener("pointermove", this.handleWindowPointerMove);
    window.addEventListener("pointerup", this.handleWindowPointerUp);
    window.addEventListener("pointercancel", this.handleWindowPointerUp);

    if (!this.touchEls) return;
    const { joystickZone, btnBreak, btnPlace, btnJump, btnFly, btnDescend } = this.touchEls;

    joystickZone.addEventListener("pointerdown", this.handleJoyDown);
    btnBreak.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.uiBlocked) return;
      this.callbacks.onBreakBlock();
    });
    btnPlace.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.uiBlocked) return;
      this.callbacks.onPlaceBlock();
    });
    btnFly.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.uiBlocked) return;
      this.callbacks.onToggleFly();
    });

    btnJump.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.uiBlocked) return;
      this.touchJumpHeld = true;
    });
    const stopJump = (): void => {
      this.touchJumpHeld = false;
    };
    btnJump.addEventListener("pointerup", stopJump);
    btnJump.addEventListener("pointercancel", stopJump);
    btnJump.addEventListener("pointerleave", stopJump);

    btnDescend.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.uiBlocked) return;
      this.touchDescendHeld = true;
    });
    const stopDescend = (): void => {
      this.touchDescendHeld = false;
    };
    btnDescend.addEventListener("pointerup", stopDescend);
    btnDescend.addEventListener("pointercancel", stopDescend);
    btnDescend.addEventListener("pointerleave", stopDescend);
  }

  private readonly handlePointerLockChange = (): void => {
    this.pointerLocked = document.pointerLockElement === this.canvas;
    if (!this.pointerLocked) {
      this.keys.clear();
    }
    this.callbacks.onPointerLockChange(this.pointerLocked);
  };

  private readonly handleMouseMove = (e: MouseEvent): void => {
    if (!this.pointerLocked || this.uiBlocked) return;
    // 过滤浏览器偶尔派发的超大异常跳变值
    const dx = Math.max(-180, Math.min(180, e.movementX));
    const dy = Math.max(-180, Math.min(180, e.movementY));
    this.callbacks.onLookDelta(dx, dy);
  };

  private readonly handleMouseDown = (e: MouseEvent): void => {
    if (this.touchMode || this.uiBlocked) return;
    if (!this.pointerLocked) {
      this.requestPointerLock();
      return;
    }
    e.preventDefault();
    if (e.button === 0) {
      this.callbacks.onBreakBlock();
    } else if (e.button === 2) {
      this.callbacks.onPlaceBlock();
    } else if (e.button === 1) {
      this.callbacks.onPickBlock();
    }
  };

  private readonly handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    if (!this.pointerLocked && !this.touchMode) return;
    e.preventDefault();
    if (e.deltaY > 0) this.callbacks.onStepSlot(1);
    else if (e.deltaY < 0) this.callbacks.onStepSlot(-1);
  };

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    if (e.code === "F3" && !this.uiBlocked && !e.repeat) {
      e.preventDefault();
      this.callbacks.onToggleDebug?.();
      return;
    }

    if (e.code === "KeyE" && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      if (!e.repeat) this.callbacks.onToggleInventory();
      return;
    }

    if (this.uiBlocked) return;

    // 仅在锁定或触屏体验下响应游戏按键（但数字键随时可用）
    if (e.code.startsWith("Digit")) {
      const n = Number(e.code.slice(5));
      if (n >= 1 && n <= 9) {
        this.callbacks.onSelectSlot(n - 1);
      }
      return;
    }

    if (!this.pointerLocked && !this.touchMode) return;

    if (
      e.code === "Space" ||
      e.code === "ArrowUp" ||
      e.code === "ArrowDown" ||
      e.code === "ArrowLeft" ||
      e.code === "ArrowRight"
    ) {
      e.preventDefault();
    }

    if (e.code === "Space" && !e.repeat) {
      const now = performance.now();
      if (this.lastSpaceDownAt && now - this.lastSpaceDownAt < 300) {
        this.callbacks.onToggleFly();
        this.lastSpaceDownAt = 0;
      } else {
        this.lastSpaceDownAt = now;
      }
    }

    if (e.code === "KeyF" && !e.repeat) {
      this.callbacks.onToggleFly();
    }
    if (e.code === "KeyQ" && !e.repeat) {
      this.callbacks.onPickBlock();
    }

    this.keys.add(e.code);
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private readonly handleWindowBlur = (): void => {
    this.keys.clear();
    this.touchJumpHeld = false;
    this.touchDescendHeld = false;
    this.lastSpaceDownAt = 0;
    this.lookPointerId = this.joyPointerId = null;
    this.joyX = this.joyY = 0;
    if (this.touchEls) this.touchEls.joystickKnob.style.transform = "none";
  };

  private readonly handleJoyDown = (e: PointerEvent): void => {
    if (this.uiBlocked || this.joyPointerId !== null) return;
    e.preventDefault();
    e.stopPropagation();
    this.enableTouchModeIfNeeded();
    this.joyPointerId = e.pointerId;
    const rect = this.touchEls?.joystickZone.getBoundingClientRect();
    this.joyOriginX = rect ? rect.left + rect.width / 2 : e.clientX;
    this.joyOriginY = rect ? rect.top + rect.height / 2 : e.clientY;
    this.updateJoystick(e.clientX, e.clientY);
  };

  private readonly handleCanvasPointerDown = (e: PointerEvent): void => {
    if (e.pointerType !== "touch") return;
    if (this.uiBlocked) return;
    this.enableTouchModeIfNeeded();
    if (this.lookPointerId === null && e.pointerId !== this.joyPointerId) {
      this.lookPointerId = e.pointerId;
      this.lastLookX = e.clientX;
      this.lastLookY = e.clientY;
    }
  };

  private readonly handleWindowPointerMove = (e: PointerEvent): void => {
    if (e.pointerId === this.joyPointerId) {
      e.preventDefault();
      this.updateJoystick(e.clientX, e.clientY);
      return;
    }
    if (e.pointerId === this.lookPointerId && !this.uiBlocked) {
      const dx = (e.clientX - this.lastLookX) * 1.65;
      const dy = (e.clientY - this.lastLookY) * 1.65;
      this.lastLookX = e.clientX;
      this.lastLookY = e.clientY;
      this.callbacks.onLookDelta(dx, dy);
    }
  };

  private readonly handleWindowPointerUp = (e: PointerEvent): void => {
    if (e.pointerId === this.joyPointerId) {
      this.joyPointerId = null;
      this.joyX = 0;
      this.joyY = 0;
      if (this.touchEls) {
        this.touchEls.joystickKnob.style.transform = "translate3d(0px, 0px, 0px)";
      }
    }
    if (e.pointerId === this.lookPointerId) {
      this.lookPointerId = null;
    }
  };

  private updateJoystick(clientX: number, clientY: number): void {
    const maxR = 42;
    const rawX = clientX - this.joyOriginX;
    const rawY = clientY - this.joyOriginY;
    const dist = Math.hypot(rawX, rawY);
    const clamped = Math.min(dist, maxR);
    const angle = Math.atan2(rawY, rawX);
    const kx = Math.cos(angle) * clamped;
    const ky = Math.sin(angle) * clamped;
    this.joyX = kx / maxR;
    this.joyY = ky / maxR;
    if (this.touchEls) {
      this.touchEls.joystickKnob.style.transform = `translate3d(${kx.toFixed(1)}px, ${ky.toFixed(1)}px, 0px)`;
    }
  }

  private enableTouchModeIfNeeded(): void {
    if (!this.touchMode) {
      this.touchMode = true;
      this.callbacks.onTouchModeDetected(true);
    }
  }

  destroy(): void {
    document.removeEventListener("pointerlockchange", this.handlePointerLockChange);
    document.removeEventListener("mousemove", this.handleMouseMove);
    window.removeEventListener("keydown", this.handleKeyDown);
    window.removeEventListener("keyup", this.handleKeyUp);
    window.removeEventListener("blur", this.handleWindowBlur);
    this.canvas.removeEventListener("mousedown", this.handleMouseDown);
    this.canvas.removeEventListener("contextmenu", this.handleContextMenu);
    this.canvas.removeEventListener("wheel", this.handleWheel);
    this.canvas.removeEventListener("pointerdown", this.handleCanvasPointerDown);
    window.removeEventListener("pointermove", this.handleWindowPointerMove);
    window.removeEventListener("pointerup", this.handleWindowPointerUp);
    window.removeEventListener("pointercancel", this.handleWindowPointerUp);
    this.touchEls?.joystickZone.removeEventListener("pointerdown", this.handleJoyDown);
  }
}
