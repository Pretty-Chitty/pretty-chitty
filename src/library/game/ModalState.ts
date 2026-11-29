import { GalleryItemSource } from "../components/GalleryViewer";
import { EventChannel } from "../utilities/EventChannel";
import type { ExternalDragHost } from "../components/Panel/ExternalDrag";
import { GalleryMode, galleryMode } from "./GalleryMode";

/**
 * How to open a gallery. "preferred": inline or full screen, whichever the player last switched to, for a source
 * that can be inline (it has an `inlineGallerySize`); full screen otherwise.
 */
export type GalleryOpenMode = "preferred" | GalleryMode;

/** A swipe up on the inline strip in progress: the full-screen gallery follows the finger in (0 hidden, 1 fully open) */
export interface GalleryPeek {
  source: GalleryItemSource;
  progress: number;
}

/** A gallery display's channel that tells its owner every time it is set, before anyone hears of it */
class GalleryChannel extends EventChannel<undefined | GalleryItemSource> {
  constructor(private onSet: (source: GalleryItemSource | undefined) => void) {
    super(undefined);
  }
  override get value() {
    return super.value;
  }
  override set value(source: GalleryItemSource | undefined) {
    if (source === super.value) return;
    super.value = source;
    this.onSet(source);
  }
}

export class ModalState {
  /*
   * Only one gallery display is ever open: full screen or inline, never both. Opening either closes the other (the
   * displays animate the hand-over; that overlap is the only time both are seen).
   *
   * A full-screen gallery opened over a different inline one (long-press details while a prompt's strip is up)
   * puts the strip away and brings it back when it closes, unless its owner closed it meanwhile.
   */
  private coveredInline?: GalleryItemSource;

  public gallerySource: EventChannel<undefined | GalleryItemSource> = new GalleryChannel((full) => {
    if (full) {
      const inline = this.inlineGallerySource.value;
      if (inline) {
        if (inline !== full) this.coveredInline = inline;
        this.inlineGallerySource.value = undefined;
      }
    } else if (this.coveredInline) {
      const back = this.coveredInline;
      this.coveredInline = undefined;
      this.inlineGallerySource.value = back;
    }
  });
  public inlineGallerySource: EventChannel<undefined | GalleryItemSource> = new GalleryChannel((inline) => {
    if (!inline) return;
    // a strip opening now replaces anything waiting to come back
    this.coveredInline = undefined;
    if (this.gallerySource.value) this.gallerySource.value = undefined;
  });
  public actionLogVisible = new EventChannel<boolean>(false);
  public settingsVisible = new EventChannel<boolean>(false);
  /** Set by the panels: lets the inline gallery drag a chit onto the board (see ExternalDrag). */
  public externalDragHost?: ExternalDragHost;
  /** Set by the inline strip while the player swipes it up, cleared when the swipe ends (see `GalleryPeek`) */
  public galleryPeek = new EventChannel<GalleryPeek | undefined>(undefined);

  constructor() {
    this.gallerySource.on((source) => {
      if (source) {
        this.actionLogVisible.value = false;
        this.settingsVisible.value = false;
      }
    });
    this.actionLogVisible.on((visible) => {
      if (visible) {
        this.gallerySource.value = undefined;
        this.settingsVisible.value = false;
      }
    });
    this.settingsVisible.on((visible) => {
      if (visible) {
        this.gallerySource.value = undefined;
        this.actionLogVisible.value = false;
      }
    });
  }

  /** Opens `source` (see `GalleryOpenMode`), replacing whatever that display showed. Returns the mode it opened in. */
  openGallery(source: GalleryItemSource, mode: GalleryOpenMode = "preferred"): GalleryMode {
    const opened: GalleryMode =
      mode === "preferred" ? (source.inlineGallerySize ? galleryMode.value : "fullscreen") : mode;
    if (opened === "inline") {
      this.inlineGallerySource.value = source;
    } else {
      this.gallerySource.value = source;
    }
    return opened;
  }

  /**
   * The player moved an open gallery to the other display (which closes the one it leaves). It keeps its place
   * (`scrollAnchor`), and galleries opened from now on open the same way.
   */
  switchGallery(source: GalleryItemSource, to: GalleryMode) {
    if (to === "inline") {
      source.enterFrom = "above";
      this.inlineGallerySource.value = source;
    } else {
      this.gallerySource.value = source;
    }
    galleryMode.value = to;
  }

  /** Closes `source` wherever it shows (or waits to come back); a gallery that has since replaced it stays */
  closeGallery(source: GalleryItemSource) {
    if (this.coveredInline === source) this.coveredInline = undefined;
    if (this.gallerySource.value === source) this.gallerySource.value = undefined;
    if (this.inlineGallerySource.value === source) this.inlineGallerySource.value = undefined;
  }

  private uiUseListeners = new Set<(name: string) => void>();
  /**
   * A gesture did what a control with this `data-tutorial-target` does (a swipe that switches a gallery to full
   * screen, say), so a tutorial waiting for that control moves on. A tap on the control reports itself.
   */
  reportUiUse(name: string) {
    this.uiUseListeners.forEach((cb) => cb(name));
  }
  onUiUse(cb: (name: string) => void): () => void {
    this.uiUseListeners.add(cb);
    return () => this.uiUseListeners.delete(cb);
  }
}
