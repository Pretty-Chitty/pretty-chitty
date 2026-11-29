import React, { useCallback, useEffect, useState, useRef } from "react";
import { Box, IconButton } from "@mui/material";
import { useEventChannelState } from "../hooks/useEventChannelState";
import { useModalState } from "../hooks/useModalState";
import { GalleryItem, GalleryItemSource, GalleryViewer } from "./GalleryViewer";
import useSize from "@react-hook/size";
import { useAnimationSpeedMultiplier } from "../hooks/useTimeController";
import { useGameTheme } from "../hooks/useGameTheme";
import { GameModalBackdrop } from "./GameModalBackdrop";
import { BrandingWatermark } from "@mui/icons-material";

const DELAY = 300;
/** How long the gallery takes to finish coming in (or go back) once a swipe is let go */
const SETTLE_MS = 220;

/**
 * Where the full-screen gallery sits when `p` of the way in (0 hidden, 1 open): it rises from the lower half of
 * the screen. `undefined` hands the element back to its stylesheet.
 */
function setSlide(el: HTMLElement | null, p: number | undefined, height: number, animate: boolean) {
  if (!el) return;
  el.style.transition = animate ? `transform ${SETTLE_MS}ms ease-out, opacity ${SETTLE_MS}ms ease-out` : "none";
  el.style.transform = p === undefined ? "" : `translateY(${(1 - p) * height * 0.5}px)`;
  el.style.opacity = p === undefined ? "" : `${Math.min(1, p * 2.5)}`;
}

/** How dim the backdrop is (0 to 1); `undefined` hands it back to the backdrop */
function setFade(el: HTMLElement | null, p: number | undefined, animate: boolean) {
  if (!el) return;
  el.style.transition = animate ? `opacity ${SETTLE_MS}ms ease-out` : "none";
  el.style.opacity = p === undefined ? "" : `${p}`;
}

export function FullScreenGalleryDisplay() {
  const theme = useGameTheme();
  const animationSpeedMultiplier = useAnimationSpeedMultiplier();
  const ref = useRef(null);
  const [width, height] = useSize(ref);
  const heightRef = useRef(height);
  heightRef.current = height;
  const modalState = useModalState();
  const [items, setItems] = useState<GalleryItem[] | undefined>(undefined);
  const [source] = useEventChannelState(modalState.gallerySource);
  // A swipe up on the inline strip brings this gallery in with the finger before it is open (see GalleryPeek)
  const [peekSource, setPeekSource] = useState<GalleryItemSource | undefined>(undefined);
  const shown = source ?? peekSource;
  const canInline = !!shown?.inlineGallerySize;

  const hasItems = items && items?.length > 0;

  const backgroundEl = useRef<HTMLDivElement | null>(null);
  const layerEl = useRef<HTMLDivElement | null>(null);
  const buttonEl = useRef<HTMLButtonElement | null>(null);
  /** How far in a swipe up has brought the gallery, while one is under way */
  const peekProgress = useRef<number | undefined>(undefined);
  /** The gallery opened some other way, and should rise in once its layer is on screen */
  const enterPending = useRef(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const enter = useCallback(() => {
    const el = layerEl.current;
    if (!el) return;
    enterPending.current = false;
    setSlide(el, 0.8, heightRef.current, false);
    void el.offsetHeight; // start from there
    setSlide(el, 1, heightRef.current, true);
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => setSlide(layerEl.current, undefined, 0, false), SETTLE_MS);
  }, []);

  // The layer exists only while the backdrop shows: catch up with the swipe (or the opening) when it appears
  const layerRef = useCallback(
    (el: HTMLDivElement | null) => {
      layerEl.current = el;
      if (!el) return;
      if (peekProgress.current !== undefined) setSlide(el, peekProgress.current, heightRef.current, false);
      else if (enterPending.current) enter();
    },
    [enter],
  );

  useEffect(() => {
    let peeking: GalleryItemSource | undefined;
    return modalState.galleryPeek.on((peek) => {
      clearTimeout(settleTimer.current);
      if (peek) {
        peeking = peek.source;
        peekProgress.current = peek.progress;
        setPeekSource(peek.source);
        setFade(backgroundEl.current, peek.progress, false);
        setSlide(layerEl.current, peek.progress, heightRef.current, false);
      } else if (peeking) {
        // let go: finish coming in if the swipe opened the gallery, else sink back
        const committed = modalState.gallerySource.value === peeking;
        peeking = undefined;
        peekProgress.current = undefined;
        setFade(backgroundEl.current, committed ? 1 : 0, true);
        setSlide(layerEl.current, committed ? 1 : 0, heightRef.current, true);
        setPeekSource(undefined);
        settleTimer.current = setTimeout(() => {
          setFade(backgroundEl.current, undefined, false);
          // a gallery that sank back stays down until its layer goes; the next opening resets it
          if (committed) setSlide(layerEl.current, undefined, 0, false);
        }, SETTLE_MS);
      }
    }, false);
  }, [modalState]);

  // Opened without a swipe (a button, a long press, a prompt): rise in
  const prevShown = useRef<GalleryItemSource | undefined>(undefined);
  useEffect(() => {
    if (shown && !prevShown.current && peekProgress.current === undefined) {
      if (layerEl.current) enter();
      else enterPending.current = true;
    }
    prevShown.current = shown;
  }, [shown, enter]);

  const close = useCallback(() => {
    if (source) modalState.closeGallery(source);
  }, [source, modalState]);
  // The same gallery, inline, where the player was. The corner button reports itself to tutorials; a swipe
  // reports as that button.
  const toInline = useCallback(
    (gesture: boolean) => {
      if (!source) return;
      if (gesture) modalState.reportUiUse("gallery:toInline");
      modalState.switchGallery(source, "inline");
    },
    [source, modalState],
  );
  // Swipe down: one step smaller. Inline if this gallery can be, closed if not (long-press details).
  const onSwipeDown = useCallback(() => (canInline ? toInline(true) : close()), [canInline, toInline, close]);
  // The backdrop lifts with the finger, uncovering the board underneath
  const onSwipeProgress = useCallback(
    (direction: "up" | "down", progress: number | undefined, committed: boolean) => {
      if (direction !== "down") return;
      clearTimeout(settleTimer.current);
      if (progress !== undefined) {
        setFade(backgroundEl.current, 1 - progress, false);
        if (buttonEl.current) buttonEl.current.style.opacity = `${1 - progress}`;
        return;
      }
      setFade(backgroundEl.current, committed ? 0 : 1, true);
      settleTimer.current = setTimeout(() => {
        setFade(backgroundEl.current, undefined, false);
        if (buttonEl.current) buttonEl.current.style.opacity = "";
      }, SETTLE_MS);
    },
    [],
  );

  useEffect(() => {
    if (shown) {
      setItems(shown.items);
      const unSub = shown.registerUpdateHandler(() => {
        setItems(shown.items);
      });
      return () => {
        shown.close();
        unSub();
      };
    } else {
      setItems(undefined);
    }
  }, [shown, setItems]);

  useEffect(() => () => clearTimeout(settleTimer.current), []);

  return (
    // This has to be outside of the modal backdrop so we can get the size correctly. It clips the gallery while a
    // swipe brings it in from below, so it never covers the prompt bar.
    <Box ref={ref} sx={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, overflow: "hidden" }}>
      <GameModalBackdrop visible={!!hasItems} backgroundRef={backgroundEl}>
        <Box ref={layerRef} sx={{ position: "absolute", inset: 0 }}>
          {canInline && (
            <IconButton
              ref={buttonEl}
              data-tutorial-target="gallery:toInline"
              sx={{
                backgroundColor: theme.inlineGalleryButtonBackgroundColor,
                position: "absolute",
                bottom: 4,
                right: 4,
                zIndex: 2,
              }}
              size="small"
              onClick={() => toInline(false)}
            >
              <BrandingWatermark sx={{ color: theme.inlineGalleryButtonForegroundColor }} />
            </IconButton>
          )}
          <GalleryViewer
            kind="fullscreen"
            tutorialTarget="gallery:fullscreen"
            dismissGestures
            onClose={close}
            onSwipeDown={onSwipeDown}
            onSwipeProgress={onSwipeProgress}
            anchor={shown}
            fov={10}
            items={items ?? []}
            tweenDuration={DELAY * animationSpeedMultiplier * 0.8}
            galleryItemWidth={theme.galleryItemWidth}
            galleryItemHeight={theme.galleryItemHeight}
            itemSpacing={theme.galleryItemSpacing}
            showSummary="full"
            w={width}
            h={height}
          />
        </Box>
      </GameModalBackdrop>
    </Box>
  );
}
