import { describe, expect, it } from "vitest";
import { ModalState } from "./ModalState";
import { GalleryItemRawSource } from "./GalleryItemRawSource";
import { galleryMode } from "./GalleryMode";

function source(name: string, inline = true) {
  const s = new GalleryItemRawSource([]);
  (s as unknown as { name: string }).name = name;
  if (inline) s.inlineGallerySize = 125;
  return s;
}

function shown(m: ModalState) {
  return { full: m.gallerySource.value, inline: m.inlineGallerySource.value };
}

describe("ModalState galleries", () => {
  it("never has both displays open", () => {
    galleryMode.value = "inline";
    const m = new ModalState();
    const a = source("a");
    const details = source("details", false);
    m.openGallery(a);
    m.openGallery(details);
    expect(shown(m)).toEqual({ full: details, inline: undefined });
    m.openGallery(a);
    expect(shown(m)).toEqual({ full: undefined, inline: a });
  });

  it("a prompt's strip opening (button or automatically) closes long-press details", () => {
    galleryMode.value = "inline";
    const m = new ModalState();
    const prompt = source("prompt");
    const details = source("details", false);
    // strip hidden, details open, then the strip comes back
    m.openGallery(details, "fullscreen");
    m.openGallery(prompt);
    expect(shown(m)).toEqual({ full: undefined, inline: prompt });
  });

  it("brings a covered strip back when the details over it close", () => {
    galleryMode.value = "inline";
    const m = new ModalState();
    const prompt = source("prompt");
    const details = source("details", false);
    m.openGallery(prompt);
    m.openGallery(details, "fullscreen");
    expect(shown(m)).toEqual({ full: details, inline: undefined });
    m.closeGallery(details);
    expect(shown(m)).toEqual({ full: undefined, inline: prompt });
  });

  it("does not bring back a strip its owner closed while it was covered", () => {
    galleryMode.value = "inline";
    const m = new ModalState();
    const prompt = source("prompt");
    const details = source("details", false);
    m.openGallery(prompt);
    m.openGallery(details, "fullscreen");
    m.closeGallery(prompt); // the prompt ended
    m.gallerySource.value = undefined; // details dismissed
    expect(shown(m)).toEqual({ full: undefined, inline: undefined });
  });

  it("moves a gallery between displays without leaving it in both", () => {
    galleryMode.value = "inline";
    const m = new ModalState();
    const a = source("a");
    m.openGallery(a);
    m.switchGallery(a, "fullscreen");
    expect(shown(m)).toEqual({ full: a, inline: undefined });
    expect(galleryMode.value).toBe("fullscreen");
    m.switchGallery(a, "inline");
    expect(shown(m)).toEqual({ full: undefined, inline: a });
    // closing a gallery that was moved does not bring anything back
    m.switchGallery(a, "fullscreen");
    m.closeGallery(a);
    expect(shown(m)).toEqual({ full: undefined, inline: undefined });
    galleryMode.value = "inline";
  });

  it("opens in the last mode the player switched to", () => {
    const m = new ModalState();
    galleryMode.value = "fullscreen";
    const a = source("a");
    m.openGallery(a);
    expect(shown(m)).toEqual({ full: a, inline: undefined });
    galleryMode.value = "inline";
  });
});
