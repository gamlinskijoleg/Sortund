import { create } from "zustand";

interface UiState {
    /** Hides the mini player and the tab bar (e.g. while a selection bar takes their place). */
    bottomChromeHidden: boolean;
    setBottomChromeHidden: (hidden: boolean) => void;
}

/** Transient UI state shared between screens and the root layout. */
export const useUiStore = create<UiState>((set) => ({
    bottomChromeHidden: false,
    setBottomChromeHidden: (hidden) => set({ bottomChromeHidden: hidden }),
}));
