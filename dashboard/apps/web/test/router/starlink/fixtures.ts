/**
 * Payloads shaped like the dish's answers, built field by field with the field
 * numbers of its protocol definition (SpaceX.API.Device). The values are made
 * up: nothing here was read off a real dish.
 */

const varint = (value: number | bigint): number[] => {
    let rest = BigInt(value);
    const out: number[] = [];
    while (rest >= 0x80n) {
        out.push(Number((rest & 0x7fn) | 0x80n));
        rest >>= 7n;
    }
    out.push(Number(rest));
    return out;
};

const tag = (num: number, wire: number) => varint(num * 8 + wire);
export const int = (num: number, value: number | bigint) => [...tag(num, 0), ...varint(value)];
export const bytes = (num: number, body: number[]) => [
    ...tag(num, 2),
    ...varint(body.length),
    ...body
];
export const str = (num: number, value: string) => bytes(num, [...Buffer.from(value)]);
export const float = (num: number, value: number) => {
    const raw = Buffer.alloc(4);
    raw.writeFloatLE(value);
    return [...tag(num, 5), ...raw];
};
export const packedFloats = (num: number, values: number[]) =>
    bytes(
        num,
        values.flatMap((value) => {
            const raw = Buffer.alloc(4);
            raw.writeFloatLE(value);
            return [...raw];
        })
    );

/** `Response { dish_get_status = 2004 { ... } }`, with the response id and api version around it. */
export const statusAnswer = (fields: number[]) =>
    Uint8Array.from([...int(1, 7), ...int(3, 1), ...bytes(2004, fields)]);
export const historyAnswer = (fields: number[]) => Uint8Array.from(bytes(2006, fields));

export const outage = (cause: number, startNs: number | bigint, durationNs: number | bigint) =>
    bytes(1009, [...int(1, cause), ...int(2, startNs), ...int(3, durationNs), ...int(4, 1)]);

export const NS = 1_000_000_000n;
