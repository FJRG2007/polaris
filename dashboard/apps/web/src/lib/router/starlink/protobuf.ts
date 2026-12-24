/**
 * The few bytes of protobuf the Starlink dish's local API needs, read and
 * written by hand. Pulling in a protobuf runtime and generated classes for four
 * messages would be more code to audit than this file, and the dish's schema is
 * only ever read field by field: an unknown field is skipped, never an error.
 */

export class ProtoError extends Error {}

export interface Field {
    readonly num: number;
    readonly wire: number;
    /** Wire 0. */
    readonly varint: bigint | null;
    /** Wire 1, 2 and 5: the raw bytes of the value. */
    readonly bytes: Uint8Array | null;
}

function readVarint(buf: Uint8Array, at: number): [bigint, number] {
    let value = 0n;
    for (let shift = 0n, i = at; i < buf.length && shift < 70n; i += 1, shift += 7n) {
        const byte = buf[i] ?? 0;
        value |= BigInt(byte & 0x7f) << shift;
        if ((byte & 0x80) === 0) return [BigInt.asUintN(64, value), i + 1];
    }
    throw new ProtoError("truncated varint");
}

/** Every field of one message, in order. Groups are refused: the dish sends none. */
export function readFields(buf: Uint8Array): Field[] {
    const fields: Field[] = [];
    let at = 0;
    while (at < buf.length) {
        const [tag, afterTag] = readVarint(buf, at);
        const num = Number(tag >> 3n);
        const wire = Number(tag & 7n);
        at = afterTag;
        if (num === 0) throw new ProtoError("field number 0");
        if (wire === 0) {
            const [varint, next] = readVarint(buf, at);
            fields.push({ num, wire, varint, bytes: null });
            at = next;
            continue;
        }
        let length: number;
        if (wire === 1) length = 8;
        else if (wire === 5) length = 4;
        else if (wire === 2) {
            const [size, next] = readVarint(buf, at);
            if (size > BigInt(buf.length)) throw new ProtoError("length past the message");
            length = Number(size);
            at = next;
        } else throw new ProtoError(`wire type ${wire}`);
        if (at + length > buf.length) throw new ProtoError("truncated field");
        fields.push({ num, wire, varint: null, bytes: buf.subarray(at, at + length) });
        at += length;
    }
    return fields;
}

export function last(fields: readonly Field[], num: number): Field | undefined {
    for (let i = fields.length - 1; i >= 0; i -= 1) if (fields[i]?.num === num) return fields[i];
    return undefined;
}

export const message = (fields: readonly Field[], num: number): Field[] | null => {
    const field = last(fields, num);
    return field?.bytes && field.wire === 2 ? readFields(field.bytes) : null;
};

export function text(fields: readonly Field[], num: number): string | null {
    const field = last(fields, num);
    return field?.bytes && field.wire === 2 ? new TextDecoder().decode(field.bytes) : null;
}

/** An unsigned varint as a number; precision past 2^53 is not needed for anything read here. */
export function uint(fields: readonly Field[], num: number): number | null {
    const field = last(fields, num);
    return field?.varint != null ? Number(field.varint) : null;
}

export function int(fields: readonly Field[], num: number): number | null {
    const field = last(fields, num);
    return field?.varint != null ? Number(BigInt.asIntN(64, field.varint)) : null;
}

export function bool(fields: readonly Field[], num: number): boolean | null {
    const value = uint(fields, num);
    return value === null ? null : value !== 0;
}

function floatOf(bytes: Uint8Array, at = 0): number {
    return new DataView(bytes.buffer, bytes.byteOffset + at, 4).getFloat32(0, true);
}

/** A float field; NaN and infinities (the dish's "no value") read as null. */
export function float(fields: readonly Field[], num: number): number | null {
    const field = last(fields, num);
    if (!field?.bytes || field.wire !== 5) return null;
    const value = floatOf(field.bytes);
    return Number.isFinite(value) ? value : null;
}

/** A repeated float, packed (proto3's default) or one field per element. */
export function floats(fields: readonly Field[], num: number): number[] {
    const out: number[] = [];
    for (const field of fields) {
        if (field.num !== num || !field.bytes) continue;
        if (field.wire === 5) out.push(floatOf(field.bytes));
        else if (field.wire === 2) {
            for (let at = 0; at + 4 <= field.bytes.length; at += 4) out.push(floatOf(field.bytes, at));
        }
    }
    return out;
}

export const all = (fields: readonly Field[], num: number): Field[][] =>
    fields.flatMap((field) =>
        field.num === num && field.wire === 2 && field.bytes ? [readFields(field.bytes)] : []
    );

function varintBytes(value: number): number[] {
    const out: number[] = [];
    let rest = value;
    while (rest >= 0x80) {
        out.push((rest % 0x80) | 0x80);
        rest = Math.floor(rest / 0x80);
    }
    out.push(rest);
    return out;
}

/** A message whose only content is one empty sub-message: `Request { get_status {} }`. */
export function emptyRequest(field: number): Uint8Array {
    return Uint8Array.from([...varintBytes(field * 8 + 2), 0]);
}
