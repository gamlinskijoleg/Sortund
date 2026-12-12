import { create } from "zustand";

interface UiState {
    /** Hides the mini player and the tab bar (e.g. while a selection bar takes their place). */
    bottomChromeHidden: boolean;
    setBottomChromeHidden: (hidden: boolean) => void;
    /** The full player is a layer over the app (not a route); the mini player is its collapsed form. */
    playerExpanded: boolean;
    setPlayerExpanded: (expanded: boolean) => void;
    /** The mini player is being swiped up: the full player is mounted and follows the finger. */
    playerPeek: boolean;
    setPlayerPeek: (peek: boolean) => void;
}

/** Transient UI state shared between screens and the root layout. */
export const useUiStore = create<UiState>((set) => ({
    bottomChromeHidden: false,
    setBottomChromeHidden: (hidden) => set({ bottomChromeHidden: hidden }),
    playerExpanded: false,
    // Opening or closing ends a drag from the mini player.
    setPlayerExpanded: (expanded) => set({ playerExpanded: expanded, playerPeek: false }),
    playerPeek: false,
    setPlayerPeek: (peek) => set({ playerPeek: peek }),
}));
