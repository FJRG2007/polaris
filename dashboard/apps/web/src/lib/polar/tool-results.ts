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

/** Structured data this small is sent beside the text: ids and links. */
const DATA_SMALL = 1_000;

/**
 * A Polaris tool's answer as the model reads it. A tool writes its records out
 * in `text` and hands the same ones over as `data` for the chat to draw, so
 * sending both paid for every graph and node type twice, on every step that
 * followed. `data` goes only when it is small, or when the text is too short to
 * be a writing out of it.
 */
export function modelView(output: unknown): { ok: boolean; text: string; data?: unknown } {
    const { ok, text, data } = output as { ok: boolean; text: string; data?: unknown };
    if (data === undefined || data === null) return { ok, text };
    const size = JSON.stringify(data).length;
    return size <= DATA_SMALL || text.length * 4 < size ? { ok, text, data } : { ok, text };
}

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

/** A call that writes or operates something: the lists read on the way to it
 *  were lookups, not the answer. */
const ACTS = /^tool-(?:automations_(?!list$|get$)|places_(?:device_control|devices_switch|light_group_control|routine_run)$)/;

/**
 * Which of a message's results are drawn as a list, by part: the same list read
 * twice is drawn once, and the devices read to build or operate something are
 * not drawn at all.
 */
export function drawnLists<T extends { type?: unknown; output?: unknown }>(
    parts: readonly T[]
): Map<T, UiTree> {
    const acted = parts.some((part) => ACTS.test(String(part.type)));
    const drawn = new Map<T, UiTree>();
    const seen = new Set<string>();
    for (const part of parts) {
        if (acted && part.type === "tool-places_devices") continue;
        const list = listTreeOf(part.output);
        if (!list) continue;
        const key = JSON.stringify(list);
        if (seen.has(key)) continue;
        seen.add(key);
        drawn.set(part, list);
    }
    return drawn;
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
