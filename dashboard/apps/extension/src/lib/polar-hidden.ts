/**
 * What Polar must never read back: the values this extension typed into a page
 * from the vault, taken out of everything a page read or snapshot returns.
 *
 * Kept in the worker's memory only, like the vault key itself. A password box
 * and any box the vault filled are masked by the page script on their own
 * (`page-agent.ts`), which holds even after the worker forgot.
 */

export const HIDDEN_MARK = "[hidden]";

/** Shorter values are too common in ordinary text to take out. */
const SHORTEST = 3;
/** The shortest start of a value still taken out where a text was cut off. */
const SHORTEST_PART = 4;
/** Values kept; the oldest go first. */
const MOST = 100;

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A value in the shapes a page hands it back in: as typed, with its spaces
 *  collapsed, and inside an address. */
function shapesOf(value: string): string[] {
    const flat = value.replace(/\s+/g, " ").trim();
    let encoded = value;
    try {
        encoded = encodeURIComponent(value);
    } catch {
        encoded = value;
    }
    return [value, flat, encoded, encoded.replace(/%20/g, "+")];
}

export class Hidden {
    private readonly values = new Set<string>();

    add(values: ReadonlyArray<string | null | undefined>): void {
        for (const value of values) {
            if (!value || value.length < SHORTEST) continue;
            for (const shape of shapesOf(value)) {
                if (shape.length >= SHORTEST) this.values.add(shape);
            }
        }
        for (const value of this.values) {
            if (this.values.size <= MOST) break;
            this.values.delete(value);
        }
    }

    get active(): boolean {
        return this.values.size > 0;
    }

    /** `text` with every filled value replaced. Case does not matter: a site
     *  lowercases an email before it shows it. */
    scrub(text: string): string {
        if (this.values.size === 0) return text;
        const longest = [...this.values].sort((a, b) => b.length - a.length);
        let out = text.replace(new RegExp(longest.map(escape).join("|"), "gi"), HIDDEN_MARK);
        // A read or a name cut off in the middle of a value leaves its start.
        const cut = out.endsWith("...") ? "..." : "";
        const body = out.slice(0, out.length - cut.length);
        const lower = body.toLowerCase();
        for (const value of longest) {
            for (let size = value.length - 1; size >= SHORTEST_PART; size -= 1) {
                if (!lower.endsWith(value.slice(0, size).toLowerCase())) continue;
                out = `${body.slice(0, -size)}${HIDDEN_MARK}${cut}`;
                return out;
            }
        }
        return out;
    }
}
