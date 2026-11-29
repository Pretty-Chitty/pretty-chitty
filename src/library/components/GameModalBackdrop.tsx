import React, { ReactNode, Ref, useEffect, useState } from "react";
import { Box } from "@mui/material";
import { ZINDEX_GALLERY_INVISIBLE, ZINDEX_GALLERY_VISIBLE } from "../utilities/zIndex";
import { useAnimationSpeedMultiplier } from "../hooks/useTimeController";
import { useGameTheme } from "../hooks/useGameTheme";

const DELAY = 300;

interface GameModalBackdropProps {
  visible: boolean;
  children: ReactNode;
  persist?: boolean;
  opacity?: number;
  /**
   * The element that draws the dimmed background. A gesture can set its `style.opacity` (and `transition`) to fade
   * the background with the finger; clearing them hands it back to `visible`.
   */
  backgroundRef?: Ref<HTMLDivElement>;
}

export function GameModalBackdrop({ opacity, visible, children, persist = false, backgroundRef }: GameModalBackdropProps) {
  const theme = useGameTheme();
  const animationSpeedMultiplier = useAnimationSpeedMultiplier();
  const [visibleDelayed, setVisibleDelayed] = useState(false);

  useEffect(() => {
    if (visible) {
      setVisibleDelayed(true);
    } else {
      const to = setTimeout(() => setVisibleDelayed(false), DELAY * animationSpeedMultiplier);
      return () => clearTimeout(to);
    }
  }, [visible, animationSpeedMultiplier]);

  return (
    <Box
      sx={{
        position: "absolute",
        opacity: opacity,
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: visibleDelayed ? ZINDEX_GALLERY_VISIBLE : ZINDEX_GALLERY_INVISIBLE,
      }}
    >
      {/* behind the content (this box's zIndex makes it a stacking context, so -1 stays inside it) */}
      <Box
        ref={backgroundRef}
        sx={{
          position: "absolute",
          inset: 0,
          zIndex: -1,
          background: theme.dialogBackgroundColor,
          opacity: visible ? 1 : 0,
          transition: `opacity linear ${(DELAY / 1000) * animationSpeedMultiplier}s`,
        }}
      />
      {(visibleDelayed || persist) && children}
    </Box>
  );
}
