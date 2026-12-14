import { ascii, setU32, syncsafe, u16, u24, u32, u8 } from "../../src/utils/bytes";

describe("byte reads", () => {
    const bytes = new Uint8Array([0x12, 0x34, 0x56, 0x78, 0x9a]);

    it("reads big-endian by default and little-endian on request", () => {
        expect(u8(bytes, 4)).toBe(0x9a);
        expect(u16(bytes, 0)).toBe(0x1234);
        expect(u16(bytes, 0, true)).toBe(0x3412);
        expect(u24(bytes, 1)).toBe(0x345678);
        expect(u32(bytes, 1)).toBe(0x3456789a);
        expect(u32(bytes, 0, true)).toBe(0x78563412);
    });

    it("reads relative to a subarray, not to its buffer", () => {
        expect(u16(bytes.subarray(3), 0)).toBe(0x789a);
    });

    it("throws past the end instead of reading undefined", () => {
        expect(() => u8(bytes, 5)).toThrow(RangeError);
        expect(() => u32(bytes, 2)).toThrow(RangeError);
        expect(() => u16(bytes.subarray(0, 2), 1)).toThrow(RangeError);
    });

    it("writes 32-bit values in place", () => {
        const out = new Uint8Array(6);
        setU32(out.subarray(1), 0, 0xdeadbeef);
        setU32(out, 2, 1, true);
        expect([...out]).toEqual([0, 0xde, 1, 0, 0, 0]);
    });

    it("decodes ID3 syncsafe sizes (seven bits per byte)", () => {
        expect(syncsafe(new Uint8Array([0x00, 0x00, 0x02, 0x01]), 0)).toBe(257);
        expect(syncsafe(new Uint8Array([0x7f, 0x7f, 0x7f, 0x7f]), 0)).toBe(2 ** 28 - 1);
    });

    it("reads Latin-1 text, shorter when the bytes end first", () => {
        const text = new Uint8Array([0x66, 0x4c, 0x61, 0x43]);
        expect(ascii(text, 0, 4)).toBe("fLaC");
        expect(ascii(text, 2, 4)).toBe("aC");
    });
});
