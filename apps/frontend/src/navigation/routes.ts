import { router } from "expo-router";
import { useUiStore } from "../store/useUiStore";

/** Opens the track card (metadata, tags, actions). */
export function openTrack(assetId: string) {
    router.push({ pathname: "/track/[assetId]", params: { assetId } });
}

/** Expands the full player over the current screen (it is a layer, not a route). */
export function openPlayer() {
    useUiStore.getState().setPlayerExpanded(true);
}

/** Collapses the full player back into the mini player. */
export function closePlayer() {
    useUiStore.getState().setPlayerExpanded(false);
}
