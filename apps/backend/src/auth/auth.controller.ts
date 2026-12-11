import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    ParseUUIDPipe,
    Post,
    Req,
    UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";
import { AuthService } from "./auth.service";
import { RegisterDto } from "./dto/register.dto";
import { LoginDto } from "./dto/login.dto";
import { Public } from "../common/decorators/public.decorator";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { LocalAuthGuard } from "../common/guards/local-auth.guard";
import { JwtRefreshGuard } from "../common/guards/jwt-refresh.guard";
import type { User } from "../users/entities/user.entity";
import type { AuthenticatedUser } from "./strategies/jwt.strategy";

/** Stricter rate limit for auth endpoints: 10 requests per minute. */
const AUTH_THROTTLE = { default: { limit: 10, ttl: 60_000 } };

@ApiTags("auth")
@Controller("auth")
export class AuthController {
    constructor(private readonly authService: AuthService) {}

    // ── Public endpoints ─────────────────────────────────────────────────────

    @Public()
    @Throttle(AUTH_THROTTLE)
    @Post("register")
    @ApiOperation({ summary: "Register a new user" })
    @ApiResponse({ status: 201, description: "Returns access + refresh tokens." })
    @ApiResponse({ status: 409, description: "Email already registered." })
    register(@Body() dto: RegisterDto, @Req() req: Request) {
        return this.authService.register(dto, req);
    }

    @Public()
    @Throttle(AUTH_THROTTLE)
    @UseGuards(LocalAuthGuard)
    @Post("login")
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: "Login with email + password" })
    @ApiResponse({ status: 200, description: "Returns access + refresh tokens." })
    @ApiResponse({ status: 401, description: "Invalid credentials." })
    // LoginDto is consumed by LocalStrategy; document it for Swagger
    login(
        @CurrentUser() user: User,
        @Req() req: Request & { body: LoginDto },
        // LoginDto param is included so Swagger can reflect the request body schema
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        @Body() _dto: LoginDto
    ) {
        return this.authService.login(user, req);
    }

    @Public()
    @UseGuards(JwtRefreshGuard)
    @Post("refresh")
    @HttpCode(HttpStatus.OK)
    @ApiBearerAuth()
    @ApiOperation({ summary: "Rotate tokens using a refresh token" })
    @ApiResponse({ status: 200, description: "Returns a new access + refresh token pair." })
    @ApiResponse({ status: 401, description: "Invalid or expired refresh token." })
    refresh(@CurrentUser() user: { id: string; sessionId: string }, @Req() req: Request) {
        return this.authService.refresh(user.id, user.sessionId, req);
    }

    // ── Protected endpoints ──────────────────────────────────────────────────

    @Get("me")
    @ApiBearerAuth()
    @ApiOperation({ summary: "Get the current authenticated user" })
    @ApiResponse({ status: 200 })
    me(@CurrentUser() user: AuthenticatedUser) {
        return { id: user.id, email: user.email, sessionId: user.sessionId };
    }

    @Post("logout")
    @HttpCode(HttpStatus.OK)
    @ApiBearerAuth()
    @ApiOperation({ summary: "Logout current session" })
    async logout(@CurrentUser() user: AuthenticatedUser) {
        await this.authService.logout(user.sessionId);
        return { message: "Logged out successfully" };
    }

    @Get("sessions")
    @ApiBearerAuth()
    @ApiOperation({ summary: "Devices signed in to this account (current one first)" })
    @ApiResponse({ status: 200 })
    sessions(@CurrentUser() user: AuthenticatedUser) {
        return this.authService.listSessions(user.id, user.sessionId);
    }

    @Delete("sessions")
    @HttpCode(HttpStatus.OK)
    @ApiBearerAuth()
    @ApiOperation({ summary: "End all other sessions (this device stays signed in)" })
    @ApiResponse({ status: 403, description: "SESSION_TOO_NEW: this session is under 24 h old." })
    async logoutOthers(@CurrentUser() user: AuthenticatedUser) {
        const ended = await this.authService.revokeOtherSessions(user.id, user.sessionId);
        return { ended };
    }

    @Delete("sessions/:id")
    @HttpCode(HttpStatus.OK)
    @ApiBearerAuth()
    @ApiOperation({ summary: "End one other session" })
    @ApiResponse({ status: 403, description: "SESSION_TOO_NEW: this session is under 24 h old." })
    @ApiResponse({ status: 404, description: "No such session (or it is the current one)." })
    async logoutSession(
        @CurrentUser() user: AuthenticatedUser,
        @Param("id", new ParseUUIDPipe()) id: string
    ) {
        await this.authService.revokeSession(user.id, user.sessionId, id);
        return { message: "Session terminated" };
    }
}
