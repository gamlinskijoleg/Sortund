import { create } from "zustand";

/** Files read so far and files to read; `total` is 0 while the Music folder is still being listed. */
export type ScanProgress = { done: number; total: number };

interface ScanState {
    /** Progress of the running full rescan, null when none runs. */
    progress: ScanProgress | null;
    setProgress: (progress: ScanProgress | null) => void;
}

export const useScanStore = create<ScanState>((set) => ({
    progress: null,
    setProgress: (progress) => set({ progress }),
}));

/** Share of the files already read (0 to 1); 0 while the total is unknown. */
export function scanFraction(progress: ScanProgress): number {
    if (progress.total <= 0) return 0;
    return Math.min(1, Math.max(0, progress.done / progress.total));
}
