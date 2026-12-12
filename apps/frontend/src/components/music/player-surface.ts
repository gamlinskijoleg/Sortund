import { createContext, useContext } from "react";
import { useUiStore } from "../../store/useUiStore";

/** True inside the full player, whose own lists stay visible while it covers the app. */
export const PlayerSurfaceContext = createContext(false);

/**
 * Whether content at this place in the tree can be seen. The opened full player covers the
 * screens below it; a looping animation there would still run (and redraw) every frame.
 */
export function useCoveredByPlayer() {
    const insidePlayer = useContext(PlayerSurfaceContext);
    const playerExpanded = useUiStore((s) => s.playerExpanded);
    return playerExpanded && !insidePlayer;
}
