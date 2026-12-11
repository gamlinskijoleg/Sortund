import React from "react";
import { Text, View } from "react-native";
import { useAppTheme } from "../../theme/app-theme";

/** Round avatar with the first letter of the e-mail. */
export function Avatar({ email, size }: { email?: string; size: number }) {
    const theme = useAppTheme();
    const letter = email?.trim()[0]?.toUpperCase() ?? "";
    return (
        <View
            style={{
                width: size,
                height: size,
                borderRadius: size / 2,
                backgroundColor: theme.text,
                alignItems: "center",
                justifyContent: "center",
            }}
        >
            <Text
                style={{ color: theme.inverseText, fontSize: size * 0.42, fontWeight: "700" }}
                importantForAccessibility="no"
            >
                {letter}
            </Text>
        </View>
    );
}
