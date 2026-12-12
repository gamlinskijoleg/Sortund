import { Dimensions } from "react-native";
import { makeMutable, withSpring } from "react-native-reanimated";
import { useUiStore } from "../../store/useUiStore";

const initialHeight = Dimensions.get("window").height;

/**
 * Distance of the full player's top edge from the top of the screen: 0 is open, the window
 * height is collapsed. Shared by the sheet itself and the mini player, whose swipe up drags it.
 */
export const sheetOffset = makeMutable(initialHeight);

/** No settle animation is running: a finger holds the sheet (or it rests where it was left). */
export const FOLLOWING_FINGER = -1;

/**
 * Where the running settle animation takes the sheet (0 or the height), or `FOLLOWING_FINGER`.
 * The open/closed state changes after a gesture has already started the animation; the sheet
 * checks this value so it does not restart the animation from zero speed.
 */
export const sheetTarget = makeMutable(initialHeight);

// Slightly underdamped and clamped: it keeps the finger's speed, then stops at the edge
// without bouncing back.
const SETTLE = { mass: 1, stiffness: 320, damping: 30, overshootClamping: true } as const;

/** Animates the sheet to `target`, starting at the finger's `velocity` (px/s). */
export function settleSheet(target: number, velocity = 0) {
    "worklet";
    sheetTarget.set(target);
    sheetOffset.set(withSpring(target, { ...SETTLE, velocity }));
}

/** Marks that the mini player is dragging the sheet up, so the sheet mounts before it opens. */
export function setPlayerPeek(peek: boolean) {
    useUiStore.getState().setPlayerPeek(peek);
}

/** Whether a pull of `translation` px at `velocity` px/s along the open/close direction commits. */
export function pullCommits(translation: number, velocity: number, height: number) {
    "worklet";
    return translation > height * 0.2 || (translation > 30 && velocity > 600);
}
