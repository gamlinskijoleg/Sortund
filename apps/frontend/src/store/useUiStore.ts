import { create } from "zustand";

interface UiState {
    /** Hides the mini player and the tab bar (e.g. while a selection bar takes their place). */
    bottomChromeHidden: boolean;
    setBottomChromeHidden: (hidden: boolean) => void;
    /** The full player is a layer over the app (not a route); the mini player is its collapsed form. */
    playerExpanded: boolean;
    setPlayerExpanded: (expanded: boolean) => void;
}

/** Transient UI state shared between screens and the root layout. */
export const useUiStore = create<UiState>((set) => ({
    bottomChromeHidden: false,
    setBottomChromeHidden: (hidden) => set({ bottomChromeHidden: hidden }),
    playerExpanded: false,
    setPlayerExpanded: (expanded) => set({ playerExpanded: expanded }),
}));
