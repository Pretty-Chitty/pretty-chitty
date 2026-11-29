import { Object3D } from "three";
import { IconMap } from "../../utilities/CanvasStack/CanvasOperations";
import { RichTextRenderOptionsParameters } from "../../utilities/CanvasStack/RichTextRenderer";
import { SceneWrapper } from "../../rendering/outline";

export type UpdateCallback = () => void;

export interface GalleryItem {
  id: string;
  createMesh(sceneWrapper: SceneWrapper): Object3D;
  onClick?: () => void;

  maximumWidth?: number;
  maximumHeight?: number;

  preferredWidth?: number;
  preferredHeight?: number;

  summary?: string;
  shortSummary?: string;
  summaryIconMap?: IconMap;
  summaryRenderingOptions?: RichTextRenderOptionsParameters;
  shortSummaryRenderingOptions?: RichTextRenderOptionsParameters;

  /**
   * This takes a callback that gets updated any time the gallery item needs to be refreshed (new texture or mesh or whatnot).
   * It returns a callback that can be invoked to unsubscribe this callback
   */
  registerUpdateHandler(cb: UpdateCallback): UpdateCallback;
}

export interface GalleryItemSource {
  backingObject?: any;
  get items(): GalleryItem[];

  /**
   * This takes a callback that gets updated any time the gallery item needs to be refreshed (new texture or mesh or whatnot).
   * It returns a callback that can be invoked to unsubscribe this callback
   */
  registerUpdateHandler(cb: UpdateCallback): UpdateCallback;
  close(): void;

  /** The inline strip's height. A source that has one can show inline as well as full screen. */
  inlineGallerySize?: number;

  /**
   * @internal Where the player left this source's gallery, so moving it between inline and full screen keeps
   * their place. Written and read by the gallery viewer.
   */
  scrollAnchor?: GalleryScrollAnchor;

  /**
   * @internal Set when the player moves this gallery from full screen to inline: its items drop into the strip
   * from above, the way they went. The inline strip uses it once.
   */
  enterFrom?: "above" | "below";

  /**
   * Opt-in (see `ToggleGalleryButton.holdOnCloseMs`): how long the inline strip keeps this
   * source's items and height after the source is closed, waiting for the next one.
   */
  inlineHoldOnCloseMs?: number;
}

/**
 * A gallery's place: the item it was scrolled to. "start" puts the item first on screen (a scroll position);
 * "center" puts it in the middle (an item the player pressed or swiped on).
 */
export interface GalleryScrollAnchor {
  id: string;
  align: "start" | "center";
}

export interface GallerySizeConfig {
  w: number;
  h: number;
  itemWidth: number;
  itemHeight: number;
  itemSpacing: number;
  zFactor: number;
}

export type SummaryMode = "full" | "partial" | "none";
