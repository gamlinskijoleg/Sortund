import { Controller, Get } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { Public } from "./common/decorators/public.decorator";

@ApiTags("health")
@Controller()
export class AppController {
    @Public()
    @Get()
    @ApiOperation({ summary: "Health check" })
    health(): string {
        return "Sortund is listening";
    }
}
