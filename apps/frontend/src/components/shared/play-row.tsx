import { MaterialCommunityIcons } from "@expo/vector-icons";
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
 * Compact "N tracks · shuffle · play" row used above track lists, instead of two full-width
 * buttons: playback stays one tap away without pushing the list down.
 */
export function PlayRow({
    info,
    disabled,
    onShuffle,
    onPlay,
}: {
    info: string;
    disabled?: boolean;
    onShuffle: () => void;
    onPlay: () => void;
}) {
    const theme = useAppTheme();
    const t = useT();
    return (
        <View style={styles.row}>
            <Text style={[styles.info, { color: theme.textMuted }]} numberOfLines={1}>
                {info}
            </Text>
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
    info: { flex: 1, fontSize: 14 },
    round: { alignItems: "center", justifyContent: "center" },
});
