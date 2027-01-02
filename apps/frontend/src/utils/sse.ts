/** An event of a server-sent event stream. */
export type ServerEvent = { type: string; data: string };

/** Splits the text of an event stream, which arrives in arbitrary pieces, into its events. */
export function createSseParser(): (chunk: string) => ServerEvent[] {
    let rest = "";
    return (chunk) => {
        const blocks = (rest + chunk).split("\n\n");
        rest = blocks.pop() ?? "";
        return blocks.flatMap((block) => {
            const field = (name: string) =>
                block
                    .split("\n")
                    .find((line) => line.startsWith(`${name}: `))
                    ?.slice(name.length + 2);
            const type = field("event");
            return type ? [{ type, data: field("data") ?? "" }] : [];
        });
    };
}
