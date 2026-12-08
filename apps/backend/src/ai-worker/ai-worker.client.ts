import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { z } from "zod";
import { isRecord } from "../common/types/narrowing";
import type { ModelMetrics } from "../models/entities/model-version.entity";

const recognitionSchema = z.object({
    artist: z.string(),
    title: z.string(),
    artwork: z.string().nullish(),
    isrc: z.string().nullish(),
    shazam_key: z.string().nullish(),
});
export type Recognition = z.infer<typeof recognitionSchema>;

const fingerprintResultSchema = z.object({
    fingerprint: z.string(),
    recognition: recognitionSchema.nullable(),
});
export type FingerprintResult = z.infer<typeof fingerprintResultSchema>;

/**
 * The worker's /v1/analyze-track response. Only the fields the backend relies on are checked;
 * the rest is kept as is, because the whole result is cached and sent to the app.
 */
const workerAnalysisResultSchema = z
    .object({
        fingerprint: z.string(),
        model_version: z.string(),
        genre: z.string().nullable(),
        embedding: z.array(z.number()),
        features: z.array(z.number()),
        processing_ms: z.number(),
    })
    .catchall(z.json());
export type WorkerAnalysisResult = z.infer<typeof workerAnalysisResultSchema>;

const modelMetricsSchema = z.looseObject({
    accuracy: z.number(),
    macro_f1: z.number(),
    f1_per_genre: z.record(z.string(), z.number()),
    confusion_matrix: z.array(z.array(z.number())),
    labels: z.array(z.string()),
    test_samples: z.number().optional(),
    train_samples: z.number().optional(),
    corrections_used: z.number().optional(),
});

const trainResponseSchema = z.object({
    version: z.string(),
    metrics: modelMetricsSchema,
    weights_b64: z.string(),
});
export type TrainResponse = z.infer<typeof trainResponseSchema>;

const modelListSchema = z.array(
    z.object({ version: z.string(), metrics: modelMetricsSchema.nullable() })
);
const modelExportSchema = z.object({
    version: z.string(),
    metrics: modelMetricsSchema.nullable(),
    weights_b64: z.string(),
});

const nameLookupAnswerSchema = z.object({
    artist: z.string().nullable(),
    title: z.string().nullable(),
    /** "ytmusic" | "deezer" | "video" | "agreement" | "confirmed" | null (nothing found). */
    source: z.string().nullable(),
});
export type NameLookupAnswer = z.infer<typeof nameLookupAnswerSchema>;

export interface NameLookupItem {
    query: string;
    isCover?: boolean;
    /** The app's own split ("Left - Right"); the worker may only confirm or swap it. */
    artist?: string | null;
    title?: string | null;
}

export class WorkerError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly detail?: string
    ) {
        super(message);
    }
}

/** HTTP client for the Python AI worker. */
@Injectable()
export class AiWorkerClient {
    private readonly logger = new Logger(AiWorkerClient.name);
    private readonly baseUrl: string;
    private readonly token: string;

    constructor(config: ConfigService) {
        this.baseUrl = config
            .get<string>("AI_WORKER_URL", "http://localhost:8000")
            .replace(/\/$/, "");
        this.token = config.get<string>("AI_WORKER_TOKEN", "");
    }

    private headers(extra: Record<string, string> = {}): Record<string, string> {
        return this.token ? { "X-Worker-Token": this.token, ...extra } : extra;
    }

    private async request<S extends z.ZodType>(
        path: string,
        schema: S,
        init: RequestInit,
        timeoutMs: number
    ): Promise<z.output<S>> {
        let response: Response;
        try {
            response = await fetch(`${this.baseUrl}${path}`, {
                ...init,
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch (error) {
            throw new WorkerError(`AI worker unreachable: ${String(error)}`, 503);
        }
        if (!response.ok) {
            let detail: string | undefined;
            try {
                const body: unknown = await response.json();
                const raw = isRecord(body) ? body.detail : body;
                detail = typeof raw === "string" ? raw : JSON.stringify(raw);
            } catch {
                detail = await response.text().catch(() => undefined);
            }
            throw new WorkerError(
                `AI worker responded ${response.status}: ${detail ?? ""}`,
                response.status,
                detail
            );
        }
        const parsed = schema.safeParse(await response.json());
        if (!parsed.success) {
            throw new WorkerError(
                `AI worker sent an unexpected response to ${path}: ${z.prettifyError(parsed.error)}`,
                502
            );
        }
        return parsed.data;
    }

    private form(payload: Buffer, filename: string, fields: Record<string, string> = {}): FormData {
        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(payload)]), filename);
        for (const [key, value] of Object.entries(fields)) form.append(key, value);
        return form;
    }

    fingerprint(payload: Buffer, filename: string): Promise<FingerprintResult> {
        return this.request(
            "/v1/fingerprint",
            fingerprintResultSchema,
            { method: "POST", body: this.form(payload, filename), headers: this.headers() },
            60_000
        );
    }

    analyze(
        payload: Buffer,
        filename: string,
        options: {
            modelVersion: string;
            fingerprint: string;
            recognition: Recognition | null;
            /** The app's cleaned artist/title; replaces parsing the file name on the worker. */
            hint?: { artist: string; title: string } | null;
        }
    ): Promise<WorkerAnalysisResult> {
        const fields: Record<string, string> = {
            model_version: options.modelVersion,
            fingerprint: options.fingerprint,
            skip_recognition: options.recognition ? "true" : "false",
        };
        if (options.recognition) fields.recognition = JSON.stringify(options.recognition);
        if (options.hint) {
            fields.artist_hint = options.hint.artist;
            fields.title_hint = options.hint.title;
        }
        return this.request(
            "/v1/analyze-track",
            workerAnalysisResultSchema,
            { method: "POST", body: this.form(payload, filename, fields), headers: this.headers() },
            300_000
        );
    }

    listModels() {
        return this.request(
            "/v1/genre-models",
            modelListSchema,
            { headers: this.headers() },
            15_000
        );
    }

    exportModel(version: string) {
        return this.request(
            `/v1/genre-models/${encodeURIComponent(version)}`,
            modelExportSchema,
            { headers: this.headers() },
            30_000
        );
    }

    async uploadModel(
        version: string,
        weights: Buffer,
        metrics: ModelMetrics | null
    ): Promise<void> {
        await this.request(
            `/v1/genre-models/${encodeURIComponent(version)}`,
            z.unknown(),
            {
                method: "PUT",
                headers: this.headers({ "Content-Type": "application/json" }),
                body: JSON.stringify({ weights_b64: weights.toString("base64"), metrics }),
            },
            30_000
        );
        this.logger.log(`Uploaded genre model ${version} to the AI worker`);
    }

    /** Artist / title for file names the app could not split offline (≤ 50 per call). */
    lookupNames(items: NameLookupItem[]): Promise<{ results: NameLookupAnswer[] }> {
        return this.request(
            "/v1/lookup-names",
            z.object({ results: z.array(nameLookupAnswerSchema) }),
            {
                method: "POST",
                headers: this.headers({ "Content-Type": "application/json" }),
                body: JSON.stringify({
                    items: items.map((i) => ({
                        query: i.query,
                        is_cover: i.isCover ?? false,
                        artist: i.artist ?? null,
                        title: i.title ?? null,
                    })),
                }),
            },
            120_000
        );
    }

    train(
        version: string,
        samples: { features: number[]; label: string }[]
    ): Promise<TrainResponse> {
        return this.request(
            "/v1/genre-models/train",
            trainResponseSchema,
            {
                method: "POST",
                headers: this.headers({ "Content-Type": "application/json" }),
                body: JSON.stringify({ version, samples }),
            },
            600_000
        );
    }
}
