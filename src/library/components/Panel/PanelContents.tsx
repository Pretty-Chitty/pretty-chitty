import React, { useRef, useState, useEffect, useCallback, createContext, useContext, useMemo } from "react";
import { Box } from "@mui/material";
import useSize from "@react-hook/size";
import { useGameTheme } from "../../hooks/useGameTheme";
import { RootChit } from "../../game/RootChit";
import { usePanelScale } from "../../hooks/useDisplaySettings";
import { usePlayerId } from "../../hooks/usePlayer";
import { SinglePanel } from "./SinglePanel";
import { MultiPanel } from "./MultiPanel";
import { Chit } from "../../game/Chit";
import Hammer from "@egjs/hammerjs";
import { createGestureManager } from "../../utilities/gestureManager";
import { PanelPositioningContext, ViewerPosition } from "../../hooks/usePanelPositioning";
import { ViewerWrapper } from "./ViewerWrapper";
import { PanelNavigation, PanelNavigationContext, usePublishPanelNavigation } from "../../hooks/usePanelNavigation";
import { RootChitRenderInstance } from "../../rendering/RootChitRenderInstance";
import { useModalState } from "../../hooks/useModalState";
import { startExternalDrag } from "./ExternalDrag";

// Types for gesture handling
export interface ViewerGestureHandlers {
  onSingleTap?: (x: number, y: number, isMouse: boolean) => void;
  onDoubleTap?: (x: number, y: number) => void;
  onLongTap?: (x: number, y: number, isMouse: boolean) => void;
  onPanStart?: (x: number, y: number, isMouse: boolean) => void;
  onPan?: (dx: number, dy: number, ev: HammerInput) => void;
  onPanEnd?: () => void;
  onPinchStart?: () => void;
  onPinch?: (scale: number, deltaScale: number, centerX: number, centerY: number) => void;
  onPinchEnd?: () => void;
}

export interface ViewerRegistration {
  id: string;
  getBounds: () => DOMRect | null;
  handlers: ViewerGestureHandlers;
  /** The viewer's renderer, so a drag from outside (the inline gallery) can draw on it. */
  renderInstance?: RootChitRenderInstance;
}

interface GestureContextValue {
  registerViewer: (registration: ViewerRegistration) => () => void;
}

const GestureContext = createContext<GestureContextValue | null>(null);

export function useGestureContext() {
  return useContext(GestureContext);
}

export function PanelContents({
  rootChit,
  scaleWidth,
  scaleHeight,
}: {
  rootChit: RootChit<any>;
  scaleWidth: number;
  scaleHeight: number;
}) {
  const theme = useGameTheme();
  const ref = useRef(null);
  const [width, height] = useSize(ref);
  const [focusedPanel, setFocusedPanel] = useState<Chit | undefined>();
  const scale = usePanelScale();
  const playerId = usePlayerId();
  const layout = rootChit.getFlatLayout(
    width,
    height,
    (scaleWidth / width) * scale,
    (scaleHeight / height) * scale,
    playerId,
  );
  const hasRootChitInLayout = layout.find((item) => item.chit === rootChit) !== undefined;

  // Viewer registration system
  const viewerRegistrationsRef = useRef<Map<string, ViewerRegistration>>(new Map());

  const registerViewer = useCallback((registration: ViewerRegistration) => {
    viewerRegistrationsRef.current.set(registration.id, registration);
    return () => {
      viewerRegistrationsRef.current.delete(registration.id);
    };
  }, []);

  // A drag from the inline gallery lands on the viewer that renders the chit's drop targets.
  const modalState = useModalState();
  useEffect(() => {
    modalState.externalDragHost = {
      begin: (chit, item, clientX, clientY) => {
        if (!chit.onDrag || !chit.dropTargets?.length) return undefined;
        const root = chit.dropTargets.find((t) => t.renderInstance)?.renderInstance?.rootRenderInstance;
        if (!root) return undefined;
        for (const registration of viewerRegistrationsRef.current.values()) {
          if (registration.renderInstance === root && registration.getBounds()) {
            return startExternalDrag(chit, item, { getBounds: registration.getBounds, renderInstance: root }, clientX, clientY);
          }
        }
        return undefined;
      },
    };
    return () => {
      modalState.externalDragHost = undefined;
    };
  }, [modalState]);

  // Panel positioning system
  const positionsRef = useRef<Map<string, ViewerPosition>>(
    new Map([["root", { chitId: "root", x: -40, y: 0, w: 30, h: 30, front: true, visible: true, paused: true }]]),
  );
  const [, forceUpdate] = useState({});

  const registerPosition = useCallback((chitId: string, position: ViewerPosition) => {
    positionsRef.current.set(chitId, position);
    forceUpdate({});
  }, []);

  const unregisterPosition = useCallback((chitId: string) => {
    positionsRef.current.delete(chitId);
    forceUpdate({});
  }, []);

  // Find which viewer contains a point
  const findViewerAtPoint = useCallback((x: number, y: number): ViewerRegistration | null => {
    for (const registration of viewerRegistrationsRef.current.values()) {
      const bounds = registration.getBounds();
      if (bounds && x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom) {
        return registration;
      }
    }
    return null;
  }, []);

  // Setup single HammerJS instance
  useEffect(() => {
    const el = ref.current as unknown as HTMLElement;
    if (!el) {
      return;
    }

    const hammer = createGestureManager(el);

    hammer.add(new Hammer.Tap({ event: "doubletap", taps: 2, interval: 300, threshold: 5, posThreshold: 50 }));
    hammer.add(new Hammer.Tap({ event: "singletap", time: 400 }));
    hammer.add(new Hammer.Pinch({ event: "pinch", threshold: 0.03 }));
    hammer.add(new Hammer.Pan({ event: "pan", direction: Hammer.DIRECTION_ALL }));
    hammer.add(new Hammer.Press({ event: "longtap", time: 600 }));

    hammer.get("singletap").requireFailure("doubletap");
    hammer.get("longtap").recognizeWith("singletap");
    hammer.get("singletap").requireFailure("longtap");

    let activeViewer: ViewerRegistration | null = null;
    let lastDeltaX = 0;
    let lastDeltaY = 0;
    let lastScale = 1;
    let panCancelled = false;
    let pinchCancelled = false;

    // Tap handlers
    hammer.on("longtap", (ev) => {
      const viewer = findViewerAtPoint(ev.center.x, ev.center.y);
      if (viewer?.handlers.onLongTap) {
        const bounds = viewer.getBounds();
        if (bounds) {
          const x = ev.center.x - bounds.left;
          const y = ev.center.y - bounds.top;
          const isMouse = ev.pointerType === "mouse";
          viewer.handlers.onLongTap(x, y, isMouse);
        }
      }
    });

    hammer.on("singletap", (ev) => {
      const viewer = findViewerAtPoint(ev.center.x, ev.center.y);
      if (viewer?.handlers.onSingleTap) {
        const bounds = viewer.getBounds();
        if (bounds) {
          const x = ev.center.x - bounds.left;
          const y = ev.center.y - bounds.top;
          const isMouse = ev.pointerType === "mouse";
          viewer.handlers.onSingleTap(x, y, isMouse);
        }
      }
    });

    hammer.on("doubletap", (ev) => {
      const viewer = findViewerAtPoint(ev.center.x, ev.center.y);
      if (viewer?.handlers.onDoubleTap) {
        const bounds = viewer.getBounds();
        if (bounds) {
          const x = ev.center.x - bounds.left;
          const y = ev.center.y - bounds.top;
          viewer.handlers.onDoubleTap(x, y);
        }
      }
    });

    // Pan handlers
    hammer.on("panstart", (ev) => {
      const startX = ev.center.x - ev.deltaX;
      const startY = ev.center.y - ev.deltaY;
      activeViewer = findViewerAtPoint(startX, startY);
      lastDeltaX = 0;
      lastDeltaY = 0;
      panCancelled = false;
      const bounds = activeViewer?.getBounds();
      if (bounds) {
        const x = startX - bounds.left;
        const y = startY - bounds.top;
        activeViewer!.handlers.onPanStart?.(x, y, ev.pointerType === "mouse");
      }
    });

    hammer.on("pan", (ev) => {
      if (!activeViewer || panCancelled) {
        return;
      }

      const dx = ev.deltaX - lastDeltaX;
      const dy = ev.deltaY - lastDeltaY;

      lastDeltaX = ev.deltaX;
      lastDeltaY = ev.deltaY;

      activeViewer.handlers.onPan?.(dx, dy, ev);
    });

    // A cancelled pan (the browser took the touch over, or a lift was lost: see createGestureManager) ends the same
    // way, so a chit being dragged is let go rather than left hanging. Forget the viewer first, so even a handler that
    // throws leaves nothing behind.
    hammer.on("panend pancancel", () => {
      const viewer = activeViewer;
      activeViewer = null;
      viewer?.handlers.onPanEnd?.();
    });

    // Pinch handlers
    hammer.on("pinchstart", (ev) => {
      activeViewer = findViewerAtPoint(ev.center.x, ev.center.y);
      lastScale = 1;
      pinchCancelled = false;
      activeViewer?.handlers.onPinchStart?.();
    });

    hammer.on("pinch", (ev) => {
      if (!activeViewer || pinchCancelled) {
        return;
      }

      const bounds = activeViewer.getBounds();
      if (bounds) {
        const centerX = ev.center.x - bounds.left;
        const centerY = ev.center.y - bounds.top;
        const deltaScale = ev.scale - lastScale;
        lastScale = ev.scale;

        activeViewer.handlers.onPinch?.(ev.scale, deltaScale, centerX, centerY);
      }
    });

    hammer.on("pinchend pinchcancel", () => {
      const viewer = activeViewer;
      activeViewer = null;
      pinchCancelled = true;
      viewer?.handlers.onPinchEnd?.();
    });

    return () => {
      hammer.destroy();
    };
  }, [findViewerAtPoint]);

  const gestureContextValue = { registerViewer };
  const positioningContextValue = {
    positions: positionsRef.current,
    registerPosition,
    unregisterPosition,
  };

  const fullChitList = layout.flatMap((cell) => (Array.isArray(cell.chit) ? cell.chit : [cell.chit]));
  const tabChitList = fullChitList.concat();
  if (!hasRootChitInLayout) {
    fullChitList.push(rootChit);
  }

  // Panel navigation (used by the tutorial overlay to bring a chit's panel to the front)
  const selectorsRef = useRef<Map<string, () => void>>(new Map());
  const panelRootsRef = useRef<Chit[]>(tabChitList);
  panelRootsRef.current = tabChitList;
  const focusedPanelRef = useRef(focusedPanel);
  focusedPanelRef.current = focusedPanel;
  /** The panel root (a chit with its own viewer) that shows `chit` */
  const panelOf = (chit: Chit): Chit | undefined => {
    const roots = new Set(panelRootsRef.current.map((c) => c.id));
    let panel: Chit | undefined = chit;
    while (panel && !roots.has(panel.id)) {
      panel = panel.parent;
    }
    return panel;
  };
  const navigation = useMemo<PanelNavigation>(
    () => ({
      registerSelector: (chitId, select) => {
        selectorsRef.current.set(chitId, select);
        return () => {
          if (selectorsRef.current.get(chitId) === select) selectorsRef.current.delete(chitId);
        };
      },
      panelRoots: () => panelRootsRef.current,
      isFront: (chitId) => positionsRef.current.get(chitId)?.front ?? false,
      revealChit: async (chit) => {
        const panel = panelOf(chit);
        if (!panel?.id) {
          return false;
        }
        // Showing a panel full screen (the player zoomed in, or a tutorial focused it): that layout
        // has every panel as a tab, so switch tabs there rather than leave it
        const select = selectorsRef.current.get(panel.id);
        if (select && !(positionsRef.current.get(panel.id)?.front ?? false)) {
          select();
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        return true;
      },
      keepFront: (chit) => {
        // Selecting the tab already in front changes nothing but re-arms its hold against the
        // automatic "show where something changed" switching
        const panel = panelOf(chit);
        if (panel?.id && (positionsRef.current.get(panel.id)?.front ?? false)) selectorsRef.current.get(panel.id)?.();
      },
      focusedPanel: () => focusedPanelRef.current,
      focusPanelOf: async (chit) => {
        const panel = chit ? panelOf(chit) : undefined;
        if (chit && !panel?.id) return false;
        if (focusedPanelRef.current === panel) return true;
        if (!panel) {
          setFocusedPanel(undefined);
        } else if (focusedPanelRef.current) {
          selectorsRef.current.get(panel.id!)?.(); // already full screen: switch to its tab
        } else {
          setFocusedPanel(panel);
        }
        await new Promise((resolve) => setTimeout(resolve, 400));
        return true;
      },
    }),
    [],
  );
  // The tutorial overlay is outside these panels: it reaches the navigation through the viewer
  usePublishPanelNavigation(navigation);

  return (
    <GestureContext.Provider value={gestureContextValue}>
      <PanelPositioningContext.Provider value={positioningContextValue}>
       <PanelNavigationContext.Provider value={navigation}>
        <Box
          sx={{
            position: "relative",
            flex: 1,
            // Each panel insets itself by panelSpacing / 4 (SinglePanel, MultiPanel), so two neighbours sit
            // panelSpacing / 2 apart; a quarter here gives the screen edge that same gap
            p: `${theme.getPanelSpacing() * 0.25}px`,
          }}
        >
          <Box
            ref={ref}
            sx={{
              position: "relative",
              width: "100%",
              height: "100%",
            }}
          >
            {layout.map((cell) => {
              if (Array.isArray(cell.chit) && cell.chit.length > 1) {
                return (
                  <MultiPanel
                    enabled={focusedPanel === undefined}
                    focusedPanel={focusedPanel}
                    setFocusedPanel={setFocusedPanel}
                    key={"m" + cell.id}
                    chits={cell.chit}
                    w={cell.w}
                    h={cell.h}
                    x={cell.x}
                    y={cell.y}
                    isFocusedPanel={false}
                  />
                );
              } else {
                return (
                  <SinglePanel
                    enabled={focusedPanel === undefined}
                    focusedPanel={focusedPanel}
                    setFocusedPanel={setFocusedPanel}
                    key={cell.id}
                    chit={Array.isArray(cell.chit) ? cell.chit[0] : cell.chit}
                    w={cell.w}
                    h={cell.h}
                    x={cell.x}
                    y={cell.y}
                  />
                );
              }
            })}

            {!hasRootChitInLayout && (
              <SinglePanel
                focusedPanel={focusedPanel}
                setFocusedPanel={setFocusedPanel}
                paused
                chit={rootChit}
                x={-5 - theme.spacing * 3}
                y={0}
                w={theme.spacing * 3}
                h={theme.spacing * 3}
                enabled={true}
              />
            )}

            {/* Full-screen MultiPanel (visible when focusedPanel is set) */}
            {focusedPanel && (
              <MultiPanel
                isFocusedPanel
                enabled={focusedPanel !== undefined}
                focusedPanel={focusedPanel}
                setFocusedPanel={setFocusedPanel}
                chits={tabChitList}
                x={0}
                y={0}
                w={width}
                h={height}
              />
            )}

            {/* Render all ViewerWrappers directly here with stable keys */}
            {fullChitList.map((chit) => {
              const chitId = chit.id ?? "";
              const position = positionsRef.current.get(chitId);
              if (!position || !position.visible) {
                return null;
              }
              return (
                <ViewerWrapper
                  key={chitId}
                  focusedPanel={focusedPanel}
                  setFocusedPanel={setFocusedPanel}
                  front={position.front}
                  chit={chit}
                  w={position.w}
                  h={position.h}
                  x={position.x}
                  y={position.y}
                  paused={position.paused}
                  panCallback={position.panCallback}
                  transition={position.transition}
                />
              );
            })}
          </Box>
        </Box>
       </PanelNavigationContext.Provider>
      </PanelPositioningContext.Provider>
    </GestureContext.Provider>
  );
}
