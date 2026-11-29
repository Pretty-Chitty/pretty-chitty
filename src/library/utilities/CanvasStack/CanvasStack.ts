import {
  Texture,
  UVMapping,
  ClampToEdgeWrapping,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshPhongMaterial,
  Material,
  SRGBColorSpace,
  BufferGeometry,
} from "three";
import { IUpdatingCanvas } from "../IUpdatingCanvas";
import { CanvasOperation } from "./CanvasOperations";
import { ImageResult, ImageCache } from "./ImageCache";
import { ThreeDisposer } from "../ThreeDisposer";
import { getWebGlRendererInstance } from "../../hooks/useWebGlRenderer";

export type RenderBounds = {
  x: number;
  y: number;
  w: number;
  h: number;
};

type Coord = {
  x: number;
  y: number;
};

let _NOTHING_CANVAS: HTMLCanvasElement | undefined;
export class CanvasStack implements IUpdatingCanvas {
  private _canvas: HTMLCanvasElement | undefined;

  // Once a face's texture is on the GPU its 2D canvas (and the canvases of its mip chain) only duplicate it: a
  // second full copy of every face, the largest share of a game's memory on a phone. So after each upload the
  // canvases shrink to 1x1 ("released"), and anything that needs the pixels again — a redraw, a font arriving, a
  // context restore, a DOM view reading `canvas` — draws the face afresh first.
  private _released = false;

  /** The face's canvas, drawn (redrawn first if it was released after its upload). */
  get canvas(): HTMLCanvasElement | undefined {
    if (this._released) this.render();
    return this._canvas;
  }
  private context: CanvasRenderingContext2D | undefined;
  private _texture?: Texture;
  private cbs: Array<() => void> = [];

  private loadedUrls = new Set<string>();

  private static imageCache = new ImageCache(50); // 50? Is that good? No idea.
  private _outlets: { [id: string]: Coord } = {};

  private _mipCanvases: HTMLCanvasElement[] = [];
  private _mipContexts: CanvasRenderingContext2D[] = [];

  public createdAt = Date.now();

  public get hasBuiltTexture(): boolean {
    return !!this._texture;
  }

  onUpdate(cb: () => void): () => void {
    this.cbs.push(cb);
    return () => {
      this.cbs = this.cbs.filter((c) => c !== cb);
    };
  }

  /** @internal */
  loadUrl(url: string): ImageResult | undefined {
    const result = CanvasStack.imageCache.getImage(url);
    if (!result.isLoaded.value) {
      if (!this.loadedUrls.has(url)) {
        this.loadedUrls.add(url);
        const unsub = result.isLoaded.on(() => {
          if (result.isLoaded.value) {
            unsub();
            this.render();
            if (this._texture) {
              this._texture.needsUpdate = true;
              CanvasStack.disposer.notifyChange(this._texture.uuid);
            }
          }
        });
      }
      return undefined;
    }
    return result;
  }

  /** @internal */
  render(): void {
    if (!this.context) {
      return;
    }
    this._restoreCanvases();

    this._outlets = {};
    this._fontsUsed.clear();
    this.context.clearRect(0, 0, this.width, this.height);
    this.operation.render(
      this.context,
      { x: 0, y: 0, w: this.width, h: this.height },
      this.loadUrl.bind(this),
      (id: string, coords: Coord) => {
        this._outlets[id] = coords;
      },
    );
    this._noteUnloadedFonts();
    this._renderMipCanvases();
    this.cbs.forEach((cb) => cb());
  }

  dispose() {
    this.cbs = [];
    this._canvas!.title = `Disposed, mat ${this._material?.uuid} texture ${this._texture?.uuid}`;
    this._canvas = undefined;
    this.context = undefined;
    this._mipCanvases = [];
    this._mipContexts = [];
    CanvasStack._liveStacks.delete(this);
    CanvasStack._pendingMips.delete(this);

    if (this._material) {
      this._material.dispose();
      this._material = undefined;
    }
    if (this._texture) {
      this._texture.dispose();
      this._texture = undefined;
    }
  }

  constructor(
    public width: number,
    public height: number,
    public operation: CanvasOperation,
    private _mipLevelsOverride?: number,
  ) {
    this._canvas = document.createElement("canvas");
    this._canvas.width = width;
    this._canvas.height = height;

    const context = this._canvas.getContext("2d");
    if (context === null) {
      throw "Invalid Context";
    }
    this.context = context;
    this._trackFonts(context);

    CanvasStack._liveStacks.add(this);
    CanvasStack.ensureContextRestoreSubscription();

    this.render();
    if (this.mipMaps > 0) CanvasStack.scheduleMips(this);
  }

  get mipMaps(): number {
    if (this._mipLevelsOverride !== undefined) return this._mipLevelsOverride;
    return this.operation.benefitsFromMipMap() ? 2 : 0;
  }

  // Webfonts load lazily, so a face drawn before its font arrives is rasterised in the fallback font, and nothing
  // redrew it. Its custom mips, built a second or more later, came out in the real font, and trilinear filtering
  // blended the two layouts into doubled, ghosted text. So each stack records the fonts it measured or drew with;
  // any not loaded yet get loaded, and when one arrives every stack that used it redraws (base and custom mips) and
  // re-uploads its texture, a few per frame.
  private _fontsUsed = new Set<string>();
  private _unloadedFonts = new Set<string>();
  private static _fontLoads = new Set<string>();
  private static _pendingFontRedraws = new Set<CanvasStack>();
  private static _fontRedrawScheduled = false;

  // Records the font as it was *set*, not as ctx.font reads back: WebKit's getter drops the weight ("700 27px X"
  // reads "27px X"), so tracking the read-back only ever checked the regular face. Once that had loaded, bold text
  // drawn in the fallback while its own face was still downloading looked loaded and never redrew (the ghosted
  // titles and re-wrapped bodies on iPhone). save/restore carry the set value the way the context carries its font.
  private _trackFonts(ctx: CanvasRenderingContext2D) {
    const fontProp = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, "font");
    let current = ctx.font;
    if (fontProp?.get && fontProp.set) {
      const { get, set } = fontProp;
      const saved: string[] = [];
      Object.defineProperty(ctx, "font", {
        configurable: true,
        get: () => get.call(ctx),
        set: (value: string) => {
          set.call(ctx, value);
          current = value;
        },
      });
      const save = ctx.save;
      const restore = ctx.restore;
      ctx.save = () => {
        saved.push(current);
        save.call(ctx);
      };
      ctx.restore = () => {
        if (saved.length > 0) current = saved.pop()!;
        restore.call(ctx);
      };
    }
    for (const name of ["fillText", "strokeText", "measureText"] as const) {
      const original = ctx[name] as (...args: unknown[]) => unknown;
      (ctx as any)[name] = (...args: unknown[]) => {
        this._fontsUsed.add(current);
        return original.apply(ctx, args);
      };
    }
  }

  /** check() throws on a string that isn't a valid font (the context ignored that assignment); treat it as loaded. */
  private static fontLoaded(font: string): boolean {
    try {
      return document.fonts.check(font);
    } catch {
      return true;
    }
  }

  private _noteUnloadedFonts() {
    this._unloadedFonts.clear();
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    if (!fonts) return;
    for (const font of this._fontsUsed) {
      if (CanvasStack.fontLoaded(font)) continue;
      this._unloadedFonts.add(font);
      CanvasStack.whenFontLoads(font);
    }
  }

  /** A font this stack drew with before it loaded has loaded since: its pixels are stale. */
  private _fontsArrived(): boolean {
    for (const font of this._unloadedFonts) if (CanvasStack.fontLoaded(font)) return true;
    return false;
  }

  private static whenFontLoads(font: string) {
    if (CanvasStack._fontLoads.has(font)) return; // once per font: a font that never loads doesn't loop
    CanvasStack._fontLoads.add(font);
    document.fonts.load(font).then(
      () => {
        for (const stack of CanvasStack._liveStacks) {
          if (stack._unloadedFonts.has(font)) CanvasStack._pendingFontRedraws.add(stack);
        }
        if (CanvasStack._pendingFontRedraws.size > 0 && !CanvasStack._fontRedrawScheduled) {
          CanvasStack._fontRedrawScheduled = true;
          requestAnimationFrame(CanvasStack.redrawPendingFonts);
        }
      },
      () => {},
    );
  }

  private static redrawPendingFonts = () => {
    const start = performance.now();
    for (const stack of CanvasStack._pendingFontRedraws) {
      CanvasStack._pendingFontRedraws.delete(stack);
      stack._redrawForFonts();
      if (performance.now() - start > CanvasStack.MIP_FRAME_BUDGET_MS) break;
    }
    if (CanvasStack._pendingFontRedraws.size > 0) requestAnimationFrame(CanvasStack.redrawPendingFonts);
    else CanvasStack._fontRedrawScheduled = false;
  };

  private _redrawForFonts() {
    if (!this.context) return;
    this.render(); // redraws the custom mips too, when they're built
    if (this._texture) {
      this._texture.needsUpdate = true;
      CanvasStack.disposer.notifyChange(this._texture.uuid);
    }
  }

  // Faces with text get hand-drawn mip levels: text rasterised at the small size is sharper than GPU box-filtering.
  // Building that chain (a canvas per level, down to 1×1) for every face while the table loads is what stalled
  // phones — Safari queues 2D drawing in its GPU process and the first texture upload waits for all of it (8 s on an
  // iPhone for ~950 canvases). So every texture starts with GPU-generated mipmaps, and once canvas creation has gone
  // quiet the faces that benefit get their custom chain a few per frame, swapped in by a re-upload. Plain images
  // (mipMaps 0) never used the chain: the GPU builds theirs.
  private static _pendingMips = new Set<CanvasStack>();
  private static _mipTimer: ReturnType<typeof setTimeout> | undefined;
  private static _firstPendingAt = 0;
  private static readonly MIP_QUIET_MS = 1000; // build once no new canvas has appeared for this long…
  private static readonly MIP_MAX_WAIT_MS = 5000; // …or this long after the first one started waiting
  private static readonly MIP_FRAME_BUDGET_MS = 6;

  private static scheduleMips(stack: CanvasStack) {
    if (CanvasStack._pendingMips.size === 0) CanvasStack._firstPendingAt = Date.now();
    CanvasStack._pendingMips.add(stack);
    if (CanvasStack._mipTimer) clearTimeout(CanvasStack._mipTimer);
    const waited = Date.now() - CanvasStack._firstPendingAt;
    const delay = Math.max(0, Math.min(CanvasStack.MIP_QUIET_MS, CanvasStack.MIP_MAX_WAIT_MS - waited));
    CanvasStack._mipTimer = setTimeout(() => {
      CanvasStack._mipTimer = undefined;
      requestAnimationFrame(CanvasStack.buildPendingMips);
    }, delay);
  }

  private static buildPendingMips = () => {
    const start = performance.now();
    for (const stack of CanvasStack._pendingMips) {
      CanvasStack._pendingMips.delete(stack);
      if (stack.canvas) stack._buildMips();
      if (performance.now() - start > CanvasStack.MIP_FRAME_BUDGET_MS) break;
    }
    if (CanvasStack._pendingMips.size > 0) requestAnimationFrame(CanvasStack.buildPendingMips);
  };

  private _buildMips() {
    if (this._released) this.render(); // the chain is drawn from the base: draw it first
    this._initMipCanvases();
    // the base was drawn in a fallback font that has loaded since: redraw it (and these mips) in the real one,
    // or the chain would hold two different layouts
    if (this._fontsArrived()) this.render();
    if (this._texture) {
      this._applyMipmaps(this._texture);
      this._texture.needsUpdate = true;
      CanvasStack.disposer.notifyChange(this._texture.uuid);
    }
  }

  /** Custom levels once the chain is built (same level count as GPU generation, so the re-upload reuses the storage). */
  private _applyMipmaps(texture: Texture) {
    if (this._mipCanvases.length > 0) {
      texture.generateMipmaps = false;
      // mipmaps[i] is uploaded as WebGL level i. Level 0 must be the base
      // canvas; levels 1..N are the custom-rendered smaller canvases.
      texture.mipmaps = [this._canvas!, ...this._mipCanvases];
    } else {
      texture.generateMipmaps = true;
      texture.mipmaps = [];
    }
  }

  /** Give the canvases back their sizes after a release (blank: the caller draws them). */
  private _restoreCanvases() {
    if (!this._released || !this._canvas) return;
    this._released = false;
    this._canvas.width = this.width;
    this._canvas.height = this.height;
    let w = this.width;
    let h = this.height;
    for (const c of this._mipCanvases) {
      w = Math.max(1, Math.floor(w / 2));
      h = Math.max(1, Math.floor(h / 2));
      c.width = w;
      c.height = h;
    }
  }

  /**
   * Called by three.js once the texture is uploaded: shrink the canvases. Not while the custom mip chain is still
   * to be built (it draws from the base canvas) or a font redraw is pending (it would redraw anyway).
   */
  private _release() {
    if (this._released || !this._canvas || !this._texture) return;
    if (this.mipMaps > 0 && this._mipCanvases.length === 0) return;
    if (CanvasStack._pendingMips.has(this) || CanvasStack._pendingFontRedraws.has(this)) return;
    this._released = true;
    this._canvas.width = 1;
    this._canvas.height = 1;
    for (const c of this._mipCanvases) {
      c.width = 1;
      c.height = 1;
    }
  }

  private _initMipCanvases() {
    this._mipCanvases = [];
    this._mipContexts = [];
    // Build the full mipmap chain down to 1×1. WebGL requires a complete chain
    // when using a mipmap filter — a partial chain makes the texture incomplete
    // and WebGL renders it as transparent.
    let w = this.width;
    let h = this.height;
    while (w > 1 || h > 1) {
      w = Math.max(1, Math.floor(w / 2));
      h = Math.max(1, Math.floor(h / 2));
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      this._mipCanvases.push(c);
      this._mipContexts.push(c.getContext("2d")!);
    }
    this._renderMipCanvases();
  }

  private _renderMipCanvases() {
    const noop = () => {};
    const numCustomLevels = this.mipMaps;
    for (let i = 0; i < this._mipCanvases.length; i++) {
      const ctx = this._mipContexts[i];
      const c = this._mipCanvases[i];
      if (i < numCustomLevels) {
        // Custom render: canvas scale so text is rasterized natively at the
        // smaller effective size rather than downsampled from the base canvas.
        const scale = c.width / this.width;
        ctx.save();
        ctx.scale(scale, scale);
        ctx.clearRect(0, 0, this.width, this.height);
        this.operation.render(ctx, { x: 0, y: 0, w: this.width, h: this.height }, this.loadUrl.bind(this), noop);
        ctx.restore();
      } else {
        // Complete the chain by box-filtering down from the previous level.
        const prev = i === 0 ? this._canvas! : this._mipCanvases[i - 1];
        ctx.clearRect(0, 0, c.width, c.height);
        ctx.drawImage(prev, 0, 0, c.width, c.height);
      }
    }
  }

  private static _liveStacks: Set<CanvasStack> = new Set();
  private static _restoreSubscribed = false;

  /**
   * After a WebGL context restore, GPU-side textures are gone. The 2D canvas
   * backing data is still valid, but three.js needs to be told to re-upload it.
   * Subscribe once to the renderer's restore notification and re-flag every
   * live instance's texture.
   */
  private static ensureContextRestoreSubscription() {
    if (CanvasStack._restoreSubscribed) return;
    const wrapper = getWebGlRendererInstance();
    if (!wrapper) return;
    CanvasStack._restoreSubscribed = true;
    wrapper.onDirty(() => {
      for (const stack of CanvasStack._liveStacks) {
        if (stack._texture) {
          if (stack._released) stack.render(); // the upload reads the canvases: draw them again first
          stack._texture.needsUpdate = true;
        }
      }
    });
  }

  get outlets() {
    return this._outlets;
  }

  private _material: Material | undefined;
  get material(): Material {
    if (!this._material) {
      this._material = new MeshPhongMaterial({
        map: this.texture,
        alphaTest: 0.5,
      });
    }
    return this._material;
  }

  get texture(): Texture {
    if (!this._canvas) {
      throw new Error("CanvasStack has been disposed");
    }

    if (!this._texture) {
      // Rebuilt after the disposer reclaimed it: the disposer also dropped the stack from the live set, so a font
      // that arrived meanwhile never redrew it. Redraw now, and rejoin the live set for later fonts and context loss.
      // A released canvas is redrawn too: the new texture uploads from it.
      if (this._fontsArrived() || this._released) this.render();
      CanvasStack._liveStacks.add(this);
      const wrapper = getWebGlRendererInstance();
      this._texture = new Texture(
        this._canvas,
        UVMapping,
        ClampToEdgeWrapping,
        ClampToEdgeWrapping,
        LinearFilter,
        LinearMipmapLinearFilter,
      );
      this._applyMipmaps(this._texture);
      this._texture.anisotropy = wrapper?.maxAnisotropy ?? 1;
      this._texture.needsUpdate = true;
      this._texture.colorSpace = SRGBColorSpace;
      this._texture.onUpdate = () => this._release();

      CanvasStack.disposer.register(this._texture.uuid, this);
    }
    return this._texture;
  }

  public static disposer = new ThreeDisposer<CanvasStack>((canvasStack) => {
    if (canvasStack._material) {
      canvasStack._material.dispose();
      canvasStack._material = undefined;
    }
    if (canvasStack._texture) {
      canvasStack._texture.dispose();

      if (!_NOTHING_CANVAS) {
        _NOTHING_CANVAS = document.createElement("canvas");
        _NOTHING_CANVAS.width = 1;
        _NOTHING_CANVAS.height = 1;
      }

      canvasStack._texture.source.data = _NOTHING_CANVAS; // prevent memory leaks! somehow it holding this reference stops the GC from cleaning anything up
      canvasStack._texture = undefined;
    }
    // Drop the strong reference so the instance can be GC'd. Both this
    // path and the explicit dispose() can run for the same stack — Set.delete
    // is idempotent, so the duplicate is harmless.
    CanvasStack._liveStacks.delete(canvasStack);
  });

  /** True once the disposer has reclaimed this texture; anything still drawing with it renders blank. */
  public static isDisposedTexture(texture: Texture) {
    return !!_NOTHING_CANVAS && texture.source.data === _NOTHING_CANVAS;
  }

  public static materialDisposer =new ThreeDisposer<Material>((material) => {
    material.dispose();
  });

  public static geoDisposer = new ThreeDisposer<BufferGeometry>((geometry) => {
    geometry.dispose();
  });
}
