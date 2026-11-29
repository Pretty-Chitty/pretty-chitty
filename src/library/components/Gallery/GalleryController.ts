import { Object3D, Vector3 } from "three";
import { GameTheme } from "../../game/GameTheme";
import { SceneWrapper } from "../../rendering/outline";
import { TextureReferenceCounterRootGroup } from "../../rendering/TextureReferenceCounter";
import { GalleryItem, GalleryScrollAnchor, GallerySizeConfig, SummaryMode } from "./types";
import { CameraManager } from "./CameraManager";
import { LayoutManager } from "./LayoutManager";
import { AnimationController } from "./AnimationController";
import { BuiltItem } from "./BuiltItem";

export class GalleryController implements TextureReferenceCounterRootGroup {
  private cameraManager: CameraManager;

  private items: BuiltItem[] = [];
  private leavingItems: BuiltItem[] = [];

  private layoutManager: LayoutManager;
  private animationController: AnimationController;

  private zFactor = 3;

  /** Where items added from now on come in from (a gallery moved down from full screen drops into the strip) */
  enterFrom: "below" | "above" = "below";

  constructor(
    public sceneWrapper: SceneWrapper,
    private theme: GameTheme,
    offsetAngle: number,
    fov: number,
  ) {
    this.cameraManager = new CameraManager(sceneWrapper.scene, offsetAngle, fov);
    this.layoutManager = new LayoutManager(theme);
    this.animationController = new AnimationController();
  }

  dirty = false;
  markHasChange(): void {
    this.dirty = true;
  }

  get camera() {
    return this.cameraManager.camera;
  }

  get showSummary(): SummaryMode {
    return this.layoutManager.getSummaryMode();
  }

  set showSummary(value: SummaryMode) {
    this.layoutManager.setSummaryMode(value);
  }

  setTweenDuration(duration: number) {
    this.animationController.setTweenDuration(duration);
  }

  getRootGroup(): Object3D {
    return this.sceneWrapper.scene;
  }

  setSize(config: GallerySizeConfig) {
    this.zFactor = config.zFactor;
    this.items.forEach((item) => item.setZFactor(this.zFactor));

    this.layoutManager.setDimensions(config.w, config.h);
    this.layoutManager.setBaseItemDimensions(config.itemWidth, config.itemHeight, config.itemSpacing);

    this.cameraManager.setAspect(config.w, config.h);
    this.cameraManager.updateCameraZDistance(config.w);
    this.cameraManager.setupFogAndClipping(config.w);
    this.cameraManager.updateCameraPosition(0);

    this.pan(0, true);
    this.applyPendingAnchor();
  }

  private pendingAnchor?: GalleryScrollAnchor;

  /**
   * Scrolls (without animating) to `anchor` as soon as the layout and items allow: a gallery moving between
   * inline and full screen opens where the player left it.
   */
  startAt(anchor: GalleryScrollAnchor | undefined) {
    this.pendingAnchor = anchor;
    this.applyPendingAnchor();
  }

  private applyPendingAnchor() {
    const anchor = this.pendingAnchor;
    if (!anchor) return;
    const { w } = this.layoutManager.getDimensions();
    const { itemsPerPage, itemSpacing } = this.layoutManager.getStageDimensions();
    const { w: itemWidth } = this.layoutManager.getItemDimensions();
    if (!w || !itemsPerPage || !itemWidth) return;
    const built = this.items.find((b) => b.id === anchor.id);
    if (!built) return;
    this.pendingAnchor = undefined;
    const step = itemWidth + itemSpacing;
    const index = Math.round(built.getIndex());
    const first = anchor.align === "center" ? index - Math.floor((Math.min(itemsPerPage, this.items.length) - 1) / 2) : index;
    const min = -(this.items.length - Math.min(this.items.length, itemsPerPage)) * step;
    const target = Math.max(min, Math.min(0, -first * step));
    this.pan(target - this.animationController.getOffsetX(), false);
    this.pan(0, true);
  }

  /** The first item on screen once the pan settles: where the player is, to carry to another gallery */
  firstVisibleItemId(): string | undefined {
    if (this.items.length === 0) return undefined;
    const { itemSpacing } = this.layoutManager.getStageDimensions();
    const { w: itemWidth } = this.layoutManager.getItemDimensions();
    const step = itemWidth + itemSpacing;
    if (!step) return undefined;
    const first = Math.round(-this.animationController.getTargetOffsetX() / step);
    return this.items[Math.max(0, Math.min(this.items.length - 1, first))]?.id;
  }

  isAnimating() {
    return this.animationController.isAnimating();
  }

  getItemAtPosition(x: number, y: number): GalleryItem | null {
    const { w } = this.layoutManager.getDimensions();
    const { w: itemWidth } = this.layoutManager.getItemDimensions();
    const { frontStageWidth, itemSpacing } = this.layoutManager.getStageDimensions();
    const paddingX = (w - frontStageWidth) / 2;
    const index = (-this.animationController.getOffsetX() + x - paddingX) / (itemWidth + itemSpacing);

    const item = this.items.find((item) => index > item.getIndex() && Math.abs(index - item.getIndex()) < 1);
    if (!item) {
      return null;
    }

    if (index - item.getIndex() > 1 - itemSpacing / (itemWidth + itemSpacing)) {
      return null;
    }

    if (!item.raycastHitsItem(this.cameraManager.camera, x, y)) {
      return null;
    }

    return item.getGalleryItem();
  }

  /** The built item showing `matches` (by its gallery item) */
  private findItem(matches: (item: GalleryItem) => boolean): BuiltItem | undefined {
    return this.items.find((b) => matches(b.getGalleryItem()));
  }

  /** Ids of the gallery items currently shown (chit ids for items built from chits) */
  itemIds(): string[] {
    return this.items.map((b) => b.id);
  }

  /** The gallery items currently shown */
  galleryItems(): GalleryItem[] {
    return this.items.map((b) => b.getGalleryItem());
  }

  /**
   * Where an item is drawn, in the canvas's CSS pixels: a rect when it is on screen, "offscreen"
   * when it is scrolled out of view, undefined when no item matches.
   */
  locateItem(
    matches: (item: GalleryItem) => boolean,
  ): { left: number; top: number; right: number; bottom: number } | "offscreen" | undefined {
    const built = this.findItem(matches);
    if (!built || !built.settled) return undefined;
    const box = built.worldBox();
    if (box.isEmpty()) return undefined;
    const { w, h } = this.layoutManager.getDimensions();
    const camera = this.cameraManager.camera;
    camera.updateMatrixWorld();
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) {
          const p = new Vector3(x, y, z).project(camera);
          const px = ((p.x + 1) / 2) * w;
          const py = ((1 - p.y) / 2) * h;
          left = Math.min(left, px);
          right = Math.max(right, px);
          top = Math.min(top, py);
          bottom = Math.max(bottom, py);
        }
      }
    }
    // Mostly out of the visible strip: it needs scrolling into view first
    const visible = Math.max(0, Math.min(right, w) - Math.max(left, 0));
    if (visible < (right - left) * 0.6) return "offscreen";
    return {
      left: Math.max(0, left),
      top: Math.max(0, top),
      right: Math.min(w, right),
      bottom: Math.min(h, bottom),
    };
  }

  /** Pans (animated) so the matching item is on screen, roughly centred */
  scrollToItem(matches: (item: GalleryItem) => boolean) {
    const built = this.findItem(matches);
    if (!built) return;
    const { itemsPerPage, itemSpacing } = this.layoutManager.getStageDimensions();
    const { w: itemWidth } = this.layoutManager.getItemDimensions();
    const step = itemWidth + itemSpacing;
    const firstVisible = -this.animationController.getOffsetX() / step;
    const index = Math.round(built.getIndex());
    if (index >= firstVisible && index <= firstVisible + itemsPerPage - 1) return;
    const target = -(index - Math.floor((itemsPerPage - 1) / 2)) * step;
    this.pan(target - this.animationController.getOffsetX(), true);
  }

  render(): boolean {
    // Item rebuilds (and other paths) only mark the scene wrapper dirty; honor
    // that here the same way RootChitRenderInstance does so the canvas repaints.
    let changed = this.dirty || this.sceneWrapper.isDirty();

    // The summaries' height is part of the layout. Items built since the last layout pass (a gallery swapped in place)
    // bring summaries the layout has not measured yet, so re-measure every frame: setSummaryMaxHeight only marks the
    // layout dirty when the height actually changed.
    const syncSummaryHeight = () => {
      if (this.items.length > 0) {
        this.layoutManager.setSummaryMaxHeight(Math.max(...this.items.map((item) => item.getSummaryHeight())));
      }
    };
    syncSummaryHeight();
    while (this.layoutManager.dirty) {
      changed = true;
      this.items.forEach((item) => item.layoutDirty());
      this.layoutManager.dirty = false;
      syncSummaryHeight();
    }

    changed = this.animationController.update() || changed;

    this.items.forEach((item) => {
      changed = item.update() || changed;
    });

    this.leavingItems.forEach((item) => {
      changed = true;
      item.update();
    });

    this.dirty = false;
    return changed;
  }

  pan(deltaX: number, animate = false) {
    const { w } = this.layoutManager.getDimensions();
    const { itemsPerPage, itemSpacing } = this.layoutManager.getStageDimensions();
    const { w: itemWidth } = this.layoutManager.getItemDimensions();
    this.animationController.pan(deltaX, animate, this.items, itemsPerPage, itemWidth, itemSpacing, w);
  }

  /** Full gallery: whether some summary is longer than the space under its item */
  canScrollSummaries() {
    return this.layoutManager.canScrollSummaries();
  }
  /** Full gallery: scroll the summary in the column at `x` (only that one) by `delta` (positive reads further down) */
  scrollSummaries(delta: number, x: number) {
    if (this.builtItemInColumn(x)?.scrollSummary(delta)) this.dirty = true;
  }
  /** The item whose column (item and summary) contains `x`, whatever the height */
  private builtItemInColumn(x: number): BuiltItem | undefined {
    const { w } = this.layoutManager.getDimensions();
    const { w: itemWidth } = this.layoutManager.getItemDimensions();
    const { frontStageWidth, itemSpacing } = this.layoutManager.getStageDimensions();
    const index = (-this.animationController.getOffsetX() + x - (w - frontStageWidth) / 2) / (itemWidth + itemSpacing);
    return this.items.find((item) => index >= item.getIndex() - itemSpacing / 2 / (itemWidth + itemSpacing) && index < item.getIndex() + 1);
  }
  /** The y (from the top of the gallery) where the summaries start: below it a wheel scrolls them */
  summariesTop() {
    const { h } = this.layoutManager.getDimensions();
    const { h: itemH } = this.layoutManager.getItemDimensions();
    const viewport = this.layoutManager.getSummaryViewportHeight();
    const groupY = viewport / 2 + (viewport > 0 ? this.theme.spacing / 2 : 0);
    return h / 2 - (groupY - itemH / 2);
  }

  setItems(items: GalleryItem[]) {
    const prevItemCount = this.items.length;
    if (items.length > 0) {
      this.layoutManager.setItemDimensions(items);
      this.layoutManager.setItemCount(items.length);
    }

    const itemLookup = this.items.reduce(
      (acc, item) => {
        acc[item.id] = item;
        return acc;
      },
      {} as { [id: string]: BuiltItem },
    );
    const seenIds = new Set<string>(this.items.map((item) => item.id));

    const newItems: BuiltItem[] = [];
    const reorderedItems: BuiltItem[] = [];
    items.forEach((item, i) => {
      seenIds.delete(item.id);

      const existingItem = itemLookup[item.id];
      if (existingItem) {
        reorderedItems.push(existingItem);
      } else {
        const newItem = new BuiltItem(
          this.layoutManager,
          this.animationController,
          item,
          this.sceneWrapper,
          i,
          this.theme,
        );
        newItem.setZFactor(this.zFactor);
        if (this.enterFrom === "above") newItem.enterSign = -1;
        reorderedItems.push(newItem);
        newItems.push(newItem);
      }
    });

    const itemsToDelete = this.items.filter((item) => seenIds.has(item.id));
    itemsToDelete.forEach((item) => {
      this.leavingItems.push(item);
      item.remove(() => {
        this.leavingItems.splice(this.leavingItems.indexOf(item), 1);
      });
    });

    this.items = reorderedItems;
    this.items.forEach((item, i) => {
      item.setIndex(i);
    });

    // TODO: this is wrong-ish
    this.cameraManager.updateCameraPosition(0);

    // A changed set of items re-settles the pan (pan stops any running tween), even mid-animation: otherwise a
    // gallery swapped in while the last one was still easing keeps that one's scroll offset, and its items sit off
    // the front stage.
    if (newItems.length > 0 || itemsToDelete.length > 0 || this.items.length !== prevItemCount) {
      this.pan(0, true);
    }
    this.applyPendingAnchor();
  }

  destroy() {
    [...this.items, ...this.leavingItems].forEach((item) => item.destroy());
    this.items = [];
    this.leavingItems = [];
  }
}
