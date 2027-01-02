import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AnalysisJob } from "./entities/analysis-job.entity";
import { TrackAnalysis } from "./entities/track-analysis.entity";
import { NameLookup } from "./entities/name-lookup.entity";
import { NameLookupService } from "./name-lookup.service";
import { AnalysisService } from "./analysis.service";
import { AnalysisProcessor } from "./analysis.processor";
import { AnalysisController } from "./analysis.controller";
import { JobEvents } from "./job-events";
import { PushService } from "./push.service";
import { UsersModule } from "../users/users.module";
import { ModelsModule } from "../models/models.module";

@Module({
    imports: [
        TypeOrmModule.forFeature([AnalysisJob, TrackAnalysis, NameLookup]),
        UsersModule,
        ModelsModule,
    ],
    controllers: [AnalysisController],
    providers: [AnalysisService, AnalysisProcessor, JobEvents, PushService, NameLookupService],
    exports: [AnalysisService],
})
export class AnalysisModule {}
