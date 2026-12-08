import { router } from "expo-router";
import React, { useState } from "react";
import { Alert } from "react-native";
import type { MusicTrack } from "../../data/types";
import { toggleFavourite } from "../../data/library";
import { useT } from "../../i18n";
import { openTrack } from "../../navigation/routes";
import { AddToPlaylistSheet } from "../track/add-to-playlist-sheet";
import { PopoverMenu } from "../ui/primitives";

/**
 * The "⋮" menu of a track row: the same quick actions everywhere a list shows tracks.
 * Render `menu` once per screen and call `open(track, e.nativeEvent.pageY)` from the row.
 */
export function useTrackMenu() {
    const t = useT();
    const [target, setTarget] = useState<{ track: MusicTrack; anchorY: number } | null>(null);
    const [visible, setVisible] = useState(false);
    const [playlistFor, setPlaylistFor] = useState<string | null>(null);
    const track = target?.track;

    const menu = (
        <>
            <PopoverMenu
                visible={visible}
                anchorY={target?.anchorY}
                onClose={() => setVisible(false)}
                items={
                    track
                        ? [
                              {
                                  icon: track.isFavourite ? "heart" : "heart-outline",
                                  label: t(
                                      track.isFavourite ? "track.unfavourite" : "track.favourite"
                                  ),
                                  onPress: () => toggleFavourite(track.assetId),
                              },
                              {
                                  icon: "playlist-plus",
                                  label: t("track.toPlaylist"),
                                  onPress: () => setPlaylistFor(track.assetId),
                              },
                              {
                                  icon: "waveform",
                                  label: t("track.similarShort"),
                                  onPress: () =>
                                      router.push({
                                          pathname: "/similar/[assetId]",
                                          params: { assetId: track.assetId },
                                      }),
                              },
                              {
                                  icon: "pencil-outline",
                                  label: t("track.fix"),
                                  onPress: () =>
                                      router.push({
                                          pathname: "/track/edit/[assetId]",
                                          params: { assetId: track.assetId },
                                      }),
                              },
                              {
                                  icon: "information-outline",
                                  label: t("track.about"),
                                  onPress: () => openTrack(track.assetId),
                              },
                          ]
                        : []
                }
            />
            <AddToPlaylistSheet
                visible={!!playlistFor}
                assetIds={playlistFor ? [playlistFor] : []}
                onClose={() => setPlaylistFor(null)}
                onAdded={(name) =>
                    Alert.alert(t("common.done"), t("track.addedToPlaylist", { name }))
                }
            />
        </>
    );

    return {
        open: (next: MusicTrack, anchorY: number) => {
            setTarget({ track: next, anchorY });
            setVisible(true);
        },
        menu,
    };
}
