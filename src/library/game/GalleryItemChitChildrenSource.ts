import { GalleryItem, GalleryItemSource } from "../components/GalleryViewer";
import { chitsToGalleryItems } from "../utilities/GalleryItemConversion";
import { Chit } from "./Chit";

export class GalleryItemChitChildrenSource implements GalleryItemSource {
  /** Listening to the container while some display shows this source */
  private unSub?: () => void;

  public inlineGallerySize?: number | undefined = undefined;
  public inlineHoldOnCloseMs?: number | undefined = undefined;

  constructor(public backingObject: Chit) {}

  /**
   * A display stopped showing this source. The same source can move straight to the other display (inline to
   * full screen), and the two may swap in either order, so this only stops listening once no display is left.
   */
  close() {
    if (this.cbs.length === 0) this.stopListening();
  }

  private stopListening() {
    this.unSub?.();
    this.unSub = undefined;
  }

  get items(): GalleryItem[] {
    const children = this.backingObject.children.concat();
    children.sort((a, b) => {
      if (a.parentOutlet !== b.parentOutlet) {
        return (a.parentOutlet ?? "").localeCompare(b.parentOutlet ?? "");
      }
      if (a.parentOutletIndex !== b.parentOutletIndex) {
        return (a.parentOutletIndex ?? 0) - (b.parentOutletIndex ?? 0);
      }
      return a.createdOrder - b.createdOrder;
    });
    return chitsToGalleryItems(children);
  }

  private cbs: (() => void)[] = [];
  registerUpdateHandler(cb: () => void): () => void {
    this.cbs.push(cb);
    this.unSub ??= this.backingObject.onChange("deserialized", () => {
      this.cbs.forEach((cb) => cb());
    });
    return () => {
      this.cbs = this.cbs.filter((c) => c !== cb);
      if (this.cbs.length === 0) this.stopListening();
    };
  }
}
