import { Box3, Camera, Group, Mesh, Object3D, PlaneGeometry, Raycaster, Vector3 } from "three";
import { SceneWrapper } from "../../rendering/outline";
import { GalleryItem } from "../GalleryViewer";
import { Easing, Tween } from "@tweenjs/tween.js";
import { UpdateCallback } from "./types";
import { LayoutManager } from "./LayoutManager";
import { AnimationController } from "./AnimationController";
import { ROTATION_DIVISOR } from "./constants";
import { TextureReferenceCounter } from "../../rendering/TextureReferenceCounter";
import { RichTextRenderOptionsParameters } from "../../utilities/CanvasStack/RichTextRenderer";
import { GameTheme } from "../../game/GameTheme";
import {
  ColorCanvasOperation,
  LayeredCanvasOperation,
  MarkdownCanvasOperation,
  PadCanvasOperation,
} from "../../utilities/CanvasStack/CanvasOperations";
import { CanvasStack } from "../../utilities/CanvasStack/CanvasStack";

export class BuiltItem {
  private removing = false;

  public id: string;
  public dirty = true;
  private enteredAmount: number;
  public group: Group;
  private mesh: Object3D;

  // to be implemented soon
  private summaryMesh?: Object3D;
  /** the summary's natural height (all of its text, never shrunk in the full gallery) */
  private summaryHeight: number;
  /** the height it takes on screen: in the full gallery the window it scrolls in */
  private summaryVisibleHeight = 0;
  /** full gallery: how far this item's own summary is scrolled (each summary scrolls on its own) */
  private summaryScrollOffset = 0;
  private summaryScrollDirty = true;

  private center: Vector3;
  private _baseOffsetX: number;
  private offsetAngle = 0;

  private tween?: Tween<{ x: number }>;
  private enterLeaveTween?: Tween<{ y: number }>;

  private unsubscribe: UpdateCallback;

  constructor(
    private layoutManager: LayoutManager,
    private animationController: AnimationController,
    private item: GalleryItem,
    private sceneWrapper: SceneWrapper,
    private index: number,
    private theme: GameTheme,
  ) {
    this.group = new Group();

    this.item = item;
    this.id = item.id;
    this.mesh = new Group();
    this.enteredAmount = 0;
    this.index = index;
    this.center = new Vector3();
    this.summaryHeight = 0;
    this._baseOffsetX = this.animationController.getOffsetX();
    this.unsubscribe = item.registerUpdateHandler(() => this.rebuildMesh());

    // In the scene before the first build: rebuildMesh ends with a texture sweep, which only counts what it can reach
    // from the scene. A clone not yet attached would leave its textures (shared with a hidden chit on the board, which
    // the sweep skips) looking unused, and the sweep would dispose them, so the item would draw blank.
    this.sceneWrapper.scene.add(this.group);
    this.rebuildMesh();
    this.enter();
  }

  getGalleryItem() {
    return this.item;
  }

  getIndex() {
    return this.index;
  }

  getSummaryHeight() {
    return this.summaryHeight;
  }

  /** The item's mesh in world space (its summary text excluded), for pointing at it */
  worldBox(): Box3 {
    this.group.updateWorldMatrix(true, true);
    return new Box3().setFromObject(this.mesh);
  }

  /** False while the item is sliding in or out */
  get settled() {
    return !this.removing && this.enteredAmount >= 1;
  }

  public raycastHitsItem(camera: Camera, x: number, y: number): boolean {
    const { w, h } = this.layoutManager.getDimensions();
    const ndc = new Vector3((x / w) * 2 - 1, -(y / h) * 2 + 1, 0.5);
    ndc.unproject(camera);
    const raycaster = new Raycaster(camera.position, ndc.sub(camera.position).normalize());

    const combinedBox = new Box3().setFromObject(this.mesh);
    if (this.summaryMesh) {
      const summaryBox = new Box3().setFromObject(this.summaryMesh);
      combinedBox.union(summaryBox);
    }

    const hit = raycaster.ray.intersectBox(combinedBox, new Vector3());
    return !!hit;
  }

  setIndex(newIndex: number) {
    if (this.tween) {
      this.tween.stop();
    }
    this.tween = new Tween({ x: this.index })
      .to({ x: newIndex }, this.animationController.changeIndexTweenDuration)
      .easing(Easing.Quadratic.InOut)
      .onUpdate((obj) => {
        this.index = obj.x;
        this.dirty = true;
      })
      .onComplete(() => {
        this.tween = undefined;
      })
      .start();
  }

  _meshSize = new Vector3(1, 1, 1);
  _meshCenter = new Vector3(0, 0, 0);

  rebuildMesh() {
    this.group.remove(this.mesh);

    this.mesh = this.item.createMesh(this.sceneWrapper);
    const box3 = new Box3();
    box3.expandByObject(this.mesh);
    if (!box3.isEmpty()) {
      this._meshSize = box3.getSize(new Vector3());
      this._meshCenter = box3.getCenter(new Vector3());
    }

    this.group.add(this.mesh);
    this.scaleMesh();

    this.checkRecreateSummaryMesh();

    // The clone changed; make sure the next render() repositions and repaints
    // it, otherwise the canvas keeps the previous frame until a pan happens.
    this.dirty = true;

    TextureReferenceCounter.update();
    this.sceneWrapper.markDirty();
  }

  scaleMesh() {
    const size = this._meshSize;
    const center = this._meshCenter;

    // Scale to fit within the provided dimensions (already in scaled/scene units)
    const { w, h } = this.layoutManager.getItemDimensions();
    const xScale = w / size.x;
    const yScale = h / size.y;
    const scale = Math.min(xScale, yScale);

    this.mesh.scale.set(scale, scale, scale);
    this.mesh.updateMatrix();

    this.center = center.multiplyScalar(scale).negate();
    this.center.z = 0;
  }

  remove(whenDone: () => void) {
    this.enterSign = 1;
    if (this.removing) {
      whenDone();
      return;
    }

    this.unsubscribe();
    this.removing = true;

    if (this.enterLeaveTween) {
      this.enterLeaveTween.stop();
    }
    this.enterLeaveTween = new Tween({ y: this.enteredAmount })
      .to({ y: 0 }, this.animationController.exitTweenDuration)
      .easing(Easing.Quadratic.In)
      .onUpdate((obj) => {
        this.enteredAmount = obj.y;
        this.dirty = true;
      })
      .onComplete(() => {
        this.destroy();
        this.enterLeaveTween = undefined;
        whenDone();
      })
      .start();
  }

  /** Which way the item comes in: 1 rises from below, -1 drops from above. Leaving it always sinks below. */
  public enterSign = 1;

  private enter() {
    this.enterLeaveTween = new Tween({ y: this.enteredAmount })
      .to({ y: 1 }, this.animationController.enterTweenDuration)
      .easing(Easing.Quadratic.In)
      .onUpdate((obj) => {
        this.enteredAmount = obj.y;
        this.dirty = true;
      })
      .onComplete(() => {
        this.enterLeaveTween = undefined;
        this.enteredAmount = 1;
        this.enterSign = 1;
        this.dirty = true;
      })
      .start();
  }

  public get baseOffsetX() {
    return this._baseOffsetX;
  }

  public set baseOffsetX(value: number) {
    if (this._baseOffsetX !== value) {
      this._baseOffsetX = value;
      this.dirty = true;
    }
  }

  public update() {
    if (this.tween) {
      this.tween.update();
    }
    if (this.enterLeaveTween) {
      this.enterLeaveTween.update();
    }
    const rewindowed = this.applySummaryScroll();
    if (this.dirty) {
      this.positionGroup();
      this.dirty = false;
      return true;
    }
    if (rewindowed) return true;
    return false;
  }

  public markDirty() {
    this.dirty = true;
  }

  public layoutDirty() {
    this.dirty = true;
    this.scaleMesh();
    this.checkRecreateSummaryMesh();
  }

  private positionGroup() {
    const { frontStageWidth, itemsPerPage, itemSpacing } = this.layoutManager.getStageDimensions();
    const { w: itemWidth } = this.layoutManager.getItemDimensions();
    const { h } = this.layoutManager.getDimensions();
    const initialOffset = -(frontStageWidth / 2 - itemWidth / 2);
    const targetX = initialOffset + this.index * (itemWidth + itemSpacing) + this._baseOffsetX;
    const summaryViewport = this.layoutManager.getSummaryViewportHeight();

    this.group.position.y =
      (1 - this.enteredAmount) * -h * this.enterSign + summaryViewport / 2 + (summaryViewport > 0 ? this.theme.spacing / 2 : 0);

    this.group.position.x = targetX;

    const largestX = initialOffset + (itemsPerPage - 1) * (itemWidth + itemSpacing);
    if (targetX > largestX) {
      this.applyOvershootEffect(targetX - largestX, largestX, initialOffset);
      this.repositionSummary(targetX - largestX);
    } else if (targetX < initialOffset) {
      this.applyOvershootEffect(-(initialOffset - targetX), largestX, initialOffset);
      this.repositionSummary(-(initialOffset - targetX));
    } else {
      // back on the front stage: undo any overshoot tilt (an item built at a stale pan offset starts overshot)
      this.group.position.z = 0;
      this.group.rotation.y = 0;
      this.repositionSummary(0);
    }
  }

  zFactor = 0;
  setZFactor(zFactor: number) {
    if (this.zFactor !== zFactor) {
      this.zFactor = zFactor;
      this.dirty = true;
    }
  }

  private applyOvershootEffect(overshoot: number, largestX: number, initialOffset: number) {
    const absOvershoot = Math.abs(overshoot);
    const sign = Math.sign(overshoot);

    this.group.position.x =
      (overshoot > 0 ? largestX : initialOffset) + sign * Math.pow(absOvershoot, 1 - this.zFactor / 50);
    this.group.position.z = (-absOvershoot / 1.5) * this.zFactor;
    this.group.rotation.y = overshoot / ROTATION_DIVISOR;
    // TODO:
    /// - this.offsetAngle;
  }

  destroy() {
    if (this.enterLeaveTween) {
      this.enterLeaveTween.stop();
      this.enterLeaveTween = undefined;
    }

    this.disposeSummaryMesh();
    this.group.parent?.remove(this.group);
    this.unsubscribe();
    this.removing = true;
    TextureReferenceCounter.update();
    this.sceneWrapper.markDirty();
  }

  //
  // summary crap
  //

  repositionSummary(overshootX: number) {
    if (this.summaryMesh) {
      // directly under the item as it draws (an item narrower or shorter than its slot keeps its text close)
      const drawnHalf = (this._meshSize.y * this.mesh.scale.y) / 2;
      this.summaryMesh.position.y = -this.summaryVisibleHeight / 2 - drawnHalf - this.theme.spacing;
      this.summaryMesh.position.x = (overshootX * this.zFactor) / 3;
    }
  }

  /** Full gallery: scroll this item's summary by `delta` (positive reads further down). Returns true when it moved. */
  scrollSummary(delta: number): boolean {
    const max = Math.max(0, this.summaryHeight - this.summaryVisibleHeight);
    const next = Math.max(0, Math.min(max, this.summaryScrollOffset + delta));
    if (next === this.summaryScrollOffset) return false;
    this.summaryScrollOffset = next;
    this.summaryScrollDirty = true;
    return true;
  }

  /** Full gallery: show the scrolled window of the summary's texture. Returns true when it moved. */
  private applySummaryScroll(): boolean {
    const mesh = this.summaryMesh as Mesh | undefined;
    if (!mesh || this.summaryVisibleHeight >= this.summaryHeight - 0.5) return false;
    if (!this.summaryScrollDirty) return false;
    this.summaryScrollDirty = false;
    const total = this.summaryHeight, visible = this.summaryVisibleHeight;
    const offset = Math.max(0, Math.min(total - visible, this.summaryScrollOffset));
    const top = 1 - offset / total, bottom = 1 - (offset + visible) / total;
    const uv = mesh.geometry.attributes.uv;
    // the plane's top row of vertices shows `top`, its bottom row `bottom`
    const pos = mesh.geometry.attributes.position;
    for (let i = 0; i < uv.count; i++) uv.setY(i, pos.getY(i) > 0 ? top : bottom);
    uv.needsUpdate = true;
    this.sceneWrapper.markDirty();
    return true;
  }

  private getSummaryText() {
    if (this.layoutManager.getSummaryMode() === "full") {
      return this.item.summary ?? this.item.shortSummary;
    } else if (this.layoutManager.getSummaryMode() === "partial") {
      return this.item.shortSummary;
    }
    return undefined;
  }

  private getSummaryRenderingOptions(): RichTextRenderOptionsParameters {
    const baseOptions =
      this.layoutManager.getSummaryMode() === "full"
        ? (this.item.summaryRenderingOptions ?? this.item.shortSummaryRenderingOptions)
        : (this.item.shortSummaryRenderingOptions ?? this.item.summaryRenderingOptions);
    return {
      align: "center",
      color: this.theme.dialogForegroundColor,
      fontSize: this.theme.dialogFontSize * window.devicePixelRatio,
      fontFamily: this.theme.fontFamily,
      ...baseOptions,
    };
  }

  private _lastSummaryMeshKey = "";
  private checkRecreateSummaryMesh() {
    const { w, maxHeight } = this.layoutManager.getSummaryDimensions();
    // The text is part of the key: an item kept across updates (a gallery swapped in place)
    // must redraw its caption when its chit's summary changes, not only when it resizes.
    const key = `${w}x${maxHeight}:${this.getSummaryText() ?? ""}`;
    if (this._lastSummaryMeshKey !== key) {
      this.createHelpText();
      this._lastSummaryMeshKey = key;
    }
  }

  private disposeSummaryMesh() {
    if (this.summaryMesh) {
      const mesh = this.summaryMesh as Mesh;
      mesh.geometry?.dispose();
      (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach((m) => m?.dispose());
      this.summaryMesh.removeFromParent();
      this.summaryMesh = undefined;
    }
  }

  private createHelpText() {
    // Remove old summary mesh if it exists
    this.disposeSummaryMesh();

    const summary = this.getSummaryText();
    if (!summary) {
      this.summaryHeight = 0;
      this.summaryVisibleHeight = 0;
      return;
    }

    const renderingOptions = this.getSummaryRenderingOptions();
    const summaryMesh = this.createSummaryMesh(summary, renderingOptions);

    this.summaryMesh = summaryMesh;
    this.group.add(summaryMesh);
  }

  private createSummaryMesh(summary: string, specs: RichTextRenderOptionsParameters): Mesh {
    const { h: itemHeight } = this.layoutManager.getItemDimensions();
    const { w: summaryWidth, maxHeight: summaryMaxHeight } = this.layoutManager.getSummaryDimensions();
    const pad =
      this.layoutManager.getSummaryMode() === "full"
        ? this.theme.spacing * window.devicePixelRatio
        : this.theme.spacing * 0.5 * window.devicePixelRatio;

    const markdown = new MarkdownCanvasOperation(summary, this.item.summaryIconMap ?? {}, specs);
    const ops = new LayeredCanvasOperation([
      new ColorCanvasOperation(this.theme.gallerySummaryBackgroundColor, this.theme.gallerySummaryBackgroundOpacity),
      new PadCanvasOperation({ top: pad, bottom: pad, left: pad, right: pad }, markdown),
    ]);

    const full = this.layoutManager.getSummaryMode() === "full";
    // A tall area to let all of the text flow (the full gallery shows all of it, scrolling)
    const height = full ? Math.max(itemHeight * 2, 3000) : itemHeight * 2;

    // First pass: render with full height to let text flow and calculate actual size
    const stack1 = new CanvasStack(summaryWidth * window.devicePixelRatio, height * window.devicePixelRatio, ops);
    stack1.render();
    stack1.dispose();

    // Second pass: render with actual measured height for final material
    const stack2 = new CanvasStack(summaryWidth * window.devicePixelRatio, markdown.height + pad * 2, ops);
    stack2.render();

    const material = stack2.material;
    material.transparent = true;
    material.depthWrite = true;

    const finalHeight = stack2.height / window.devicePixelRatio;

    if (full) {
      // Never shrunk: shown through a window as tall as the space under the item, scrolled by a vertical swipe
      const visible = summaryMaxHeight > 0 ? Math.min(finalHeight, summaryMaxHeight) : finalHeight;
      const mesh = new Mesh(new PlaneGeometry(summaryWidth, visible), material);
      this.summaryHeight = finalHeight;
      this.summaryVisibleHeight = visible;
      this.summaryScrollOffset = Math.min(this.summaryScrollOffset, Math.max(0, finalHeight - visible));
      this.summaryScrollDirty = true;
      return mesh;
    }

    const geometry = new PlaneGeometry(summaryWidth, finalHeight);
    const mesh = new Mesh(geometry, material);

    // Too long to fit even at full width: shrink it rather than crowd out the item
    if (summaryMaxHeight > 0 && finalHeight > summaryMaxHeight) {
      const scale = summaryMaxHeight / finalHeight;
      mesh.scale.set(scale, scale, 1);
      this.summaryHeight = summaryMaxHeight;
    } else {
      this.summaryHeight = finalHeight;
    }
    this.summaryVisibleHeight = this.summaryHeight;
    return mesh;
  }
}
