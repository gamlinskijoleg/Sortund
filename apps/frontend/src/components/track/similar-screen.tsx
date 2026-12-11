import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { ActivityIndicator, FlatList, StyleSheet, Text, View } from "react-native";
import { AppScreen } from "../app-screen";
import { TrackListItem } from "../shared/track-list-item";
import { AppButton, Cover, EmptyState, Notice, TopBar } from "../ui/primitives";
import { useBottomSpace } from "../music/mini-player";
import { openPlayer, openTrack } from "../../navigation/routes";
import { playQueue } from "../../player/play-queue";
import { analysisApi } from "../../api/endpoints";
import { useT, type TranslationKey } from "../../i18n";
import { artistLabel } from "../../library/track-utils";
import { useAuthStore } from "../../store/useAuthStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useAppTheme } from "../../theme/app-theme";
import {
    similarCandidates,
    similarErrorKey,
    toSimilarTracks,
    type SimilarScore,
} from "../../library/similar";

/** Tracks from the user's library that sound similar to the selected one (REQ 56–57). */
export default function SimilarScreen() {
    const bottomSpace = useBottomSpace();
    const { assetId } = useLocalSearchParams<{ assetId: string }>();
    const t = useT();
    const theme = useAppTheme();
    const library = usePlayerStore((s) => s.libraryTracks);
    const allTracks = usePlayerStore((s) => s.allTracks);
    const signedIn = useAuthStore((s) => s.status === "signedIn");
    const source = allTracks.find((x) => x.assetId === assetId);
    const sourceFingerprint = source?.fingerprint;
    const candidates = similarCandidates(library, assetId, sourceFingerprint);
    const hasCandidates = candidates.size > 0;

    // Answers are tagged with their source, so a new track never shows the previous one's results.
    const [response, setResponse] = useState<{
        source: string;
        scores: SimilarScore[] | null;
        error: TranslationKey | null;
    } | null>(null);

    // One request per opened track. The library is reloaded on every refresh (each poll tick while
    // tracks are analysed), so asking again on every change would flood the server; the candidates
    // are therefore read when the request is made, and tracks analysed later appear on reopening.
    useEffect(() => {
        if (!sourceFingerprint || !signedIn || !hasCandidates) return;
        let active = true;
        const snapshot = usePlayerStore.getState().libraryTracks;
        const fingerprints = [...similarCandidates(snapshot, assetId, sourceFingerprint).keys()];
        analysisApi
            .similar(sourceFingerprint, fingerprints, 30)
            .then(
                (scores) =>
                    active && setResponse({ source: sourceFingerprint, scores, error: null })
            )
            .catch(
                (e: unknown) =>
                    active &&
                    setResponse({
                        source: sourceFingerprint,
                        scores: null,
                        error: similarErrorKey(e),
                    })
            );
        return () => {
            active = false;
        };
    }, [assetId, sourceFingerprint, signedIn, hasCandidates]);

    const current = response?.source === sourceFingerprint ? response : null;
    const results = current?.scores ? toSimilarTracks(current.scores, candidates) : null;

    const queue = results?.map((r) => r.track) ?? [];
    let body: React.ReactNode = null;
    if (!signedIn)
        body = (
            <EmptyState
                icon="account-lock-outline"
                text={t("similar.loginRequired")}
                action={
                    <AppButton
                        compact
                        label={t("ai.login")}
                        onPress={() => router.push("/auth/login")}
                    />
                }
            />
        );
    else if (!source?.fingerprint)
        body = <EmptyState icon="waveform" text={t("similar.notAnalyzed")} />;
    else if (!hasCandidates) body = <EmptyState icon="waveform" text={t("similar.empty")} />;
    else if (current?.error) body = <Notice tone="error" text={t(current.error)} />;
    else if (!results) body = <ActivityIndicator color={theme.text} style={{ marginTop: 40 }} />;
    else if (results.length === 0)
        // Analysed tracks exist, but none is close enough (the server drops weak matches).
        body = <EmptyState icon="waveform" text={t("similar.noneSimilar")} />;

    const header = (
        <View style={{ paddingHorizontal: 16, gap: 16, paddingBottom: 8 }}>
            {source && (
                <View style={styles.source}>
                    <Cover uri={source.artwork} size={64} radius={8} />
                    <View style={{ flex: 1 }}>
                        <Text style={[styles.kicker, { color: theme.textSubtle }]}>
                            {t("similar.soundsLike")}
                        </Text>
                        <Text
                            accessibilityRole="header"
                            style={[styles.title, { color: theme.text }]}
                            numberOfLines={1}
                        >
                            {source.title}
                        </Text>
                        <Text style={{ color: theme.textMuted, fontSize: 14 }} numberOfLines={1}>
                            {artistLabel(source, t)}
                        </Text>
                    </View>
                </View>
            )}
            {queue.length > 0 && (
                <>
                    <AppButton
                        icon="play"
                        label={t("similar.play")}
                        onPress={() => {
                            // REQ 57: one action builds a queue from the similar tracks
                            playQueue(source ? [source, ...queue] : queue, 0, false);
                            openPlayer();
                        }}
                    />
                    <Text style={{ color: theme.textSubtle, fontSize: 13 }}>
                        {t("similar.count", { n: queue.length })}
                    </Text>
                </>
            )}
            {body}
        </View>
    );

    return (
        <AppScreen>
            <View style={{ paddingHorizontal: 8 }}>
                <TopBar />
            </View>
            <FlatList
                showsVerticalScrollIndicator={false}
                showsHorizontalScrollIndicator={false}
                data={body ? [] : (results ?? [])}
                keyExtractor={(r) => r.track.assetId}
                ListHeaderComponent={header}
                renderItem={({ item, index }) => (
                    <TrackListItem
                        track={item.track}
                        onPress={() => {
                            playQueue(queue, index);
                            openPlayer();
                        }}
                        onLongPress={() => openTrack(item.track.assetId)}
                        trailingActionSlot={
                            <View
                                accessibilityLabel={t("similar.score", {
                                    n: Math.round(item.score * 100),
                                })}
                                style={[styles.score, { borderColor: theme.surfaceStrong }]}
                            >
                                <Text
                                    style={{
                                        color: theme.text,
                                        fontSize: 12,
                                        fontWeight: "600",
                                        fontVariant: ["tabular-nums"],
                                    }}
                                >
                                    {Math.round(item.score * 100)}%
                                </Text>
                            </View>
                        }
                    />
                )}
                contentContainerStyle={{ paddingBottom: bottomSpace }}
            />
        </AppScreen>
    );
}

const styles = StyleSheet.create({
    source: { flexDirection: "row", alignItems: "center", gap: 14 },
    kicker: { fontSize: 12, letterSpacing: 0.6, textTransform: "uppercase" },
    title: { fontSize: 22, fontWeight: "700", letterSpacing: -0.3, marginTop: 2 },
    score: {
        width: 48,
        height: 48,
        borderRadius: 24,
        borderWidth: 2,
        alignItems: "center",
        justifyContent: "center",
        marginRight: 8,
    },
});
