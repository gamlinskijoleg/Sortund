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
    /** Apple Music's genre of the recording. */
    genre: z.string().nullish(),
    /** Apple Music's release year of the recording. */
    year: z.number().int().nullish(),
});
export type Recognition = z.infer<typeof recognitionSchema>;

const fingerprintResultSchema = z.object({
    fingerprint: z.string(),
    recognition: recognitionSchema.nullable(),
});
export type FingerprintResult = z.infer<typeof fingerprintResultSchema>;

const themesSchema = z.array(z.object({ label: z.string(), confidence: z.number() }));
export type Themes = z.infer<typeof themesSchema>;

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
    feature_size: z.number().optional(),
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

    private async request<S extends z.ZodType>(
        path: string,
        schema: S,
        timeoutMs: number,
        init: { method?: string; body?: BodyInit; json?: boolean } = {}
    ): Promise<z.output<S>> {
        const headers: Record<string, string> = {};
        if (this.token) headers["X-Worker-Token"] = this.token;
        if (init.json) headers["Content-Type"] = "application/json";
        let response: Response;
        try {
            response = await fetch(`${this.baseUrl}${path}`, {
                method: init.method,
                body: init.body,
                headers,
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch (error) {
            throw new WorkerError(`AI worker unreachable: ${String(error)}`, 503);
        }
        if (!response.ok) {
            const text = await response.text().catch(() => "");
            let detail: string | undefined;
            if (text) {
                try {
                    const body: unknown = JSON.parse(text);
                    const raw = isRecord(body) ? body.detail : body;
                    detail = typeof raw === "string" ? raw : JSON.stringify(raw);
                } catch {
                    detail = text;
                }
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

    private sendJson<S extends z.ZodType>(
        method: "POST" | "PUT",
        path: string,
        schema: S,
        body: unknown,
        timeoutMs: number
    ): Promise<z.output<S>> {
        return this.request(path, schema, timeoutMs, {
            method,
            body: JSON.stringify(body),
            json: true,
        });
    }

    private form(payload: Buffer, filename: string, fields: Record<string, string> = {}): FormData {
        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(payload)]), filename);
        for (const [key, value] of Object.entries(fields)) form.append(key, value);
        return form;
    }

    fingerprint(payload: Buffer, filename: string): Promise<FingerprintResult> {
        return this.request("/v1/fingerprint", fingerprintResultSchema, 60_000, {
            method: "POST",
            body: this.form(payload, filename),
        });
    }

    /**
     * Analysis of a fragment that `fingerprint` has already recognised (or not). Its `themes` are null
     * when the lyrics still have to be read by `themes()`.
     */
    analyze(
        payload: Buffer,
        filename: string,
        options: {
            modelVersion: string;
            fingerprint: string;
            recognition: Recognition | null;
            /** The app's cleaned artist/title, used when Shazam does not know the recording. */
            hint?: { artist: string; title: string } | null;
        }
    ): Promise<WorkerAnalysisResult> {
        const fields: Record<string, string> = {
            model_version: options.modelVersion,
            fingerprint: options.fingerprint,
            // Shazam already answered in the fingerprint step; "not recognised" is an answer too.
            skip_recognition: "true",
            skip_themes: "true",
        };
        if (options.recognition) fields.recognition = JSON.stringify(options.recognition);
        if (options.hint) {
            fields.artist_hint = options.hint.artist;
            fields.title_hint = options.hint.title;
        }
        return this.request("/v1/analyze-track", workerAnalysisResultSchema, 300_000, {
            method: "POST",
            body: this.form(payload, filename, fields),
        });
    }

    /** What the lyrics are about: the slowest step, so it is not a part of `analyze`. */
    async themes(lyrics: string): Promise<Themes> {
        const answer = await this.sendJson(
            "POST",
            "/v1/themes",
            z.object({ themes: themesSchema }),
            { lyrics },
            300_000
        );
        return answer.themes;
    }

    listModels() {
        return this.request("/v1/genre-models", modelListSchema, 15_000);
    }

    exportModel(version: string) {
        return this.request(
            `/v1/genre-models/${encodeURIComponent(version)}`,
            modelExportSchema,
            30_000
        );
    }

    async uploadModel(
        version: string,
        weights: Buffer,
        metrics: ModelMetrics | null
    ): Promise<void> {
        await this.sendJson(
            "PUT",
            `/v1/genre-models/${encodeURIComponent(version)}`,
            z.unknown(),
            { weights_b64: weights.toString("base64"), metrics },
            30_000
        );
        this.logger.log(`Uploaded genre model ${version} to the AI worker`);
    }

    /** Artist / title for file names the app could not split offline (≤ 50 per call). */
    lookupNames(items: NameLookupItem[]): Promise<{ results: NameLookupAnswer[] }> {
        const body = {
            items: items.map((i) => ({
                query: i.query,
                is_cover: i.isCover ?? false,
                artist: i.artist ?? null,
                title: i.title ?? null,
            })),
        };
        return this.sendJson(
            "POST",
            "/v1/lookup-names",
            z.object({ results: z.array(nameLookupAnswerSchema) }),
            body,
            120_000
        );
    }

    train(
        version: string,
        samples: { features: number[]; label: string }[]
    ): Promise<TrainResponse> {
        return this.sendJson(
            "POST",
            "/v1/genre-models/train",
            trainResponseSchema,
            { version, samples },
            600_000
        );
    }
}
