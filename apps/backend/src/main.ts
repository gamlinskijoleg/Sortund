import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module";
import { configureAndListen } from "./app.setup";

async function bootstrap() {
    const app = await NestFactory.create<NestExpressApplication>(AppModule);
    const { publicPort, adminPort, adminServer } = await configureAndListen(app, {
        publicPort: Number(process.env.PORT ?? 3000),
        adminPort: Number(process.env.ADMIN_PORT ?? 3001),
    });
    app.enableShutdownHooks();
    process.once("SIGTERM", () => adminServer.close());

    console.log(`Public API (app):       http://localhost:${publicPort}`);
    console.log(`Admin panel:            http://localhost:${adminPort}/admin/`);
    console.log(`Swagger docs:           http://localhost:${adminPort}/api/docs`);
}

void bootstrap();
