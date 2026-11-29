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

export class ModalState {
  public gallerySource = new EventChannel<undefined | GalleryItemSource>(undefined);
  public inlineGallerySource = new EventChannel<undefined | GalleryItemSource>(undefined);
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
   * The player moved an open gallery to the other display. It keeps its place (`scrollAnchor`), and galleries
   * opened from now on open the same way.
   */
  switchGallery(source: GalleryItemSource, to: GalleryMode) {
    // the new display first, so the gallery is never shown nowhere (a swipe up hands over mid-animation)
    if (to === "inline") {
      source.enterFrom = "above";
      this.inlineGallerySource.value = source;
      if (this.gallerySource.value === source) this.gallerySource.value = undefined;
    } else {
      this.gallerySource.value = source;
      if (this.inlineGallerySource.value === source) this.inlineGallerySource.value = undefined;
    }
    galleryMode.value = to;
  }

  /** Closes `source` wherever it shows; a gallery that has since replaced it stays */
  closeGallery(source: GalleryItemSource) {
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
