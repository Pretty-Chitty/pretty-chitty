import { EventChannel } from "../utilities/EventChannel";

export type GalleryMode = "inline" | "fullscreen";

/**
 * How a gallery that can be either inline or full screen opens: the mode the player last switched one to (a
 * swipe, a long press or the corner button). It starts inline on every page load and is never saved, so it
 * carries from one prompt to the next without outliving the visit.
 */
export const galleryMode = new EventChannel<GalleryMode>("inline");

/** The inline strip's height for a gallery that does not ask for one */
export const DEFAULT_INLINE_GALLERY_SIZE = 125;

// The mode used to be saved in localStorage. Drop the old value so a player is not left on full screen by it.
try {
  if (typeof window !== "undefined") window.localStorage?.removeItem("galleryFullScreen");
} catch {
  // storage blocked: nothing to clean up
}
