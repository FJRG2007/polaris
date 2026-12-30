/**
 * A pasted list of subscribers, one per line: `address`, or
 * `channel,address,label;label`. Pure.
 */

import { normalizeDestination, PUBLIC_CHANNELS, type PublicChannel } from "./subscriptions";

export const MAX_IMPORT_LINES = 1000;
export const MAX_LABELS = 10;

/** Labels as typed: split on `;` or `,`, trimmed, lowercased, each once. */
export function normalizeLabels(value: string): string[] {
    const found = value
        .split(/[;,]/)
        .map((label) => label.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 30))
        .filter(Boolean);
    return [...new Set(found)].slice(0, MAX_LABELS);
}

export interface ImportedSubscriber {
    readonly channel: PublicChannel;
    readonly destination: string;
    readonly labels: string[];
}

export interface SubscriberImport {
    readonly rows: ImportedSubscriber[];
    /** The numbers of the lines that could not be read, from 1. */
    readonly refused: number[];
}

export function parseSubscriberImport(text: string): SubscriberImport {
    const rows = new Map<string, ImportedSubscriber>();
    const refused: number[] = [];
    for (const [index, line] of text.split(/\r?\n/).entries()) {
        const cells = line.split(",").map((cell) => cell.trim().replace(/^"(.*)"$/, "$1"));
        if (cells.every((cell) => !cell)) continue;
        // A heading row names its columns rather than an address.
        if (index === 0 && cells.some((cell) => /^(e-?mail|channel|destination)$/i.test(cell))) {
            continue;
        }
        const named = PUBLIC_CHANNELS.find((channel) => channel === cells[0]?.toLowerCase());
        const channel: PublicChannel = named ?? "email";
        const [address = "", ...labels] = named ? cells.slice(1) : cells;
        const destination = normalizeDestination(channel, address);
        if (!destination || rows.size >= MAX_IMPORT_LINES) {
            refused.push(index + 1);
            continue;
        }
        rows.set(`${channel} ${destination}`, {
            channel,
            destination,
            labels: normalizeLabels(labels.join(";"))
        });
    }
    return { rows: [...rows.values()], refused };
}
