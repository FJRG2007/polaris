/**
 * What "Run test" starts a trigger with, and where that came from: the sample
 * pinned on the trigger, else the data of the last real firing, else the
 * example the trigger declares, else just the mark of a test. Pure, so the
 * editor and the server read one rule.
 */

export type TestInputSource = "pinned" | "lastRun" | "sample" | "bare";

export interface TestInput {
    readonly source: TestInputSource;
    readonly data: Record<string, unknown>;
}

/** A pinned sample as trigger data: an object as it is, anything else under `value`. */
export function pinnedCause(pinned: unknown): Record<string, unknown> {
    return isObject(pinned) ? { ...pinned } : { value: pinned };
}

function isObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function resolveTestInput(found: {
    /** The trigger's pinned sample; `undefined` when it has none (a pinned `null` is a sample). */
    pinned?: unknown;
    /** The data the trigger's newest real run started with. */
    lastFiring?: unknown;
    /** The example its node declares. */
    sample?: unknown;
}): TestInput {
    if (found.pinned !== undefined) return { source: "pinned", data: pinnedCause(found.pinned) };
    if (isObject(found.lastFiring) && Object.keys(found.lastFiring).length > 0)
        return { source: "lastRun", data: { ...found.lastFiring } };
    if (isObject(found.sample)) return { source: "sample", data: { ...found.sample } };
    return { source: "bare", data: { kind: "test" } };
}

export type ParsedTestData =
    | { readonly ok: true; readonly data: Record<string, unknown> }
    | { readonly ok: false; readonly reason: "invalid" | "notObject" | "tooLarge" };

/** The text of the editable test data as trigger data: only a JSON object that fits the pin limit starts a run. */
export function parseTestData(text: string, maxBytes: number): ParsedTestData {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return { ok: false, reason: "invalid" };
    }
    if (!isObject(value)) return { ok: false, reason: "notObject" };
    if (new TextEncoder().encode(text).length > maxBytes) return { ok: false, reason: "tooLarge" };
    return { ok: true, data: value };
}
