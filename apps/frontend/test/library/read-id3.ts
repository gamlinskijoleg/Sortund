import { parseId3 } from "../../src/library/id3";

/** ID3 text encodings: 1 is UTF-16 with a byte order mark, 2 is UTF-16BE, 0 is Latin-1. */
const DECODERS: Record<number, string> = { 0: "latin1", 1: "utf-16", 2: "utf-16be" };

/** Text frames of a tag by id; user-defined ones as "TXXX:<description>". */
export function readId3Text(bytes: Uint8Array): Record<string, string> {
    const result: Record<string, string> = {};
    for (const { id, bytes: frame } of parseId3(bytes)?.frames ?? []) {
        if (!id.startsWith("T")) continue;
        const decoder = new TextDecoder(DECODERS[frame[10]!]);
        const [first = "", second = ""] = decoder.decode(frame.subarray(11)).split("\0");
        if (id === "TXXX") result[`TXXX:${first}`] = second.replace(/^\uFEFF/, "");
        else result[id] = first;
    }
    return result;
}
