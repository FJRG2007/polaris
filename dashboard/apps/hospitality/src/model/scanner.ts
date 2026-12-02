/**
 * Telling a barcode scanner from a person at the keyboard. A USB or Bluetooth
 * scanner in keyboard mode ("key wedge") types the code it read and presses
 * Enter, all within a few milliseconds a key; a person, however quick, leaves
 * well over that between keys. So a run of keys that came in faster than
 * `MAX_GAP_MS` each and ended in Enter is a scan; anything slower is typing and
 * is forgotten.
 *
 * Pure: the screen feeds it each key with the time it came, and acts on the
 * code it hands back.
 */

/** The longest pause between two keys of one scan. Scanners send a key every
 *  2-30 ms (Bluetooth ones toward the slow end); nobody types two keys inside it. */
export const MAX_GAP_MS = 50;

/** The shortest code taken as a scan: EAN-8 is eight, a short SKU four. Fewer
 *  keys that fast are a stray double tap, not a code. */
export const MIN_CODE_LENGTH = 4;

/** Longer than any barcode a till scans (GS1-128 tops out at 48). */
export const MAX_CODE_LENGTH = 64;

export interface ScanState {
    readonly code: string;
    /** When the last key of the run came, in ms; null before the first. */
    readonly at: number | null;
}

export const NO_SCAN: ScanState = { code: "", at: null };

/**
 * One key into the detector: the state it leaves and, on the Enter that ends
 * a scan, the code read. `key` is `KeyboardEvent.key`.
 */
export function scanKey(state: ScanState, key: string, at: number): { state: ScanState; code: string | null } {
    const quick = state.at !== null && at >= state.at && at - state.at <= MAX_GAP_MS;
    if (key === "Enter") {
        const code = quick && state.code.length >= MIN_CODE_LENGTH ? state.code : null;
        return { state: NO_SCAN, code };
    }
    // Only single printable characters make a code; Shift and the like are passed over.
    if (key.length !== 1) return { state: key === "Shift" ? state : NO_SCAN, code: null };
    // A pause longer than a scanner's starts the run again from this key.
    const before = quick ? state.code : "";
    if (before.length >= MAX_CODE_LENGTH) return { state: NO_SCAN, code: null };
    return { state: { code: before + key, at }, code: null };
}
