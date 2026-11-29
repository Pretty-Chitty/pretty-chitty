import React, { useCallback, useEffect, useRef, useState } from "react";
import { Box, Stack } from "@mui/material";
import { Chit } from "../../game/Chit";
import { useGameTheme } from "../../hooks/useGameTheme";
import {
  useAnimationSpeedMultiplier,
  useClientPrompts,
  useTimeController,
  useTimeState,
} from "../../hooks/useTimeController";
import { usePanelStates } from "../../hooks/usePanelStates";
import { RootChitRenderInstance } from "../../rendering/RootChitRenderInstance";
import { useEventChannelState } from "../../hooks/useEventChannelState";
import { panelTransition } from "./util";
import { PanelTabStack, TAB_HEIGHT } from "./PanelTabStack";
import { usePanelPositioning } from "../../hooks/usePanelPositioning";
import { useSmartDebouncedState } from "../../hooks/useSmartDebouncedState";
import { ViewerZoomControls } from "./ViewerZoomControls";
import { usePanelNavigation } from "../../hooks/usePanelNavigation";

const ANIMATION_DURATION = 0.125;

const PANEL_ADJUST_IGNORE_DURATION = 10000;

export function MultiPanel({
  chits,
  x,
  y,
  w,
  h,
  isFocusedPanel = false,
  focusedPanel,
  setFocusedPanel,
  enabled,
}: {
  chits: Chit[];
  x: number;
  y: number;
  w: number;
  h: number;
  enabled: boolean;
  isFocusedPanel: boolean;
  focusedPanel?: Chit | undefined;
  setFocusedPanel: (chit: Chit | undefined) => void;
}) {
  const theme = useGameTheme();
  const panelSpacing = theme.getPanelSpacing();
  const refContainer = useRef(null);
  const timeState = useTimeState();
  const { registerPosition } = usePanelPositioning();

  const timeController = useTimeController();
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const [_targetClock, setTargetClock] = useEventChannelState(timeState.targetClock);
  const [maxClock] = useEventChannelState(timeController.maxClock);
  const [live] = useEventChannelState(timeState.live);

  const timeMultiplier = useAnimationSpeedMultiplier();

  const [ignoreChangesBefore, setIgnoreChangesBefore] = useState(0);
  const clientPrompt = useClientPrompts();
  const [prompt] = useEventChannelState(clientPrompt.currentPrompt);

  const [isSliding, setIsSliding] = useState(false);
  const [isLoading] = useEventChannelState(timeState.isLoading);
  const [selectedIndex, setSelectedIndex] = useSmartDebouncedState(
    focusedPanel ? Math.max(0, chits.indexOf(focusedPanel)) : 0,
    {
      interval: 250,
    },
  );

  // Create a stable string of chit IDs for dependency tracking
  const chitIdsString = chits.map((c) => c.id).join("-");
  const chitsLength = chits.length;

  const rootRenders = chits.map((c) =>
    c.renderInstance instanceof RootChitRenderInstance ? c.renderInstance : undefined,
  );
  const panelStates = usePanelStates(rootRenders);

  const effectiveTabHeight = rootRenders.length > 1 ? TAB_HEIGHT : 0;

  /** The player picked a panel to look at: skip any playback catch-up to the latest state and hold it there */
  const jumpToPlayerChoice = useCallback(() => {
    if (live) {
      setTargetClock(maxClock.clock);
    }
    if (!prompt) {
      setIgnoreChangesBefore(Date.now() + PANEL_ADJUST_IGNORE_DURATION);
    }
    timeState.killAnimations();
  }, [prompt, live, maxClock, setTargetClock, timeState]);

  const manuallyChangeSelectedIndex = useCallback(
    (index: number) => {
      if (index !== selectedIndex) {
        setSelectedIndex(index);
        jumpToPlayerChoice();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedIndex, setSelectedIndex, jumpToPlayerChoice, chitIdsString],
  );

  useEffect(() => {
    if (ignoreChangesBefore) {
      const to = setTimeout(() => {
        setIgnoreChangesBefore(0);
        rootRenders.forEach((chit) => chit && chit.resetMarks());
      }, ignoreChangesBefore - Date.now());
      return () => clearTimeout(to);
    }
  }, [ignoreChangesBefore, rootRenders]);

  useEffect(() => {
    if (isFocusedPanel) {
      const focusedPanelIndex = chits.findIndex((c) => c === focusedPanel);
      if (focusedPanelIndex >= 0) {
        // Zooming into a panel is choosing it, like clicking its tab. The index usually already matches
        // (it starts at the focused panel), so the jump has to happen here rather than through the tab change
        manuallyChangeSelectedIndex(focusedPanelIndex);
        jumpToPlayerChoice();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFocusedPanel, enabled]);

  const effectiveSelectedIndex = selectedIndex >= chitsLength ? 0 : selectedIndex;

  useEffect(() => {
    if (isFocusedPanel && enabled) {
      setFocusedPanel(chits[effectiveSelectedIndex]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFocusedPanel, enabled, effectiveSelectedIndex, chitIdsString, setFocusedPanel]);

  const leavingIndex = panelStates.findIndex((p) => p.state === "leaving");
  const enteringIndex = panelStates.findIndex((p) => p.state === "entering");
  const pendingIndex = panelStates.findIndex((p) => p.state === "pending");

  const ignoringChanges = ignoreChangesBefore > Date.now();

  if (!isLoading && !ignoringChanges) {
    if (leavingIndex >= 0) {
      if (panelStates[effectiveSelectedIndex].state !== "leaving") {
        // if our current panel is entering... obviously stay there
        setSelectedIndex(leavingIndex);
      }
    } else if (enteringIndex >= 0) {
      if (panelStates[effectiveSelectedIndex].state !== "entering") {
        // if our current panel is entering... obviously stay there
        setSelectedIndex(enteringIndex);
      }
    } else if (pendingIndex >= 0) {
      if (panelStates[effectiveSelectedIndex].state !== "pending") {
        // if our current panel is pending... obviously stay there
        setSelectedIndex(pendingIndex);
      }
    }
  }

  if (ignoringChanges) {
    rootRenders.forEach((chit) => chit && chit.resetMarks());
  }

  useEffect(() => {
    setIsSliding(true);
    const to = setTimeout(
      () => {
        setIsSliding(false);
      },
      ANIMATION_DURATION * 1000 * timeMultiplier,
    );
    return () => clearTimeout(to);
  }, [selectedIndex, timeState, timeMultiplier]);

  const key = `panel--${chitIdsString}`;
  const isAnimating = ignoringChanges ? false : Math.max(leavingIndex, enteringIndex, pendingIndex) >= 0;
  useEffect(() => {
    timeState.setAnimationState(key, isAnimating);
    if (isAnimating) {
      return () => timeState.setAnimationState(key, false);
    }
  }, [timeMultiplier, key, isAnimating, timeState]);

  const panCallback = useCallback(
    (direction: "left" | "right") => {
      if (direction === "left") {
        manuallyChangeSelectedIndex((chitsLength + selectedIndex - 1) % chitsLength);
      } else {
        manuallyChangeSelectedIndex((chitsLength + selectedIndex + 1) % chitsLength);
      }
    },
    [selectedIndex, chitsLength, manuallyChangeSelectedIndex],
  );

  // Register positions for all chits in this MultiPanel
  useEffect(() => {
    if (!enabled) {
      return;
    }

    chits.forEach((chit, index) => {
      const transition = isLoading ? null : panelTransition(theme, timeMultiplier);

      const chitId = chit.id ?? "";
      const isPaused =
        focusedPanel && focusedPanel !== chit
          ? true
          : isLoading || ignoringChanges
            ? false
            : isSliding
              ? true
              : effectiveSelectedIndex !== index;

      registerPosition(chitId, {
        chitId,
        x: x + panelSpacing / 4,
        y: y + panelSpacing / 4,
        w: w - panelSpacing / 2,
        h: h - effectiveTabHeight - panelSpacing / 2,
        paused: isPaused,
        panCallback,
        visible: true,
        front: index === effectiveSelectedIndex,
        transition,
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    chitIdsString,
    effectiveSelectedIndex,
    w,
    h,
    x,
    y,
    enabled,
    isLoading,
    ignoringChanges,
    isSliding,
    focusedPanel,
    registerPosition,
    panelSpacing,
    refContainer,
    panCallback,
    timeMultiplier,
    effectiveTabHeight,
  ]);

  const focusedRoot = focusedPanel?.renderInstance as RootChitRenderInstance;

  // Let the tutorial overlay bring any of our panels to the front
  const navigation = usePanelNavigation();
  const selectRef = useRef(manuallyChangeSelectedIndex);
  selectRef.current = manuallyChangeSelectedIndex;
  useEffect(() => {
    if (!navigation || !enabled) {
      return;
    }
    const unregisters = chits.map((chit, index) =>
      navigation.registerSelector(chit.id ?? "", () => {
        selectRef.current(index);
        // A tutorial asked for this panel: hold it against the automatic "show where something
        // changed" switching for a while, prompt or not
        setIgnoreChangesBefore(Date.now() + PANEL_ADJUST_IGNORE_DURATION);
      }),
    );
    return () => unregisters.forEach((u) => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation, chitIdsString, enabled]);

  return (
    <Stack
      sx={{
        width: `${w}px`,
        height: `${h}px`,
        left: `${x}px`,
        top: `${y}px`,
        position: "absolute",
        zIndex: enabled ? "auto" : -1,
        p: `${panelSpacing / 4}px`,
        transition: panelTransition(theme, timeMultiplier),
      }}
    >
      <Box ref={refContainer} sx={{ width: "100%", flex: 1, position: "relative" }}>
        {isFocusedPanel && (
          <ViewerZoomControls
            onZoomOut={() => {
              setFocusedPanel(undefined);
              focusedRoot?.handleZoom(0, 0, -20, false);
              setTimeout(() => {
                focusedRoot?.handleZoom(0, 0, 0, false);
              }, 100);
            }}
            onZoomIn={() => {
              focusedRoot?.handleZoom(w / 2, h / 2, 20, true);
            }}
            onZoomChange={(delta, totalDelta) => {
              focusedRoot?.handleZoom(w / 2, h / 2, delta, false);
              if (totalDelta < -2 && focusedRoot?.cameraWrapper.zoom <= 1) {
                setFocusedPanel(undefined);
              }
            }}
          />
        )}
      </Box>

      {enabled && chits.length > 1 && (
        <PanelTabStack
          chits={chits}
          selectedIndex={effectiveSelectedIndex}
          onSelectedIndexChange={manuallyChangeSelectedIndex}
        />
      )}
    </Stack>
  );
}
