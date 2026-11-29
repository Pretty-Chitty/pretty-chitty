import { Easing, Tween } from "@tweenjs/tween.js";
import { BuiltItem } from "./BuiltItem";
import { MAX_SNAP_DURATION, SNAP_DURATION_MULTIPLIER } from "./constants";

export class AnimationController {
  public dirty = false;
  private tween: Tween<{ x: number }> | undefined;
  private offsetX = 0;
  /** Where the pan is headed: the offset a running snap ends on, else the current one */
  private targetOffsetX = 0;
  private tweenDuration = 250;

  getOffsetX(): number {
    return this.offsetX;
  }

  getTargetOffsetX(): number {
    return this.targetOffsetX;
  }

  isAnimating(): boolean {
    return this.tween !== undefined;
  }

  get exitTweenDuration() {
    return this.tweenDuration;
  }
  get enterTweenDuration() {
    return this.tweenDuration;
  }
  get changeIndexTweenDuration() {
    return this.tweenDuration;
  }

  setTweenDuration(duration: number) {
    this.tweenDuration = duration;
  }

  stop() {
    this.tween?.stop();
    this.tween = undefined;
  }

  pan(
    deltaX: number,
    animate: boolean,
    items: BuiltItem[],
    itemsPerPage: number,
    itemWidth: number,
    itemSpacing: number,
    w: number,
  ) {
    const max = 0;
    const min = -(items.length - Math.min(items.length, itemsPerPage)) * (itemWidth + itemSpacing);

    this.stop();
    this.dirty = true;

    if (!animate) {
      this.applyPanOffset(deltaX, max, min, w, items);
    } else {
      this.animatePanToNearest(deltaX, max, min, itemWidth, itemSpacing, items);
    }
  }

  private applyPanOffset(delta: number, max: number, min: number, w: number, items: BuiltItem[]) {
    this.offsetX += delta;
    this.offsetX = Math.max(min - w / 2, Math.min(max + w / 2, this.offsetX));
    this.targetOffsetX = this.offsetX;
    items.forEach((item) => {
      item.baseOffsetX = this.offsetX;
    });
  }

  _lastSeenIds: Set<string> = new Set();
  private animatePanToNearest(
    delta: number,
    max: number,
    min: number,
    itemWidth: number,
    itemSpacing: number,
    items: BuiltItem[],
  ) {
    if (items.length === 0) {
      return;
    }
    const ids = items.map((item) => item.id);
    if (!ids.some((id) => this._lastSeenIds.has(id))) {
      this.offsetX = 0;
    }
    this._lastSeenIds = new Set(ids);

    let target = this.offsetX + delta;
    const itemIndex = Math.round(target / (itemWidth + itemSpacing));
    target = itemIndex * (itemWidth + itemSpacing);
    target = Math.max(min, Math.min(max, target));
    this.targetOffsetX = target;

    const duration = 0.0001 + Math.min(MAX_SNAP_DURATION, SNAP_DURATION_MULTIPLIER * Math.abs(target - this.offsetX));

    this.tween = new Tween({ x: this.offsetX })
      .onUpdate(({ x }) => {
        this.dirty = true;
        this.offsetX = x;
        items.forEach((item) => {
          item.baseOffsetX = x;
        });
      })
      .easing(Easing.Quadratic.Out)
      .to({ x: target }, duration)
      .onComplete(() => {
        this.tween = undefined;
      })
      .start();
  }

  /**
   * The layout changed under the pan (the item step became `factor` times what it was): move to the same item, not
   * the same pixel offset, within [min, max]. A running snap jumps to its (rescaled) end.
   */
  rescale(factor: number, min: number, max: number, items: BuiltItem[]) {
    this.stop();
    const x = Math.max(min, Math.min(max, this.targetOffsetX * factor));
    this.offsetX = x;
    this.targetOffsetX = x;
    this.dirty = true;
    items.forEach((item) => {
      item.baseOffsetX = x;
    });
  }

  update(): boolean {
    let changed = this.dirty;

    if (this.tween) {
      this.tween.update();
      changed = true;
    }
    this.dirty = false;

    return changed;
  }
}
