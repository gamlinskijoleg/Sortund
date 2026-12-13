import { ApiProperty } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
    IsEmail,
    IsString,
    Matches,
    MaxLength,
    MinLength,
    registerDecorator,
    type ValidationOptions,
} from "class-validator";

/** Validates UTF-8 byte length (bcrypt silently truncates passwords beyond 72 UTF-8 bytes). */
function MaxUtf8Bytes(maxBytes: number, options?: ValidationOptions) {
    return (target: object, propertyName: string) => {
        registerDecorator({
            name: "maxUtf8Bytes",
            target: target.constructor,
            propertyName,
            options: {
                message: `${propertyName} must be at most ${maxBytes} bytes in UTF-8`,
                ...options,
            },
            validator: {
                validate: (value: unknown) =>
                    typeof value === "string" && Buffer.byteLength(value, "utf8") <= maxBytes,
            },
        });
    };
}

export class RegisterDto {
    @ApiProperty({ example: "user@example.com" })
    @Transform(({ value }: { value: unknown }) =>
        typeof value === "string" ? value.trim().toLowerCase() : value
    )
    @IsEmail({}, { message: "email must be a valid email address" })
    @MaxLength(255)
    email!: string;

    @ApiProperty({
        example: "StrongPass1",
        minLength: 8,
        maxLength: 72,
        description: "8–72 UTF-8 bytes, at least one letter and one digit.",
    })
    @IsString()
    @MinLength(8, { message: "password must be at least 8 characters long" })
    @MaxUtf8Bytes(72)
    @Matches(/\p{L}/u, { message: "password must contain at least one letter" })
    @Matches(/\d/, { message: "password must contain at least one digit" })
    password!: string;
}
