import { router } from "expo-router";

/** Opens the track card (metadata, tags, actions). */
export function openTrack(assetId: string) {
    router.push({ pathname: "/track/[assetId]", params: { assetId } });
}
