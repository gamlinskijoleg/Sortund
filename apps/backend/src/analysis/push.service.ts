import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { z } from "zod";

const expoTicketSchema = z.object({
    data: z
        .union([
            z.object({
                status: z.string(),
                details: z.object({ error: z.string().optional() }).optional(),
            }),
            z.array(
                z.object({
                    status: z.string(),
                    details: z.object({ error: z.string().optional() }).optional(),
                })
            ),
        ])
        .optional(),
});

/** Sends push notifications through the Expo push service. */
@Injectable()
export class PushService {
    private readonly logger = new Logger(PushService.name);

    constructor(private readonly config: ConfigService) {}

    async send(
        token: string,
        title: string,
        body: string,
        data: Record<string, unknown> = {},
        onUnregistered?: () => Promise<void>
    ): Promise<boolean> {
        if (!/^Expo(nent)?PushToken\[.+\]$/.test(token)) {
            this.logger.warn("Skipping push: not an Expo push token");
            return false;
        }
        const headers: Record<string, string> = {
            "Content-Type": "application/json",
            Accept: "application/json",
        };
        const accessToken = this.config.get<string>("EXPO_ACCESS_TOKEN");
        if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

        try {
            const response = await fetch(
                this.config.get<string>("EXPO_PUSH_URL", "https://exp.host/--/api/v2/push/send"),
                {
                    method: "POST",
                    headers,
                    body: JSON.stringify({ to: token, title, body, data, sound: "default" }),
                    signal: AbortSignal.timeout(10_000),
                }
            );
            if (!response.ok) {
                this.logger.warn(`Expo push failed with status ${response.status}`);
                return false;
            }
            const parsed = expoTicketSchema.safeParse(await response.json().catch(() => null));
            const ticket = parsed.success
                ? Array.isArray(parsed.data.data)
                    ? parsed.data.data[0]
                    : parsed.data.data
                : undefined;
            if (ticket?.status === "error") {
                const reason = ticket.details?.error ?? "unknown";
                this.logger.warn(`Expo push ticket error: ${reason}`);
                if (reason === "DeviceNotRegistered" && onUnregistered) {
                    await onUnregistered();
                }
                return false;
            }
            return true;
        } catch (error) {
            this.logger.warn(`Expo push failed: ${String(error)}`);
            return false;
        }
    }
}
