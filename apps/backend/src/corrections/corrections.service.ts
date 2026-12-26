import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { Correction, CorrectionField, CorrectionStatus } from "./entities/correction.entity";
import { User } from "../users/entities/user.entity";
import { TrackAnalysis } from "../analysis/entities/track-analysis.entity";
import { featureSizeOf, HAS_FEATURES_OF_SIZE, ModelsService } from "../models/models.service";
import { rawString } from "../common/types/narrowing";
import { returnedRows } from "../common/types/sql";
import { z } from "zod";

const analysisRow = z.object({
    a_fingerprint: z.string(),
    a_result: z.record(z.string(), z.unknown()).nullable(),
    has_features: z.boolean(),
});

export interface CorrectionListQuery {
    status?: CorrectionStatus;
    field?: CorrectionField;
    page: number;
    pageSize: number;
}

@Injectable()
export class CorrectionsService {
    constructor(
        @InjectRepository(Correction)
        private readonly corrections: Repository<Correction>,
        @InjectRepository(TrackAnalysis)
        private readonly analyses: Repository<TrackAnalysis>,
        private readonly modelsService: ModelsService
    ) {}

    async create(
        userId: string,
        dto: {
            fingerprint: string;
            field: CorrectionField;
            oldValue?: string | null;
            newValue: string;
        }
    ): Promise<{ id: string; status: CorrectionStatus | "withdrawn" }> {
        const newValue = dto.newValue.trim();
        // Re-submitting a fix for the same track replaces the previous pending one; its old value
        // stays the one the user first corrected (the analysis result).
        const existing = await this.corrections.findOne({
            where: {
                userId,
                fingerprint: dto.fingerprint,
                field: dto.field,
                status: CorrectionStatus.Pending,
            },
        });
        if (existing) {
            // Changed back to the original value: there is nothing left to correct.
            if (existing.oldValue?.toLowerCase() === newValue.toLowerCase()) {
                await this.corrections.delete(existing.id);
                return { id: existing.id, status: "withdrawn" };
            }
            existing.newValue = newValue;
            existing.oldValue ??= dto.oldValue ?? null;
            return this.corrections.save(existing);
        }
        return this.corrections.save(
            this.corrections.create({
                userId,
                fingerprint: dto.fingerprint,
                field: dto.field,
                oldValue: dto.oldValue ?? null,
                newValue,
            })
        );
    }

    /** Admin list with flags telling whether a correction can be used for training. */
    async list(query: CorrectionListQuery) {
        const qb = this.corrections
            .createQueryBuilder("c")
            .leftJoin(User, "u", "u.id = c.user_id")
            .addSelect("u.email", "email")
            .orderBy("c.created_at", "DESC")
            .offset((query.page - 1) * query.pageSize)
            .limit(query.pageSize);
        if (query.status) qb.andWhere("c.status = :status", { status: query.status });
        if (query.field) qb.andWhere("c.field = :field", { field: query.field });

        const [{ entities, raw }, total] = await Promise.all([
            qb.getRawAndEntities(),
            qb.getCount(),
        ]);

        const active = await this.modelsService.getActive();
        const fingerprints = [...new Set(entities.map((c) => c.fingerprint))];
        const withFeatures = new Set<string>();
        const titles = new Map<string, string>();
        if (fingerprints.length) {
            const rows: unknown = await this.analyses
                .createQueryBuilder("a")
                .select(["a.fingerprint", "a.result"])
                .addSelect(HAS_FEATURES_OF_SIZE, "has_features")
                .setParameter("featureSize", featureSizeOf(active))
                .where("a.fingerprint IN (:...fingerprints)", { fingerprints })
                .getRawMany();
            for (const row of returnedRows(rows, analysisRow)) {
                if (row.has_features) withFeatures.add(row.a_fingerprint);
                const r = row.a_result;
                if (r && !titles.has(row.a_fingerprint)) {
                    const artist = typeof r.artist === "string" ? r.artist : "?";
                    const title = typeof r.title === "string" ? r.title : "?";
                    titles.set(row.a_fingerprint, `${artist} - ${title}`);
                }
            }
        }

        const labels = new Set(active?.metrics?.labels ?? []);

        const items = entities.map((c, i) => ({
            id: c.id,
            userId: c.userId,
            fingerprint: c.fingerprint,
            field: c.field,
            oldValue: c.oldValue,
            newValue: c.newValue,
            status: c.status,
            usedInVersion: c.usedInVersion,
            createdAt: c.createdAt,
            email: rawString(raw[i], "email"),
            track: titles.get(c.fingerprint) ?? null,
            usableForTraining:
                c.field === CorrectionField.Genre &&
                withFeatures.has(c.fingerprint) &&
                labels.has(c.newValue.toLowerCase()),
        }));
        return { items, total, labels: [...labels] };
    }

    async setStatus(id: string, status: CorrectionStatus): Promise<Correction> {
        const correction = await this.corrections.findOne({ where: { id } });
        if (!correction) throw new NotFoundException("Correction not found");
        correction.status = status;
        return this.corrections.save(correction);
    }
}
