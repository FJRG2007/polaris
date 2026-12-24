/**
 * The few bits of protocol buffers the TV protocols need.
 *
 * Google Cast and the Android TV remote speak protobuf over TLS; each message
 * is a handful of varints, strings and nested messages, so a field reader and
 * writer is shorter than a dependency and has nothing to keep patched.
 *
 * Pure.
 */

export type Field =
    | { readonly no: number; readonly wire: 0; readonly value: number }
    | { readonly no: number; readonly wire: 2; readonly value: Uint8Array };

export function varint(value: number): number[] {
    const out: number[] = [];
    let rest = Math.floor(value);
    while (rest >= 0x80) {
        out.push((rest % 0x80) | 0x80);
        rest = Math.floor(rest / 0x80);
    }
    out.push(rest);
    return out;
}

/** The varint at `at`, and where the next byte is, or null when it is cut off. */
export function readVarint(bytes: Uint8Array, at: number): { value: number; next: number } | null {
    let value = 0;
    let scale = 1;
    for (let i = at; i < bytes.length && i < at + 10; i++) {
        const byte = bytes[i]!;
        value += (byte & 0x7f) * scale;
        if ((byte & 0x80) === 0) return { value, next: i + 1 };
        scale *= 0x80;
    }
    return null;
}

const text = new TextEncoder();
const plain = new TextDecoder();

export const enc = {
    uint(no: number, value: number): number[] {
        return [...varint(no * 8), ...varint(value)];
    },
    bool(no: number, value: boolean): number[] {
        return enc.uint(no, value ? 1 : 0);
    },
    bytes(no: number, value: Uint8Array | readonly number[]): number[] {
        return [...varint(no * 8 + 2), ...varint(value.length), ...value];
    },
    string(no: number, value: string): number[] {
        return enc.bytes(no, text.encode(value));
    },
    message(no: number, body: readonly number[]): number[] {
        return enc.bytes(no, body);
    }
};

/** Every field of one message. Groups and fixed-width fields are skipped by
 *  length; anything malformed ends the read with what was found so far. */
export function decode(bytes: Uint8Array): Field[] {
    const fields: Field[] = [];
    let at = 0;
    while (at < bytes.length) {
        const tag = readVarint(bytes, at);
        if (!tag) break;
        at = tag.next;
        const no = Math.floor(tag.value / 8);
        const wire = tag.value % 8;
        if (wire === 0) {
            const value = readVarint(bytes, at);
            if (!value) break;
            at = value.next;
            fields.push({ no, wire: 0, value: value.value });
        } else if (wire === 2) {
            const length = readVarint(bytes, at);
            if (!length || length.next + length.value > bytes.length) break;
            fields.push({ no, wire: 2, value: bytes.subarray(length.next, length.next + length.value) });
            at = length.next + length.value;
        } else if (wire === 1) at += 8;
        else if (wire === 5) at += 4;
        else break;
    }
    return fields;
}

export function firstUint(fields: readonly Field[], no: number): number | null {
    const found = fields.find((field) => field.no === no && field.wire === 0);
    return found && found.wire === 0 ? found.value : null;
}

export function firstBytes(fields: readonly Field[], no: number): Uint8Array | null {
    const found = fields.find((field) => field.no === no && field.wire === 2);
    return found && found.wire === 2 ? found.value : null;
}

export function firstString(fields: readonly Field[], no: number): string | null {
    const bytes = firstBytes(fields, no);
    return bytes ? plain.decode(bytes) : null;
}

/** Split a stream of varint-length-prefixed messages: whole ones, and what is
 *  left over until more arrives. */
export function splitDelimited(buffer: Uint8Array): { messages: Uint8Array[]; rest: Uint8Array } {
    const messages: Uint8Array[] = [];
    let at = 0;
    for (;;) {
        const length = readVarint(buffer, at);
        if (!length || length.next + length.value > buffer.length) break;
        messages.push(buffer.subarray(length.next, length.next + length.value));
        at = length.next + length.value;
    }
    return { messages, rest: buffer.subarray(at) };
}

export function delimited(body: readonly number[]): Buffer {
    return Buffer.from([...varint(body.length), ...body]);
}
