import { create } from "zustand";

/** Files read so far and files to read; `total` is 0 while the Music folder is still being listed. */
export type ScanProgress = { done: number; total: number };

/**
 * Outcome of the last library scan. `denied`: no access to audio files (`canAskAgain` false means
 * Android will not show the request again, only the app settings can grant it); `empty`: the
 * Music folder has no audio.
 */
export type LibraryStatus =
    { kind: "ok" } | { kind: "denied"; canAskAgain: boolean } | { kind: "empty" };

interface ScanState {
    /** Progress of the running full rescan, null when none runs. */
    progress: ScanProgress | null;
    setProgress: (progress: ScanProgress | null) => void;
    /** Null until the first scan has checked the permission. */
    status: LibraryStatus | null;
    setStatus: (status: LibraryStatus) => void;
}

export const useScanStore = create<ScanState>((set) => ({
    progress: null,
    setProgress: (progress) => set({ progress }),
    status: null,
    setStatus: (status) => set({ status }),
}));

/** Share of the files already read (0 to 1); 0 while the total is unknown. */
export function scanFraction(progress: ScanProgress): number {
    if (progress.total <= 0) return 0;
    return Math.min(1, Math.max(0, progress.done / progress.total));
}
