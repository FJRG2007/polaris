/**
 * The facts an alert's producer recorded beside its sentence, read back for the
 * open notice.
 *
 * A notice's metadata is mostly ids - what the link is built from - and a few
 * values a person reads: the player who was added, the address a sign-in came
 * from, the reason a check gave. Only those are shown, each under a label from
 * the catalog, because an id or a machine code on screen answers nothing. A key
 * this list does not name is never shown, so a producer cannot leak an internal
 * value by adding it to its metadata.
 *
 * Old rows, rows without metadata and rows whose metadata does not parse all
 * read as "no details": the notice still opens with its title and message.
 */

/** Keys whose value is something a person reads, in the order they are shown. */
export const NOTICE_DETAIL_KEYS = [
    "player",
    "server",
    "app",
    "service",
    "project",
    "domain",
    "address",
    "ip",
    "location",
    "network",
    "device",
    "browser",
    "os",
    "from",
    "to",
    "amount",
    "value",
    "threshold",
    "provider",
    "repository",
    "path",
    "cause",
    "reason",
    "error"
] as const;

export type NoticeDetailKey = (typeof NOTICE_DETAIL_KEYS)[number];

/** One labeled fact on an open notice. */
export interface NoticeDetail {
    key: NoticeDetailKey;
    value: string;
}

/** Longest value shown; a stack trace is cut rather than drawn whole. */
const MAX_VALUE = 1000;

/** The parts a place is recorded in, joined into the one "location" line. */
const PLACE_PARTS = ["city", "region", "country"] as const;

function readable(value: unknown): string | null {
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    return trimmed.length > MAX_VALUE ? `${trimmed.slice(0, MAX_VALUE)}...` : trimmed;
}

/** The metadata column as an object, or null for anything else. */
export function parseNoticeMetadata(metadata: string | null): Record<string, unknown> | null {
    if (!metadata) return null;
    try {
        const parsed: unknown = JSON.parse(metadata);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

/** What an open notice lists under its message, from its stored metadata. */
export function noticeDetails(metadata: string | null): NoticeDetail[] {
    const parsed = parseNoticeMetadata(metadata);
    if (!parsed) return [];
    const place = PLACE_PARTS.map((part) => readable(parsed[part]))
        .filter((part): part is string => part !== null)
        .join(", ");
    const details: NoticeDetail[] = [];
    for (const key of NOTICE_DETAIL_KEYS) {
        const value = key === "location" ? readable(parsed.location) ?? (place || null) : readable(parsed[key]);
        if (value !== null) details.push({ key, value });
    }
    return details;
}
