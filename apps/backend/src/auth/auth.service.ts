import {
    ForbiddenException,
    HttpException,
    HttpStatus,
    Injectable,
    NotFoundException,
    UnauthorizedException,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import * as bcrypt from "bcrypt";
import { randomUUID } from "crypto";
import { durationMs } from "./duration";
import { UsersService } from "../users/users.service";
import { SessionsService } from "../sessions/sessions.service";
import { deviceInfoFromHeaders } from "../sessions/device-info";
import { canManageSessions, manageableFrom } from "../sessions/session-policy";
import { User } from "../users/entities/user.entity";
import { RegisterDto } from "./dto/register.dto";
import { remainingLockMs } from "./login-lockout";

/** bcrypt hash of a random string, compared against when the e-mail is unknown. */
const DUMMY_PASSWORD_HASH = "$2b$12$cb6fMYZE4rVlMiggofyeQOqG.9C.6ykENU9blUckuj76a6MhTGNue";

function tooManyAttempts(waitMs: number): HttpException {
    const retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1000));
    return new HttpException(
        { statusCode: 429, message: "Too many failed login attempts", retryAfterSeconds },
        HttpStatus.TOO_MANY_REQUESTS
    );
}

/** What a session is created from: the client's address and its device headers. */
export type ClientRequest = Pick<Request, "headers" | "ip">;

export interface TokenPair {
    accessToken: string;
    refreshToken: string;
}

/** One signed-in device as the app's device list shows it. */
export interface SessionView {
    id: string;
    deviceModel: string | null;
    deviceOs: string | null;
    deviceType: string | null;
    createdAt: string;
    lastUsedAt: string;
    current: boolean;
}

export interface SessionList {
    /** From this moment the current session may end the other ones (see session-policy.ts). */
    manageableFrom: string;
    sessions: SessionView[];
}

@Injectable()
export class AuthService {
    constructor(
        private readonly usersService: UsersService,
        private readonly sessionsService: SessionsService,
        private readonly jwtService: JwtService,
        private readonly configService: ConfigService
    ) {}

    // ── Public methods ───────────────────────────────────────────────────────

    async register(dto: RegisterDto, req: ClientRequest): Promise<TokenPair> {
        const user = await this.usersService.create(dto.email, dto.password);
        return this.issueSession(user, req);
    }

    async login(user: User, req: ClientRequest): Promise<TokenPair> {
        return this.issueSession(user, req);
    }

    /**
     * Validates email + password. Returns the User if valid, null otherwise.
     * Called by AuthController.login.
     */
    async validateUser(email: string, password: string): Promise<User | null> {
        const user = await this.usersService.findByEmail(email.trim().toLowerCase());
        if (!user) {
            // Same bcrypt cost as for a real account, so response time does not reveal which
            // e-mails are registered.
            await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
            return null;
        }

        // A locked account is refused before the password is checked: guesses made during the
        // lock reveal nothing (see login-lockout.ts).
        const waitMs = remainingLockMs(user.lockedUntil, new Date());
        if (waitMs > 0) throw tooManyAttempts(waitMs);

        const matches = await bcrypt.compare(password, user.passwordHash);
        if (!matches) {
            const { lockedUntil } = await this.usersService.registerFailedLogin(user.id);
            if (lockedUntil) throw tooManyAttempts(lockedUntil.getTime() - Date.now());
            return null;
        }
        if (user.failedLoginCount > 0 || user.lockedUntil) {
            await this.usersService.resetFailedLogins(user.id);
        }
        // Checked after the password, so a wrong guess cannot tell whether an account is blocked.
        if (user.isBlocked) throw new ForbiddenException("Account is blocked");
        return user;
    }

    /**
     * Issue a rotated access + refresh token pair for an existing session.
     * Rotation is atomic on the expected refresh-token hash so concurrent replays cannot both pass.
     */
    async refresh(
        userId: string,
        sessionId: string,
        expectedRefreshToken: string,
        req: ClientRequest
    ): Promise<TokenPair> {
        const user = await this.usersService.findById(userId);
        if (!user) throw new UnauthorizedException();
        if (user.isBlocked) {
            await this.sessionsService.delete(sessionId);
            throw new ForbiddenException("Account is blocked");
        }

        const refreshExpiresIn = this.configService.getOrThrow<string>("JWT_REFRESH_EXPIRES_IN");
        const expiresAt = new Date(Date.now() + durationMs(refreshExpiresIn));

        const [accessToken, refreshToken] = await Promise.all([
            this.signAccess(user.id, user.email, sessionId),
            this.signRefresh(user.id, sessionId, refreshExpiresIn),
        ]);

        // Rotate atomically — only succeeds if the session still holds `expectedRefreshToken`.
        const rotated = await this.sessionsService.rotate(
            sessionId,
            userId,
            expectedRefreshToken,
            refreshToken,
            expiresAt,
            deviceInfoFromHeaders(req.headers)
        );
        if (!rotated) {
            const existing = await this.sessionsService.findById(sessionId);
            if (existing) {
                // Concurrent replay of a single-use refresh token: revoke the session.
                await this.sessionsService.delete(sessionId);
                throw new UnauthorizedException("Refresh token reuse detected");
            }
            throw new UnauthorizedException("Session expired or not found");
        }

        return { accessToken, refreshToken };
    }

    async logout(sessionId: string): Promise<void> {
        await this.sessionsService.delete(sessionId);
    }

    /** The user's devices; the current one first. */
    async listSessions(userId: string, currentSessionId: string): Promise<SessionList> {
        const now = new Date();
        const sessions = await this.sessionsService.findActiveByUser(userId, now);
        const current = sessions.find((s) => s.id === currentSessionId);
        if (!current) throw new UnauthorizedException("Session expired or not found");
        const views = sessions.map((s): SessionView => ({
            id: s.id,
            deviceModel: s.deviceModel,
            deviceOs: s.deviceOs,
            deviceType: s.deviceType,
            createdAt: s.createdAt.toISOString(),
            lastUsedAt: (s.lastUsedAt ?? s.createdAt).toISOString(),
            current: s.id === currentSessionId,
        }));
        views.sort((a, b) => Number(b.current) - Number(a.current));
        return { manageableFrom: manageableFrom(current.createdAt).toISOString(), sessions: views };
    }

    /** Ends another session of the user; the current one ends with `logout`. */
    async revokeSession(userId: string, currentSessionId: string, id: string): Promise<void> {
        if (id === currentSessionId) throw new NotFoundException("Use /auth/logout");
        await this.assertMayManage(currentSessionId);
        const deleted = await this.sessionsService.deleteOwned(userId, id);
        if (!deleted) throw new NotFoundException("Session not found");
    }

    /** Ends every session of the user except the current one. */
    async revokeOtherSessions(userId: string, currentSessionId: string): Promise<number> {
        await this.assertMayManage(currentSessionId);
        return this.sessionsService.deleteOthers(userId, currentSessionId);
    }

    // ── Private helpers ──────────────────────────────────────────────────────

    /** Refuses with 403 SESSION_TOO_NEW while the current session is younger than a day. */
    private async assertMayManage(currentSessionId: string): Promise<void> {
        const current = await this.sessionsService.findById(currentSessionId);
        if (!current) throw new UnauthorizedException("Session expired or not found");
        if (!canManageSessions(current.createdAt, new Date())) {
            throw new ForbiddenException({
                statusCode: 403,
                code: "SESSION_TOO_NEW",
                message: "This session is too new to end other sessions",
                manageableFrom: manageableFrom(current.createdAt).toISOString(),
            });
        }
    }

    /**
     * Create a brand-new session and return the initial token pair.
     * We pre-generate the sessionId so we can embed it in both JWTs and the
     * session row in a single step (no two-round-trip DB dance).
     */
    private async issueSession(user: User, req: ClientRequest): Promise<TokenPair> {
        const sessionId = randomUUID();
        const refreshExpiresIn = this.configService.getOrThrow<string>("JWT_REFRESH_EXPIRES_IN");
        const expiresAt = new Date(Date.now() + durationMs(refreshExpiresIn));

        const [accessToken, refreshToken] = await Promise.all([
            this.signAccess(user.id, user.email, sessionId),
            this.signRefresh(user.id, sessionId, refreshExpiresIn),
        ]);

        await this.sessionsService.create({
            id: sessionId,
            userId: user.id,
            refreshToken,
            expiresAt,
            userAgent: req.headers["user-agent"],
            ipAddress: req.ip,
            device: deviceInfoFromHeaders(req.headers),
        });

        return { accessToken, refreshToken };
    }

    private signAccess(userId: string, email: string, sessionId: string) {
        return this.jwtService.signAsync(
            // jti makes every token unique even when two are issued within the same second.
            { sub: userId, email, sessionId, jti: randomUUID() },
            {
                secret: this.configService.getOrThrow<string>("JWT_SECRET"),
                expiresIn:
                    durationMs(this.configService.get<string>("JWT_EXPIRES_IN", "15m")) / 1000,
            }
        );
    }

    private signRefresh(userId: string, sessionId: string, expiresIn: string) {
        return this.jwtService.signAsync(
            { sub: userId, sessionId, jti: randomUUID() },
            {
                secret: this.configService.getOrThrow<string>("JWT_REFRESH_SECRET"),
                expiresIn: durationMs(expiresIn) / 1000,
            }
        );
    }
}
