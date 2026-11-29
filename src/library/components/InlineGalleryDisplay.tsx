import React, { useCallback, useEffect, useState, useRef } from "react";
import { Box, IconButton } from "@mui/material";
import { useEventChannelState } from "../hooks/useEventChannelState";
import { useModalState } from "../hooks/useModalState";
import { GalleryItem, GalleryViewer } from "./GalleryViewer";
import useSize from "@react-hook/size";
import { useAnimationSpeedMultiplier, useOptionalClientPrompts } from "../hooks/useTimeController";
import { EventChannel } from "../utilities/EventChannel";
import { Prompt } from "../game/Prompt";
import { useGameTheme } from "../hooks/useGameTheme";
import { ScreenshotMonitor } from "@mui/icons-material";
import { DEFAULT_INLINE_GALLERY_SIZE } from "../game/GalleryMode";

const DELAY = 300;
export function InlineGalleryDisplay() {
  const theme = useGameTheme();
  const animationSpeedMultiplier = useAnimationSpeedMultiplier();
  const ref = useRef(null);
  const [width, height] = useSize(ref);
  const modalState = useModalState();
  const [items, setItems] = useState<GalleryItem[] | undefined>(undefined);
  // a gallery that came down from full screen drops into the strip; anything else rises into it
  const [enterFrom, setEnterFrom] = useState<"above" | "below">("below");
  const [inlineSource] = useEventChannelState(modalState.inlineGallerySource);
  const [fullSource] = useEventChannelState(modalState.gallerySource);
  const inlineGallerySize = inlineSource ? (inlineSource.inlineGallerySize ?? DEFAULT_INLINE_GALLERY_SIZE) : 0;
  const [displaySize, setDisplaySize] = useState(0);
  // A closed source that opted in to holdOnCloseMs leaves its items and height up for a while,
  // so a gallery that opens right after swaps in place instead of animating out and back.
  const lastSource = useRef<{ size: number; holdMs: number } | undefined>(undefined);
  const [heldSize, setHeldSize] = useState<number | undefined>(undefined);
  const shownSize = inlineGallerySize || heldSize || 0;
  const clientPrompts = useOptionalClientPrompts();
  const [noPrompts] = useState(() => new EventChannel<Prompt | undefined>(undefined));
  const [prompt] = useEventChannelState(clientPrompts?.currentPrompt ?? noPrompts);

  // Swipe up or long press: the same gallery, full screen, where the player was. The corner button reports
  // itself to tutorials; the gestures report as that button.
  const toFullscreen = useCallback(
    (gesture: boolean) => {
      if (!inlineSource) return;
      if (gesture) modalState.reportUiUse("gallery:toFullscreen");
      modalState.switchGallery(inlineSource, "fullscreen");
    },
    [inlineSource, modalState],
  );
  const onGesture = useCallback(() => toFullscreen(true), [toFullscreen]);
  // Swipe down: hide it. That lasts for this gallery only; the next one opens inline again.
  const hide = useCallback(() => {
    if (inlineSource) modalState.closeGallery(inlineSource);
  }, [inlineSource, modalState]);
  // While swiping up, the full-screen gallery follows the finger in over the strip
  const onSwipeProgress = useCallback(
    (direction: "up" | "down", progress: number | undefined) => {
      if (direction !== "up" || !inlineSource) return;
      modalState.galleryPeek.value = progress === undefined ? undefined : { source: inlineSource, progress };
    },
    [inlineSource, modalState],
  );

  useEffect(() => {
    if (inlineSource) {
      lastSource.current = { size: inlineGallerySize, holdMs: inlineSource.inlineHoldOnCloseMs ?? 0 };
      setHeldSize(undefined);
      setEnterFrom(inlineSource.enterFrom ?? "below");
      inlineSource.enterFrom = undefined;
      setItems(inlineSource.items);
      const unSub = inlineSource.registerUpdateHandler(() => {
        setItems(inlineSource.items);
      });
      return () => {
        inlineSource.close();
        unSub();
      };
    }
    const last = lastSource.current;
    lastSource.current = undefined;
    // (never under a full-screen gallery: only one display shows at a time)
    if (last && last.holdMs > 0 && !modalState.gallerySource.value) {
      setHeldSize(last.size);
      const to = setTimeout(() => {
        setHeldSize(undefined);
        setItems(undefined);
      }, last.holdMs);
      return () => clearTimeout(to);
    }
    setItems(undefined);
  }, [inlineSource, setItems, inlineGallerySize, modalState]);

  // The hold only bridges a wait for the next prompt: a prompt showing with no inline gallery
  // (or the gallery toggled shut on the same prompt) ends it at once, and so does a full-screen gallery opening.
  useEffect(() => {
    if ((prompt || fullSource) && !inlineSource) {
      setHeldSize(undefined);
      setItems(undefined);
    }
  }, [prompt, fullSource, inlineSource, setItems]);

  useEffect(() => {
    if (items && items.length > 0 && shownSize > 0) {
      setDisplaySize(shownSize);
    } else {
      const to = setTimeout(() => {
        setDisplaySize(0);
      }, 250);
      return () => clearTimeout(to);
    }
  }, [shownSize, items, setDisplaySize]);

  return (
    <Box
      sx={{
        position: "relative",
        background: theme.inlineGalleryBackgroundColor,
        height: `${displaySize}px`,
        overflow: "hidden",
      }}
      ref={ref}
    >
      {
        <>
          {inlineSource && (
          <IconButton
            data-tutorial-target="gallery:toFullscreen"
            sx={{
              backgroundColor: theme.inlineGalleryButtonBackgroundColor,
              position: "absolute",
              bottom: 4,
              right: 4,
              zIndex: 2,
            }}
            size="small"
            onClick={() => toFullscreen(false)}
          >
            <ScreenshotMonitor sx={{ color: theme.inlineGalleryButtonForegroundColor }} />
          </IconButton>
          )}

          <GalleryViewer
            kind="inline"
            tutorialTarget="gallery:inline"
            zFactor={0}
            onClose={() => {}}
            onLongPress={inlineSource ? onGesture : undefined}
            onSwipeUp={inlineSource ? onGesture : undefined}
            onSwipeDown={inlineSource ? hide : undefined}
            onSwipeProgress={onSwipeProgress}
            enterFrom={enterFrom}
            anchor={inlineSource}
            fov={5}
            items={items ?? []}
            tweenDuration={DELAY * animationSpeedMultiplier * 0.8}
            galleryItemWidth={theme.galleryItemWidth}
            galleryItemHeight={theme.galleryItemHeight}
            itemSpacing={theme.galleryItemSpacing}
            showSummary={"partial"}
            w={width}
            h={height}
          />
        </>
      }
    </Box>
  );
}
