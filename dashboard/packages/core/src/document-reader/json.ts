/**
 * Finding the JSON object in a model's reply.
 *
 * Ported from FJRG2007/orphion's receipt parser, itself a port of
 * bhimrazy/receipt-ocr's parsers.py, which strips a code fence by slicing fixed
 * offsets. That breaks on the replies models actually give: a fence opened and
 * never closed, a `<think>` block before the answer, a sentence of prose around
 * it. So the object is located by balanced-brace scanning instead of assumed.
 */

/** Reasoning models wrap their scratchpad in these before answering. */
const THINK_BLOCK = /<think>[\s\S]*?<\/think>/gi;

/**
 * The first complete JSON object in a model reply.
 * @param reply - The raw reply.
 * @returns The parsed object, or null when the reply holds none.
 */
export function extractJsonObject(reply: string): Record<string, unknown> | null {
    const text = reply.replace(THINK_BLOCK, "").trim();
    if (!text) return null;

    // The first `{` that opens a balanced object. Braces inside strings are
    // skipped, which a naive lastIndexOf("}") gets wrong on any document whose
    // text contains one.
    for (let start = text.indexOf("{"); start !== -1; start = text.indexOf("{", start + 1)) {
        let depth = 0;
        let inString = false;
        let escaped = false;
        for (let index = start; index < text.length; index++) {
            const char = text[index];
            if (inString) {
                if (escaped) escaped = false;
                else if (char === "\\") escaped = true;
                else if (char === '"') inString = false;
                continue;
            }
            if (char === '"') inString = true;
            else if (char === "{") depth++;
            else if (char === "}" && --depth === 0) {
                try {
                    const value: unknown = JSON.parse(text.slice(start, index + 1));
                    if (value && typeof value === "object" && !Array.isArray(value)) {
                        return value as Record<string, unknown>;
                    }
                } catch {
                    // A fenced example inside prose, say: try the next `{`.
                }
                break;
            }
        }
    }
    return null;
}
