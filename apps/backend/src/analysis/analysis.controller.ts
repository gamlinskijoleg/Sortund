import {
    BadRequestException,
    Body,
    Controller,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    ParseUUIDPipe,
    Post,
    Query,
    Sse,
    UploadedFile,
    UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
    ApiBearerAuth,
    ApiBody,
    ApiConsumes,
    ApiOperation,
    ApiProperty,
    ApiPropertyOptional,
    ApiQuery,
    ApiResponse,
    ApiTags,
} from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
    ArrayMaxSize,
    IsArray,
    ValidateNested,
    IsBoolean,
    IsInt,
    IsNotEmpty,
    IsOptional,
    IsString,
    Max,
    MaxLength,
    Min,
    isUUID,
} from "class-validator";
import type { Observable } from "rxjs";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/strategies/jwt.strategy";
import { AnalysisService, MAX_FRAGMENT_BYTES, type JobStreamEvent } from "./analysis.service";
import { NameLookupService } from "./name-lookup.service";

class EnqueueDto {
    @ApiProperty({ description: "Track identifier on the device (media library asset id)" })
    @IsString()
    @MaxLength(255)
    trackId!: string;

    @ApiPropertyOptional({ description: "Original file name; defaults to the uploaded name" })
    @IsOptional()
    @IsString()
    @MaxLength(512)
    filename?: string;

    @ApiPropertyOptional({ description: "Skip the cache and run the models again" })
    @IsOptional()
    @Transform(({ value }) => value === true || value === "true" || value === "1")
    @IsBoolean()
    force?: boolean;

    @ApiPropertyOptional({ description: "The app's cleaned artist (used when not recognised)" })
    @IsOptional()
    @IsString()
    @MaxLength(300)
    artist?: string;

    @ApiPropertyOptional({ description: "The app's cleaned title (used when not recognised)" })
    @IsOptional()
    @IsString()
    @MaxLength(300)
    title?: string;
}

class SimilarDto {
    @ApiProperty()
    @IsString()
    @MaxLength(128)
    fingerprint!: string;

    @ApiProperty({ type: [String], description: "Fingerprints of the user's library to rank" })
    @IsArray()
    @ArrayMaxSize(20000)
    @IsString({ each: true })
    candidates!: string[];

    @ApiPropertyOptional({ default: 20 })
    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(100)
    limit?: number;
}

class NameLookupItemDto {
    @ApiProperty({ description: 'Cleaned file name, e.g. "Cannibal Corpse Encased in Concrete"' })
    @IsString()
    @IsNotEmpty()
    @MaxLength(300)
    query!: string;

    @ApiPropertyOptional({ description: "Covers never take the artist from a catalogue" })
    @IsOptional()
    @IsBoolean()
    isCover?: boolean;

    @ApiPropertyOptional({ description: 'The app\'s own artist side of "Left - Right"' })
    @IsOptional()
    @IsString()
    @MaxLength(300)
    artist?: string;

    @ApiPropertyOptional({ description: 'The app\'s own title side of "Left - Right"' })
    @IsOptional()
    @IsString()
    @MaxLength(300)
    title?: string;
}

class NameLookupDto {
    @ApiProperty({ type: [NameLookupItemDto] })
    @IsArray()
    @ArrayMaxSize(100)
    @ValidateNested({ each: true })
    @Type(() => NameLookupItemDto)
    items!: NameLookupItemDto[];
}

@ApiTags("analysis")
@ApiBearerAuth()
@Controller("analysis")
export class AnalysisController {
    constructor(
        private readonly analysisService: AnalysisService,
        private readonly nameLookupService: NameLookupService
    ) {}

    @Post("jobs")
    @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_FRAGMENT_BYTES } }))
    @ApiConsumes("multipart/form-data")
    @ApiOperation({ summary: "Queue a track fragment (≤ 30 s) for analysis" })
    @ApiBody({
        schema: {
            type: "object",
            required: ["file", "trackId"],
            properties: {
                file: { type: "string", format: "binary" },
                trackId: { type: "string" },
                filename: { type: "string" },
                force: { type: "boolean" },
                artist: { type: "string" },
                title: { type: "string" },
            },
        },
    })
    @ApiResponse({ status: 201, description: "Job queued" })
    @ApiResponse({ status: 403, description: "Monthly limit reached (code LIMIT_EXCEEDED)" })
    enqueue(
        @CurrentUser() user: AuthenticatedUser,
        @UploadedFile() file: Express.Multer.File | undefined,
        @Body() dto: EnqueueDto
    ) {
        if (!file) throw new BadRequestException("file is required");
        return this.analysisService.enqueue(user.id, {
            trackId: dto.trackId,
            filename: dto.filename || file.originalname || "track.mp3",
            payload: file.buffer,
            force: dto.force ?? false,
            hintArtist: dto.artist,
            hintTitle: dto.title,
        });
    }

    @Get("jobs")
    @ApiOperation({ summary: "Status (and results) of jobs; without ids returns the latest jobs" })
    @ApiQuery({ name: "ids", required: false, description: "Comma-separated job ids (max 200)" })
    getJobs(@CurrentUser() user: AuthenticatedUser, @Query("ids") ids?: string) {
        if (!ids) return this.analysisService.recentJobs(user.id);
        const list = ids
            .split(",")
            .map((s) => s.trim())
            .filter((s) => isUUID(s))
            .slice(0, 200);
        return this.analysisService.getJobs(user.id, list);
    }

    @Sse("events")
    @ApiOperation({ summary: "Server-sent events: `job` when a job of the user changes, `ping`" })
    events(@CurrentUser() user: AuthenticatedUser): Observable<JobStreamEvent> {
        return this.analysisService.jobEvents(user.id);
    }

    @Post("jobs/:id/retry")
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: "Re-queue a failed job" })
    retry(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string) {
        return this.analysisService.retry(id, user.id);
    }

    @Get("usage")
    @ApiOperation({ summary: "Analyses used this month and the remaining limit" })
    usage(@CurrentUser() user: AuthenticatedUser) {
        return this.analysisService.usage(user.id);
    }

    @Get("model")
    @ApiOperation({ summary: "Active genre-model version" })
    model() {
        return this.analysisService.modelInfo();
    }

    @Post("similar")
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: "Rank the user's tracks by audio similarity to the given track" })
    similar(@CurrentUser() user: AuthenticatedUser, @Body() dto: SimilarDto) {
        return this.analysisService.similar(
            user.id,
            dto.fingerprint,
            dto.candidates,
            dto.limit ?? 20
        );
    }

    @Post("names")
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: "Artist / title for file names the app could not split offline" })
    async names(@Body() dto: NameLookupDto) {
        return { results: await this.nameLookupService.lookup(dto.items) };
    }
}
