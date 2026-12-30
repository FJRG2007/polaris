/**
 * Monitors as code: every monitor as a YAML document, and the same document
 * read back. Each entry is held to the dialog's own schema. Pure.
 */

import { parse, stringify } from "yaml";
import { checkInput, type CheckInput } from "./schemas";

export const MAX_MONITORS = 200;
/** The longest document read. */
export const MAX_DOCUMENT = 256 * 1024;

/** Request headers whose value is a credential: never written out. */
const SECRET_HEADER = /^\s*(authorization|proxy-authorization|cookie|[^:]*(token|secret|api-?key|password)[^:]*)\s*:/i;

const lines = (headers: string) => headers.split("\n").filter((line) => line.trim());

export function withoutSecrets(headers: string): string {
    return lines(headers)
        .filter((line) => !SECRET_HEADER.test(line))
        .join("\n");
}

/** The imported headers, keeping the credentials already stored that the
 *  document could not carry. */
export function keepSecrets(imported: string, stored: string): string {
    const named = new Set(lines(imported).map((line) => line.split(":")[0]!.trim().toLowerCase()));
    const kept = lines(stored).filter(
        (line) => SECRET_HEADER.test(line) && !named.has(line.split(":")[0]!.trim().toLowerCase())
    );
    return [...lines(imported), ...kept].join("\n");
}

/** One stored row as the fields its kind takes, without what is empty. */
export function monitorEntry(row: object): Record<string, unknown> | null {
    const read = checkInput.safeParse(row);
    if (!read.success) return null;
    const entry = Object.entries(read.data as Record<string, unknown>).filter(
        ([key, value]) =>
            key !== "componentId" &&
            value !== null &&
            value !== "" &&
            !(Array.isArray(value) && value.length === 0)
    );
    const out = Object.fromEntries(entry);
    if (typeof out.headers === "string") {
        const headers = withoutSecrets(out.headers);
        if (headers) out.headers = headers;
        else delete out.headers;
    }
    return out;
}

export function toYaml(rows: readonly object[]): string {
    const monitors = rows.map(monitorEntry).filter((entry) => entry !== null);
    return stringify({ version: 1, monitors }, { lineWidth: 0 });
}

export interface ReadDocument {
    readonly monitors: CheckInput[];
    /** `position: field` of each entry that could not be read, from 1. */
    readonly refused: string[];
}

/** Null when it is not a monitors document at all. */
export function fromYaml(text: string): ReadDocument | null {
    if (text.length > MAX_DOCUMENT) return null;
    let document: unknown;
    try {
        // No aliases: a small document must not expand into a huge one.
        document = parse(text, { maxAliasCount: 0 });
    } catch {
        return null;
    }
    const entries = (document as { monitors?: unknown } | null)?.monitors;
    if (!Array.isArray(entries) || entries.length > MAX_MONITORS) return null;
    const monitors: CheckInput[] = [];
    const refused: string[] = [];
    entries.forEach((entry, index) => {
        const read = checkInput.safeParse(
            entry && typeof entry === "object" ? { ...entry, componentId: null } : entry
        );
        if (read.success) monitors.push(read.data);
        else refused.push(`${index + 1}: ${read.error.issues[0]?.path.join(".") || "kind"}`);
    });
    return { monitors, refused };
}

/** What makes an imported entry the same monitor as a stored one. */
export function monitorKey(entry: { kind: string; name?: string; target?: string }): string {
    return `${entry.kind}\n${entry.name || entry.target || ""}`;
}
