import React, { useContext, createContext, ReactNode, useEffect, useState } from "react";
import { WebGLRenderer, Vector2 } from "three";
import {
  EffectComposer,
  IDBasedOutlinePass,
  OutputPass,
  RenderPass,
  Camera,
  SceneWrapper,
  DepthVisualizationPass,
} from "../rendering/outline";
import { useGameTheme } from "./useGameTheme";
import { GameTheme } from "../game/GameTheme";

interface ComposerEntry {
  composer: EffectComposer;
  renderPass: RenderPass;
  outlinePass: IDBasedOutlinePass;
  outputPass: OutputPass;
  referenceCount: number;
  lastUsed: number;
}

const FRAME_60HZ = 1000 / 60;

/** What the motion blur knows about a 2D canvas it draws to. */
interface CanvasDrawState {
  // size when last drawn: a resize wipes the canvas, leaving nothing to blend over
  width: number;
  height: number;
  // how much of the canvas is still older frames under the latest one (0 once a clean frame is drawn)
  trail: number;
  // when it was last drawn, and the running average of the time between its frames (ms)
  at: number;
  interval: number;
}

class WebGLRendererWrapper {
  public referenceCount = 0;
  private renderer: WebGLRenderer;
  // One composer for every panel. Its targets are kept at the renderer's size (the largest panel drawn, shrunk
  // with it) and each panel renders into their bottom-left corner. A pool keyed by panel size kept a full set
  // (scene, depth, ID and outline buffers) for every size a layout had ever shown: ~200 MB on a phone whose layout
  // gave five panel heights.
  private post: ComposerEntry | undefined;
  private memoryExtension: any;
  private loseContextExt: WEBGL_lose_context | null = null;
  private currentWidth = 0;
  private currentHeight = 0;
  public pixelRatio = Math.max(1.5, typeof window !== "undefined" ? window.devicePixelRatio : 1.5);
  private _contextLost = false;
  private _restoreScheduled = false;
  private _lastLossAt = 0;
  private _lastRestoreAttemptAt = 0;
  private static RESTORE_BACKOFF_MS = 250;
  private _dirtyCallbacks = new Set<() => void>();
  // motion blur's state for each 2D canvas drawn to
  private _lastDraw = new WeakMap<CanvasRenderingContext2D, CanvasDrawState>();
  public readonly isWebGL2: boolean;

  constructor() {
    // No antialias: the scene renders into the composer's targets (never multisampled), and the canvas only receives
    // the final full-screen copy, which multisampling can't change. It cost the canvas a 4x colour and depth buffer.
    this.renderer = new WebGLRenderer({ alpha: true, antialias: false, preserveDrawingBuffer: true });

    // Check if WebGL context is available
    if (!this.renderer.getContext()) {
      throw new Error("WebGL context is not available");
    }

    // Get memory extension for GPU memory monitoring
    const gl = this.renderer.getContext();
    this.memoryExtension = gl.getExtension("WEBGL_debug_renderer_info");
    this.loseContextExt = gl.getExtension("WEBGL_lose_context");
    this.isWebGL2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;

    this.renderer.shadowMap.enabled = true;
    this.renderer.setClearColor(0xffffff, 1.0);

    // Enable scissor test for partial rendering
    this.renderer.setScissorTest(true);

    // Handle WebGL context loss and restoration
    const canvas = this.renderer.domElement;
    canvas.addEventListener(
      "webglcontextlost",
      (e) => {
        e.preventDefault(); // allows context to be restored
        this.handleContextLost("event");
      },
      false,
    );

    canvas.addEventListener(
      "webglcontextrestored",
      () => {
        this.handleContextRestored();
      },
      false,
    );
  }

  private handleContextLost(source: "event" | "silent") {
    const wasLost = this._contextLost;
    this._contextLost = true;
    this._lastLossAt = Date.now();
    console.warn(
      `[WebGLRenderer] Context lost (source=${source}, alreadyLost=${wasLost}, size=${this.currentWidth}x${this.currentHeight})`,
    );

    // All render targets are invalid — drop them so we don't keep using stale ones
    this.disposeComposer();

    // If the loss was silent (no event from the browser), the matching `restored`
    // event also won't fire on its own. Schedule a forced restore so rendering
    // resumes without requiring the user to switch panels. The "event" path is
    // expected to recover on its own; if it doesn't, render() will reschedule.
    if (source === "silent") {
      this.maybeScheduleRestore();
    }
  }

  private handleContextRestored() {
    const downMs = this._lastLossAt ? Date.now() - this._lastLossAt : -1;
    console.warn(
      `[WebGLRenderer] Context restored (downMs=${downMs}, size=${this.currentWidth}x${this.currentHeight})`,
    );
    this._contextLost = false;
    this._restoreScheduled = false;

    // Re-apply renderer state
    this.renderer.shadowMap.enabled = true;
    this.renderer.setClearColor(0xffffff, 1.0);
    this.renderer.setScissorTest(true);

    // Composer pool was cleared on loss; reset size tracking so the next
    // render call rebuilds the backing framebuffer at the right dimensions.
    this.currentWidth = 0;
    this.currentHeight = 0;

    // Notify all active viewers to re-render
    for (const cb of this._dirtyCallbacks) {
      cb();
    }
  }

  /**
   * Throttled scheduler for forceRestore(). Call this any time we observe the
   * context is still lost and want to try recovery — it dedupes against an
   * already-pending attempt and enforces a backoff so we don't spin.
   */
  private maybeScheduleRestore() {
    if (!this._contextLost) return;
    if (this._restoreScheduled) return;
    const sinceLastAttempt = Date.now() - this._lastRestoreAttemptAt;
    if (this._lastRestoreAttemptAt > 0 && sinceLastAttempt < WebGLRendererWrapper.RESTORE_BACKOFF_MS) {
      // Defer until backoff elapses
      const wait = WebGLRendererWrapper.RESTORE_BACKOFF_MS - sinceLastAttempt;
      this._restoreScheduled = true;
      setTimeout(() => {
        this._restoreScheduled = false;
        this.forceRestore();
      }, wait);
      return;
    }
    this._restoreScheduled = true;
    queueMicrotask(() => {
      this._restoreScheduled = false;
      this.forceRestore();
    });
  }

  private forceRestore() {
    if (!this._contextLost) return;
    this._lastRestoreAttemptAt = Date.now();

    if (this.loseContextExt) {
      try {
        this.loseContextExt.restoreContext();
        // If the browser honors this, `webglcontextrestored` fires asynchronously
        // and clears _contextLost. If it doesn't fire, the next render() call
        // will hit the _contextLost early-return and schedule another attempt.
        return;
      } catch (e) {
        console.warn("[WebGLRenderer] restoreContext() threw, falling back to setSize", e);
      }
    }
    // Fallback: nudge the canvas size to encourage the driver to rebuild the context.
    // Some Android drivers fire `webglcontextrestored` in response to setSize on a
    // lost context. If neither path triggers a restore, render() reschedules us.
    try {
      this.renderer.setSize(Math.max(1, this.currentWidth), Math.max(1, this.currentHeight));
    } catch (e) {
      console.warn("[WebGLRenderer] setSize fallback threw", e);
    }
  }

  get contextLost() {
    return this._contextLost;
  }

  get maxAnisotropy(): number {
    return this.renderer.capabilities.getMaxAnisotropy();
  }

  onDirty(cb: () => void): () => void {
    this._dirtyCallbacks.add(cb);
    return () => this._dirtyCallbacks.delete(cb);
  }

  private disposeComposer() {
    if (!this.post) return;
    this.post.composer.dispose();
    this.post.outlinePass.dispose();
    this.post = undefined;
  }

  /** The shared composer, sized to the renderer and set to draw a width x height panel (physical pixels). */
  private getComposer(width: number, height: number, transparent: boolean, theme: GameTheme): ComposerEntry {
    let entry = this.post;
    const cw = Math.max(1, this.currentWidth);
    const ch = Math.max(1, this.currentHeight);

    if (!entry) {
      const composer = new EffectComposer(this.renderer, cw, ch);
      const renderPass = new RenderPass();
      // width/height are already physical pixels; pixelRatio=1 so the pass
      // doesn't scale them again when creating its internal render targets.
      const outlinePass = new IDBasedOutlinePass(new Vector2(cw, ch), 1);
      const outputPass = new OutputPass();

      // Configure transparency
      if (transparent) {
        renderPass.clearColor = 0x000000;
        renderPass.clearAlpha = 0;
        renderPass.clearDepth = true;
      }

      const depthPass = new DepthVisualizationPass();
      depthPass.renderToScreen = false;

      // renderPass.needsSwap = true;

      composer.addPass(renderPass);
      // composer.addPass(depthPass); // Uncomment to show scene depth buffer
      composer.addPass(outlinePass);
      composer.addPass(outputPass);

      entry = this.post = {
        composer,
        renderPass,
        outlinePass,
        outputPass,
        referenceCount: 0,
        lastUsed: Date.now(),
      };
    } else if (entry.composer.capacity.width !== cw || entry.composer.capacity.height !== ch) {
      // the renderer grew for a bigger panel, or shrank once it went away: follow it
      entry.composer.setSize(cw, ch);
    }

    // Configure outline pass
    entry.outlinePass.edgeStrength = theme.chitOutlineStrength;
    entry.outlinePass.edgeThickness = theme.chitOutlineWidth * this.pixelRatio;
    // outlinePass.debugShowIDDepth = true; // Uncomment to show ID depth buffer
    // outlinePass.debugShowDepthDiff = true; // Uncomment to show depth difference visualization

    entry.composer.setViewport(width, height);
    entry.lastUsed = Date.now();
    return entry;
  }

  private _shrinkTimer?: ReturnType<typeof setTimeout>;
  private _activeRenderSizes = new Map<string, { width: number; height: number }>();

  private ensureRendererSize(targetWidth: number, targetHeight: number, viewerId?: string) {
    if (viewerId) {
      this._activeRenderSizes.set(viewerId, { width: targetWidth, height: targetHeight });
    }

    if (targetWidth > this.currentWidth || targetHeight > this.currentHeight) {
      const prevWidth = this.currentWidth;
      const prevHeight = this.currentHeight;
      this.currentWidth = Math.max(this.currentWidth, targetWidth);
      this.currentHeight = Math.max(this.currentHeight, targetHeight);
      this.renderer.setSize(this.currentWidth, this.currentHeight);
      console.log(
        `[WebGLRenderer] Renderer size grew: ${prevWidth}x${prevHeight} -> ${this.currentWidth}x${this.currentHeight} (requested ${targetWidth}x${targetHeight})`,
      );
    }
  }

  /** Remove a viewer from the active set and schedule a shrink check. */
  unregisterViewerSize(viewerId: string) {
    this._activeRenderSizes.delete(viewerId);
    this.scheduleShrink();
  }

  private scheduleShrink() {
    if (this._shrinkTimer) return;
    this._shrinkTimer = setTimeout(() => {
      this._shrinkTimer = undefined;
      this.shrinkToFit();
    }, 2000);
  }

  private shrinkToFit() {
    let maxW = 0;
    let maxH = 0;
    for (const size of this._activeRenderSizes.values()) {
      maxW = Math.max(maxW, size.width);
      maxH = Math.max(maxH, size.height);
    }

    // Only shrink if we can save at least 25% in one dimension
    if (maxW > 0 && maxH > 0 && (maxW < this.currentWidth * 0.75 || maxH < this.currentHeight * 0.75)) {
      const prevWidth = this.currentWidth;
      const prevHeight = this.currentHeight;
      this.currentWidth = maxW;
      this.currentHeight = maxH;
      this.renderer.setSize(this.currentWidth, this.currentHeight);
      console.log(
        `[WebGLRenderer] Renderer size shrunk: ${prevWidth}x${prevHeight} -> ${this.currentWidth}x${this.currentHeight}`,
      );
    }
  }

  /**
   * Render a frame and copy it to context2d's canvas. With blend, it goes over the canvas's last frame (motion blur),
   * and the trail that leaves fades out over the next frames that call fade() instead of rendering.
   */
  render(
    sceneWrapper: SceneWrapper,
    camera: Camera,
    context2d: CanvasRenderingContext2D,
    theme: GameTheme,
    viewerId?: string,
    blend = false,
  ): boolean {
    if (!this.renderToWebGL(sceneWrapper, camera, context2d, theme, viewerId)) return false;
    const state = this.drawState(context2d);
    // (keepFor also notes this draw's size, so it runs for clean frames too)
    const kept = this.keepFor(state, context2d, theme);
    const keep = blend ? kept : 0;
    // whatever was on the canvas is a different frame: it now weighs keep, and fades from there
    state.trail = keep > 1 / 255 ? keep : 0;
    this.present(context2d, state.trail);
    return true;
  }

  /** Whether context2d's canvas still shows a motion blur trail, which fade() should be called to clear. */
  isTrailing(context2d: CanvasRenderingContext2D): boolean {
    return (this._lastDraw.get(context2d)?.trail ?? 0) > 0;
  }

  /**
   * One step of a motion blur trail fading out once the scene has stopped: render the (unchanged) frame again and
   * blend it over the canvas. Once the trail would weigh less than MOTION_BLUR_SETTLED, draws the clean frame and
   * ends it. Returns false if the render bailed (context lost): the trail is still there to fade on a later call.
   */
  fade(
    sceneWrapper: SceneWrapper,
    camera: Camera,
    context2d: CanvasRenderingContext2D,
    theme: GameTheme,
    viewerId?: string,
  ): boolean {
    const state = this._lastDraw.get(context2d);
    if (!state || state.trail === 0) return true;
    if (!this.renderToWebGL(sceneWrapper, camera, context2d, theme, viewerId)) return false;
    const keep = this.keepFor(state, context2d, theme);
    const trail = state.trail * keep;
    const settled = trail < WebGLRendererWrapper.MOTION_BLUR_SETTLED;
    state.trail = settled ? 0 : trail;
    this.present(context2d, settled ? 0 : keep);
    return true;
  }

  // A motion blur trail lighter than this is dropped for the clean frame.
  private static MOTION_BLUR_SETTLED = 0.05;

  private drawState(context2d: CanvasRenderingContext2D) {
    let state = this._lastDraw.get(context2d);
    if (!state) this._lastDraw.set(context2d, (state = { width: 0, height: 0, trail: 0, at: 0, interval: FRAME_60HZ }));
    return state;
  }

  /**
   * The share of the canvas's last frame to keep under the next one: theme.motionBlur is that share per 60 Hz frame,
   * prorated to this canvas's frame interval, so the trail lasts as long at 120 Hz. The interval is a running average,
   * not this frame's own time: prorating each frame by its own time made a late frame drop most of its blur, so the
   * ghost flickered on exactly the hitches. 0 if the canvas was resized since (that wiped it). Notes this draw.
   */
  private keepFor(state: CanvasDrawState, context2d: CanvasRenderingContext2D, theme: GameTheme) {
    const now = performance.now();
    const dt = now - state.at;
    // consecutive frames only: the first draw after a pause says nothing about the frame rate
    if (state.at > 0 && dt < 100) state.interval += (Math.max(4, dt) - state.interval) * 0.1;
    state.at = now;

    const { width, height } = context2d.canvas;
    const sameSize = state.width === width && state.height === height;
    state.width = width;
    state.height = height;
    return sameSize && theme.motionBlur > 0 ? Math.pow(theme.motionBlur, state.interval / FRAME_60HZ) : 0;
  }

  private renderToWebGL(
    sceneWrapper: SceneWrapper,
    camera: Camera,
    context2d: CanvasRenderingContext2D,
    theme: GameTheme,
    viewerId?: string,
  ): boolean {
    if (this._contextLost) {
      // On some mobile browsers (Android Chrome, iOS Safari) the context may be
      // silently restored after a screen lock without firing `webglcontextrestored`.
      // Detect this by checking the actual GL state instead of relying on the event.
      const glCheck = this.renderer.getContext();
      if (glCheck && !glCheck.isContextLost()) {
        this.handleContextRestored();
        // fall through to render
      } else {
        // Still lost — keep trying to restore. The previous attempt may have used
        // the setSize fallback that doesn't always trigger `webglcontextrestored`.
        this.maybeScheduleRestore();
        return false;
      }
    }

    // Detect silent context loss — on some Android WebViews the `webglcontextlost`
    // event isn't fired reliably for GPU process kills. Without this check we'd
    // happily call composer.render() on a dead context, produce no pixels, and
    // strip the snapshot overlay → blank canvas until the user switches panels.
    const gl = this.renderer.getContext();
    if (!gl || gl.isContextLost()) {
      this.handleContextLost("silent");
      return false;
    }

    // Use physical pixel dimensions directly — Viewer.tsx is responsible for
    // passing a canvas sized at the correct physical resolution.
    const canvas = context2d.canvas;
    const width = canvas.width;
    const height = canvas.height;

    // Ensure renderer can accommodate this size
    this.ensureRendererSize(width, height, viewerId);

    // Get or create appropriate composer
    const transparent = true; // Always use transparent for composition
    const entry = this.getComposer(width, height, transparent, theme);

    entry.referenceCount++;

    try {
      // Set scissor and viewport in physical pixels (pixelRatio=1 on the renderer).
      this.renderer.setScissor(0, 0, width, height);
      this.renderer.setViewport(0, 0, width, height);

      // Clear *depth only* in this panel's scissor region before composer.render().
      // All viewers share the same WebGL backbuffer (and thus its depth buffer).
      // Each composer's OutputPass renders a fullscreen quad at the same NDC z,
      // and the default depth func is LESS — so the second panel's quad fails
      // depth-test against the first panel's quad and the fragment is discarded.
      // The panel then "didn't render": the backbuffer keeps the previous panel's
      // pixels in its region, and drawImage copies those into the wrong panel's
      // 2D canvas. Clearing depth (but not color) lets the OutputPass actually
      // write its real output without stomping on whatever fallback content might
      // already be visible from a prior frame.
      this.renderer.clear(false, true, false);

      // Render using the composer
      entry.composer.render(sceneWrapper, camera);

      // Re-check for context loss after the render. The webglcontextlost event
      // is dispatched asynchronously, so a loss that happened during composer.render
      // wouldn't have been caught by the pre-render check above. If we proceeded to
      // drawImage anyway, we'd copy stale pixels from the WebGL backbuffer (which
      // is preserved across frames) and report success.
      const glAfter = this.renderer.getContext();
      if (!glAfter || glAfter.isContextLost()) {
        this.handleContextLost("silent");
        return false;
      }

      return true;
    } finally {
      entry.referenceCount--;
    }
  }

  /**
   * Copy the WebGL canvas's frame (rendered for context2d) onto context2d's canvas: over what is there, which is
   * faded to keep first, or, with keep 0, in its place.
   */
  private present(context2d: CanvasRenderingContext2D, keep: number) {
    const { width, height } = context2d.canvas;
    // WebGL origin is bottom-left; canvas/DOM is top-left. When the renderer
    // is larger than this viewer (multi-viewer sharing), the rendered region
    // sits at the bottom of the WebGL canvas, so offset by the difference.
    const webglCanvas = this.renderer.domElement;
    const copy = () =>
      context2d.drawImage(
        webglCanvas,
        0,
        webglCanvas.height - height, // Y-flip for bottom-left WebGL origin
        width,
        height,
        0,
        0,
        width,
        height,
      );

    if (keep > 0) {
      // Motion blur: fade what is there to keep, then add (1 - keep) of the new frame. The canvas works in
      // premultiplied colour, so "lighter" makes exactly keep*old + (1-keep)*new, transparent pixels included (plain
      // source-over at partial alpha would never fade the trail where the new frame is transparent).
      context2d.save();
      context2d.globalCompositeOperation = "destination-in";
      context2d.fillStyle = `rgba(0,0,0,${keep})`;
      context2d.fillRect(0, 0, width, height);
      context2d.globalCompositeOperation = "lighter";
      context2d.globalAlpha = 1 - keep;
      copy();
      context2d.restore();
    } else {
      // A clean frame replaces whatever is there, a blended frame's ghost included.
      context2d.clearRect(0, 0, width, height);
      copy();
    }
  }

  updateTheme(theme: GameTheme) {
    // the composer takes the theme's outline settings each time it renders a panel
    if (this.post) {
      this.post.outlinePass.edgeStrength = theme.chitOutlineStrength;
      this.post.outlinePass.edgeThickness = theme.chitOutlineWidth * this.pixelRatio;
    }
  }

  getGPUMemoryInfo() {
    const gl = this.renderer.getContext();
    const info = this.renderer.info;

    return {
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      programs: info.programs?.length || 0,
      calls: info.render.calls,
      triangles: info.render.triangles,
      points: info.render.points,
      lines: info.render.lines,
      frame: info.render.frame,
      composerPoolSize: this.post ? 1 : 0,
      rendererSize: `${this.currentWidth}x${this.currentHeight}`,
    };
  }

  dispose() {
    this.disposeComposer();

    // Dispose renderer
    this.renderer.dispose();
  }
}

let _wrapper: WebGLRendererWrapper | undefined = undefined;
export function useWebGlRenderer(): WebGLRendererWrapper {
  const theme = useGameTheme();
  if (!_wrapper) {
    _wrapper = new WebGLRendererWrapper();
    _wrapper.updateTheme(theme);
  }
  return _wrapper;
}

export function getWebGlRendererInstance(): WebGLRendererWrapper | undefined {
  return _wrapper;
}
