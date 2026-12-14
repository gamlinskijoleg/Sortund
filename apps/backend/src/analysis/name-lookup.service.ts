import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import {
    AiWorkerClient,
    type NameLookupAnswer,
    type NameLookupItem,
} from "../ai-worker/ai-worker.client";
import { NameLookup } from "./entities/name-lookup.entity";

/** Names the worker found nothing for are asked again after this long (catalogues grow). */
const EMPTY_ANSWER_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const WORKER_BATCH = 50;

/** Cache key: case- and spacing-insensitive, including the split hint and the cover flag. */
export function lookupKey(item: NameLookupItem): string {
    const norm = (s: string | null | undefined) =>
        (s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
    return [norm(item.query), norm(item.artist), norm(item.title), item.isCover ? "1" : "0"]
        .join("\u0001")
        .slice(0, 700);
}

/**
 * Online artist/title check for messy file names. The app parses names offline and sends
 * only the uncertain ones; answers are cached for everyone, so each name reaches the music
 * catalogues once.
 */
@Injectable()
export class NameLookupService {
    private readonly logger = new Logger(NameLookupService.name);

    constructor(
        @InjectRepository(NameLookup) private readonly lookups: Repository<NameLookup>,
        private readonly worker: AiWorkerClient
    ) {}

    async lookup(items: NameLookupItem[]): Promise<NameLookupAnswer[]> {
        const keys = items.map(lookupKey);
        const cached = new Map(
            (await this.lookups.find({ where: { lookupKey: In([...new Set(keys)]) } })).map(
                (row) => [row.lookupKey, row]
            )
        );
        const fresh = (row: NameLookup | undefined) =>
            !!row &&
            (row.artist !== null ||
                row.source !== null ||
                Date.now() - row.createdAt.getTime() < EMPTY_ANSWER_TTL_MS);

        // The first spelling of each name is the one sent to the catalogues.
        const byKey = new Map<string, NameLookupItem>();
        for (const item of items) {
            const key = lookupKey(item);
            if (!byKey.has(key)) byKey.set(key, item);
        }
        const missing = [...byKey].filter(([k]) => !fresh(cached.get(k)));
        for (let i = 0; i < missing.length; i += WORKER_BATCH) {
            const batch = missing.slice(i, i + WORKER_BATCH);
            const { results } = await this.worker.lookupNames(batch.map(([, item]) => item));
            const now = new Date();
            const rows = batch.map(([k], j) =>
                this.lookups.create({
                    lookupKey: k,
                    artist: results[j]?.artist?.slice(0, 300) ?? null,
                    title: results[j]?.title?.slice(0, 300) ?? null,
                    source: results[j]?.source?.slice(0, 16) ?? null,
                    createdAt: now,
                })
            );
            await this.lookups.upsert(rows, ["lookupKey"]);
            for (const row of rows) cached.set(row.lookupKey, row);
        }
        if (missing.length) this.logger.log(`Name lookup: ${missing.length} new of ${keys.length}`);

        return keys.map((k) => {
            const row = cached.get(k);
            return {
                artist: row?.artist ?? null,
                title: row?.title ?? null,
                source: row?.source ?? null,
            };
        });
    }
}
