/**
 * Big-endian (unless asked otherwise) reads of binary headers. DataView throws a RangeError past the
 * end of the bytes, where plain indexing would hand `undefined` on as if it were data.
 */

function view(bytes: Uint8Array): DataView {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function u8(bytes: Uint8Array, offset: number): number {
    return view(bytes).getUint8(offset);
}

export function u16(bytes: Uint8Array, offset: number, littleEndian = false): number {
    return view(bytes).getUint16(offset, littleEndian);
}

export function u24(bytes: Uint8Array, offset: number): number {
    return (u8(bytes, offset) << 16) | u16(bytes, offset + 1);
}

export function u32(bytes: Uint8Array, offset: number, littleEndian = false): number {
    return view(bytes).getUint32(offset, littleEndian);
}

export function setU32(bytes: Uint8Array, offset: number, value: number, littleEndian = false) {
    view(bytes).setUint32(offset, value, littleEndian);
}

/** ID3v2 size: four bytes of seven bits each. */
export function syncsafe(bytes: Uint8Array, offset: number): number {
    const n = u32(bytes, offset);
    return (
        (((n >>> 24) & 0x7f) << 21) |
        (((n >>> 16) & 0x7f) << 14) |
        (((n >>> 8) & 0x7f) << 7) |
        (n & 0x7f)
    );
}

/** Up to `length` bytes as Latin-1 text (shorter when the bytes end first). */
export function ascii(bytes: Uint8Array, offset: number, length: number): string {
    return String.fromCharCode(...bytes.subarray(offset, offset + length));
}
