import Hammer from "@egjs/hammerjs";

/*
 * Hammer, hardened against getting stuck.
 *
 * Hammer (2.0.x, no longer maintained) keeps a list of the pointers that are down. It takes a pointer off the list
 * only after every handler for that pointer's pointerup has run, so one handler that throws at the end of a gesture
 * (a `pan` / `panend` handler dropping a dragged chit, say) leaves the pointer on the list for good. From then on every
 * touch looks like a second finger: taps and pans are never recognized again, and only a reload fixes it. (A mouse
 * mostly recovers, as it always has the same pointer id; touches get a new id each time.)
 *
 * So every manager made here:
 *  - runs each handler inside a try/catch. The error is still reported (see `reportGestureError`), and the other
 *    handlers, and Hammer, carry on.
 *  - still takes a pointer off the list if anything inside Hammer's own input handling throws.
 *  - when a gesture starts, cancels any pointer left on the list that can't still be down: one we saw lift, or any
 *    left over when the first finger of a new touch lands. It is cancelled through Hammer, so its recognizers wind
 *    down and our `pancancel` / `pinchcancel` handlers tidy up.
 *  - cancels every pointer when the page is hidden, as the lift may never arrive.
 */

/** Reports an error from a gesture handler (as an uncaught error, so error tracking sees it) without throwing it */
export function reportGestureError(error: unknown) {
  try {
    if (typeof globalThis.reportError === "function") {
      globalThis.reportError(error);
      return;
    }
  } catch {
    // fall through
  }
  setTimeout(() => {
    throw error;
  });
}

/** Runs `fn`, reporting anything it throws instead of throwing it */
export function guardGesture<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void {
  return (...args: A) => {
    try {
      fn(...args);
    } catch (e) {
      reportGestureError(e);
    }
  };
}

/** What Hammer keeps for a pointer that is down (the last PointerEvent it saw for it) */
interface StoredPointer {
  pointerId: number;
  pointerType: string;
  isPrimary?: boolean;
  timeStamp: number;
  clientX: number;
  clientY: number;
}

/** The parts of Hammer's (internal) PointerEventInput used here */
interface HammerPointerInput {
  store?: StoredPointer[];
  handler: (ev: Event) => void;
}

const key = (type: string, id: number) => `${type}:${id}`;

function normalizedType(ev: Event) {
  return ev.type.toLowerCase().replace("ms", "");
}

/** A pointercancel for a stored pointer, to feed to Hammer as if the browser had sent it */
function cancelEventFor(p: StoredPointer): Event {
  const init = {
    pointerId: p.pointerId,
    pointerType: p.pointerType,
    isPrimary: !!p.isPrimary,
    clientX: p.clientX,
    clientY: p.clientY,
  };
  try {
    return new PointerEvent("pointercancel", init);
  } catch {
    return Object.assign(new Event("pointercancel"), init, { button: 0, pageX: p.clientX, pageY: p.clientY });
  }
}

/** `new Hammer.Manager(el)`, hardened as described at the top of this file */
export function createGestureManager(el: HTMLElement, options?: HammerOptions): HammerManager {
  const manager = new Hammer.Manager(el, options);

  // every handler guarded (keeping `off` working with the handler it was given)
  const guarded = new WeakMap<HammerListener, HammerListener>();
  const guardedFor = (fn: HammerListener) => {
    let g = guarded.get(fn);
    if (!g) {
      g = guardGesture(fn);
      guarded.set(fn, g);
    }
    return g;
  };
  const on = manager.on.bind(manager);
  const off = manager.off.bind(manager);
  manager.on = (events: string, handler: HammerListener) => on(events, guardedFor(handler));
  manager.off = (events: string, handler?: HammerListener) =>
    off(events, handler ? (guarded.get(handler) ?? handler) : undefined);

  const input = (manager as unknown as { input?: HammerPointerInput }).input;
  if (!input || typeof input.handler !== "function") return manager;

  const forget = (type: string, id: number) => {
    const store = input.store;
    if (!store) return;
    const i = store.findIndex((p) => p.pointerId === id && p.pointerType === type);
    if (i >= 0) store.splice(i, 1);
  };

  // Hammer's own input handling: if it throws, still do what it would have done next for a lift
  const handle = input.handler.bind(input);
  input.handler = (ev: Event) => {
    try {
      handle(ev);
    } catch (e) {
      reportGestureError(e);
      const type = normalizedType(ev);
      if ((type === "pointerup" || type === "pointercancel") && ev instanceof Event && "pointerId" in ev) {
        const pe = ev as PointerEvent;
        forget(pe.pointerType, pe.pointerId);
      }
    }
  };

  const cancel = (stale: StoredPointer[]) => {
    for (const p of stale) {
      input.handler(cancelEventFor(p));
      forget(p.pointerType, p.pointerId); // in case Hammer didn't
    }
  };

  // When each pointer last lifted (seen before Hammer sees it)
  const liftedAt = new Map<string, number>();
  const onLift = (ev: PointerEvent) => liftedAt.set(key(ev.pointerType, ev.pointerId), ev.timeStamp);
  const onDown = (ev: PointerEvent) => {
    try {
      const store = input.store;
      if (store?.length) {
        const stale = store.filter(
          (p) =>
            // the same pointer can't go down twice
            (p.pointerId === ev.pointerId && p.pointerType === ev.pointerType) ||
            // the first finger (or the mouse) going down means no other of its kind is down
            (ev.isPrimary && p.pointerType === ev.pointerType) ||
            // it lifted after Hammer last heard from it
            (liftedAt.get(key(p.pointerType, p.pointerId)) ?? -Infinity) >= p.timeStamp,
        );
        if (stale.length) cancel(stale);
      }
      liftedAt.clear();
    } catch (e) {
      reportGestureError(e);
    }
  };
  const onHidden = () => {
    if (document.visibilityState !== "hidden") return;
    try {
      if (input.store?.length) cancel([...input.store]);
    } catch (e) {
      reportGestureError(e);
    }
  };

  // Capture on the window: these run before Hammer hears of the event
  const win = el.ownerDocument?.defaultView ?? window;
  win.addEventListener("pointerdown", onDown, true);
  win.addEventListener("pointerup", onLift, true);
  win.addEventListener("pointercancel", onLift, true);
  win.document.addEventListener("visibilitychange", onHidden);

  const destroy = manager.destroy.bind(manager);
  manager.destroy = () => {
    win.removeEventListener("pointerdown", onDown, true);
    win.removeEventListener("pointerup", onLift, true);
    win.removeEventListener("pointercancel", onLift, true);
    win.document.removeEventListener("visibilitychange", onHidden);
    destroy();
  };

  return manager;
}
