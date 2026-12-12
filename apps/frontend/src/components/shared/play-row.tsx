import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useT } from "../../i18n";
import { useAppTheme } from "../../theme/app-theme";

function RoundButton({
    icon,
    label,
    primary,
    disabled,
    onPress,
}: {
    icon: keyof typeof MaterialCommunityIcons.glyphMap;
    label: string;
    primary?: boolean;
    disabled?: boolean;
    onPress: () => void;
}) {
    const theme = useAppTheme();
    const size = primary ? 48 : 42;
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled: !!disabled }}
            disabled={disabled}
            onPress={onPress}
            hitSlop={4}
            style={({ pressed }) => [
                styles.round,
                {
                    width: size,
                    height: size,
                    borderRadius: size / 2,
                    backgroundColor: primary ? theme.accent : theme.surface,
                    opacity: disabled ? 0.4 : 1,
                    transform: [{ scale: pressed ? 0.94 : 1 }],
                },
            ]}
        >
            <MaterialCommunityIcons
                name={icon}
                size={primary ? 26 : 21}
                color={primary ? theme.inverseText : theme.text}
            />
        </Pressable>
    );
}

/**
 * Compact row above track lists (track count, then shuffle and play), instead of two full-width
 * buttons: playback stays one tap away without pushing the list down. `detail` is an optional
 * second line under the count (e.g. the total listening time).
 */
export function PlayRow({
    info,
    detail,
    disabled,
    onShuffle,
    onPlay,
}: {
    info: string;
    detail?: string;
    disabled?: boolean;
    onShuffle: () => void;
    onPlay: () => void;
}) {
    const theme = useAppTheme();
    const t = useT();
    return (
        <View style={styles.row}>
            <View style={styles.info}>
                <Text style={{ color: theme.textMuted, fontSize: 14 }} numberOfLines={1}>
                    {info}
                </Text>
                {detail ? (
                    <Text
                        style={{ color: theme.textSubtle, fontSize: 13, marginTop: 2 }}
                        numberOfLines={1}
                    >
                        {detail}
                    </Text>
                ) : null}
            </View>
            <RoundButton
                icon="shuffle-variant"
                label={t("home.shuffle")}
                disabled={disabled}
                onPress={onShuffle}
            />
            <RoundButton
                icon="play"
                primary
                label={t("home.playAll")}
                disabled={disabled}
                onPress={onPlay}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    row: { flexDirection: "row", alignItems: "center", gap: 10 },
    info: { flex: 1 },
    round: { alignItems: "center", justifyContent: "center" },
});
