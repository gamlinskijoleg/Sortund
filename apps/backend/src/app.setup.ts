import { ValidationPipe } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import type { NextFunction, Request, Response } from "express";
import helmet from "helmet";
import { createServer, type Server } from "http";
import { join } from "path";
import { isPublicPath } from "./common/http/public-surface";

export interface ListenOptions {
    /** Internet-facing port (Tailscale Funnel); 0 picks a free port. */
    publicPort: number;
    /** Admin panel, admin API and Swagger (tailnet only); 0 picks a free port. */
    adminPort: number;
}

export interface RunningApp {
    publicPort: number;
    adminPort: number;
    /** The admin listener; `app.close()` closes only the public one. */
    adminServer: Server;
}

/** Port a listening server is bound to, or null before it listens. */
function boundPort(server: Server): number | null {
    const address = server.address();
    return address !== null && typeof address === "object" ? address.port : null;
}

/**
 * Configures the app (middleware, validation, admin panel, Swagger) and starts both listeners.
 * `main.ts` and the end-to-end tests share it, so the tests see the same HTTP surface as production.
 */
export async function configureAndListen(
    app: NestExpressApplication,
    { publicPort, adminPort }: ListenOptions
): Promise<RunningApp> {
    // ── Two listeners, one app ───────────────────────────────────────────────
    // The public port is exposed to the internet (Tailscale Funnel) and serves only the routes the
    // mobile app needs. The admin API, the admin panel and Swagger answer only on the admin port,
    // which is published to the tailnet only (`tailscale serve`). The check is the first middleware,
    // so blocked requests never reach routing, static files or authentication.
    const adminServer = createServer(app.getHttpAdapter().getInstance());
    app.use((req: Request, res: Response, next: NextFunction) => {
        if (req.socket.localPort === boundPort(adminServer) || isPublicPath(req.path)) {
            next();
            return;
        }
        res.status(404).json({ statusCode: 404, message: "Not Found" });
    });

    // ── Body size ─────────────────────────────────────────────────────────────
    // Express defaults to 100 KB, which rejects large /sync and /analysis/similar payloads.
    app.useBodyParser("json", { limit: "5mb" });

    // ── Security headers ──────────────────────────────────────────────────────
    app.use(helmet());

    // Trust the first proxy hop so req.ip resolves correctly behind nginx / Docker.
    app.getHttpAdapter().getInstance().set("trust proxy", 1);

    // ── CORS ──────────────────────────────────────────────────────────────────
    app.enableCors();

    // ── Validation ────────────────────────────────────────────────────────────
    app.useGlobalPipes(
        new ValidationPipe({
            // Strip unknown properties from incoming DTOs.
            whitelist: true,
            // Reject requests that contain properties not in the DTO.
            forbidNonWhitelisted: true,
            // Auto-transform plain objects to DTO class instances.
            transform: true,
        })
    );

    // ── Admin web panel (static files, talks to the same REST API) ───────────
    app.useStaticAssets(join(__dirname, "..", "..", "public", "admin"), { prefix: "/admin" });

    // ── Swagger ───────────────────────────────────────────────────────────────
    const swaggerConfig = new DocumentBuilder()
        .setTitle("Sortund API")
        .setDescription("REST API documentation")
        .setVersion("1.0")
        .addBearerAuth()
        .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup("api/docs", app, document);

    await app.listen(publicPort);
    // Same Express instance (same routes, DB pool and queue) on the admin port.
    await new Promise<void>((resolve) => adminServer.listen(adminPort, resolve));

    const publicServer: Server = app.getHttpServer();
    return {
        publicPort: boundPort(publicServer) ?? publicPort,
        adminPort: boundPort(adminServer) ?? adminPort,
        adminServer,
    };
}
