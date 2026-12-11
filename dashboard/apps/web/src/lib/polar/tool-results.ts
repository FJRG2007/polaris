/**
 * Tool results that are drawn as they are, so the model does not have to
 * write them out again: the forecast `polar_weather` read is the weather card,
 * and a Polaris tool whose structured answer holds a list of records (tasks,
 * events, files, notes, search hits) is a list under the step. The tool's
 * answer to the model says so (`SHOWN_NOTE`), and the model is left to add a
 * sentence instead of every item - the output tokens a list costs.
 *
 * Pure; shared by the server (the note) and the browser (drawing the result).
 */

import { readUiTree, type UiTree } from "@/lib/polar/ui-tree";
import { POLAR_VISUAL_TOOL, polarVisualSchema, type PolarVisual } from "@/lib/polar/visuals";

/** Added to a tool's answer to the model when its result is drawn. */
export const SHOWN_NOTE =
    "The person already sees this list drawn under this step: do not repeat its items; answer what they asked in a sentence or two.";

/** Most records one result draws. */
const LISTED_MAX = 50;

const TITLE_KEYS = ["name", "title", "subject", "summary", "filename", "label", "path", "url"] as const;
const DETAIL_KEYS = ["reference", "dueDate", "due", "start", "date", "when", "from", "list", "space", "folder", "snippet"] as const;
const BADGE_KEYS = ["status", "state", "priority"] as const;

function text(value: unknown): string | null {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    return null;
}

function first(record: Record<string, unknown>, keys: readonly string[]): string | null {
    for (const key of keys) {
        const found = text(record[key]);
        if (found) return found;
    }
    return null;
}

/** The list a tool result holds, as a layout, or null when it holds none. */
export function listTreeOf(output: unknown): UiTree | null {
    const data = (output as { data?: unknown } | null)?.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const records = Object.values(data).find(
        (value): value is Record<string, unknown>[] =>
            Array.isArray(value) &&
            value.length > 0 &&
            value.every((entry) => entry && typeof entry === "object" && !Array.isArray(entry))
    );
    if (!records) return null;
    const items = records.slice(0, LISTED_MAX).flatMap((record) => {
        const title = first(record, TITLE_KEYS);
        if (!title) return [];
        const detail = first(record, DETAIL_KEYS.filter((key) => !TITLE_KEYS.includes(key as never)));
        const badge = first(record, BADGE_KEYS);
        return [
            {
                t: "li",
                v: title.slice(0, 120),
                ...(detail && detail !== title ? { d: detail.slice(0, 300) } : {}),
                ...(badge ? { b: badge.slice(0, 120) } : {})
            }
        ];
    });
    // One record is a fact the model states; a list starts at two.
    return items.length >= 2 ? readUiTree({ n: [{ t: "list", c: items }] }) : null;
}

/** Whether a part is a `polar_weather` call (`weather.ts`, which is server-only). */
export function isWeatherResult(part: { type?: unknown } | null | undefined): boolean {
    return part?.type === "tool-polar_weather";
}

/** The weather card for what `polar_weather` answered, or null. */
export function weatherVisualOf(output: unknown): PolarVisual | null {
    const report = output as Record<string, unknown> | null;
    if (!report || report.ok !== true) return null;
    const parsed = polarVisualSchema.safeParse({
        view: {
            kind: "weather",
            place: report.place,
            units: report.units,
            ...(report.asOf ? { asOf: report.asOf } : {}),
            ...(report.current ? { current: report.current } : {}),
            ...(Array.isArray(report.days) && report.days.length > 0 ? { days: report.days } : {})
        }
    });
    return parsed.success ? parsed.data : null;
}

/** Whether a message already holds a weather card the model drew, as answers
 *  from before the forecast was drawn on its own did. */
export function drewWeather(parts: readonly { type?: unknown; input?: unknown }[]): boolean {
    return parts.some(
        (part) =>
            part.type === `tool-${POLAR_VISUAL_TOOL}` &&
            (part.input as { view?: { kind?: unknown } } | undefined)?.view?.kind === "weather"
    );
}
