/** What is attached to the next message, and how it is written for the model. */

import type { Sidebar } from "../view/provider";

export const CHIP_CHARS = 60_000;
export const TOTAL_CHARS = 200_000;

export interface Attachment {
    readonly label: string;
    readonly source: "selection" | "file" | "problems" | "diff" | "terminal";
    readonly text: string;
}

export function formatAttachment(item: Attachment): string {
    // A fence longer than any inside, so the content cannot close its own block.
    const runs: string[] = item.text.match(/`{3,}/g) ?? [];
    const fence = "`".repeat(Math.max(3, ...runs.map((run) => run.length)) + 1);
    return `Attached ${item.source}: ${item.label}\n${fence}\n${item.text}\n${fence}`;
}

export class Chips {
    private items = new Map<string, Attachment>();

    constructor(
        private readonly sidebar: Sidebar,
        private readonly truncated: string
    ) {
        sidebar.on("removeChip", ({ id }) => {
            this.items.delete(id);
            this.draw();
        });
        sidebar.on("newChat", () => {
            this.items.clear();
            this.draw();
        });
    }

    private draw(): void {
        this.sidebar.state.chips = [...this.items].map(([id, item]) => ({ id, label: item.label }));
        this.sidebar.push();
    }

    /** Add or replace by label; what does not fit the limits is cut and said so. */
    add(item: Attachment): void {
        const id = `${item.source}:${item.label}`;
        const used = [...this.items].reduce((sum, [key, entry]) => sum + (key === id ? 0 : entry.text.length), 0);
        const room = Math.min(CHIP_CHARS, TOTAL_CHARS - used);
        if (room <= 0) {
            this.sidebar.state.notice = this.truncated;
            this.sidebar.push();
            return;
        }
        const cut = item.text.length > room;
        this.items.set(id, cut ? { ...item, text: `${item.text.slice(0, room)}\n[${this.truncated}]` } : item);
        this.draw();
    }

    /** Everything attached, as one block, and the chips cleared. */
    take(): { context: string; names: string[] } {
        const all = [...this.items.values()];
        this.items.clear();
        this.sidebar.state.chips = [];
        return { context: all.map(formatAttachment).join("\n\n"), names: all.map((item) => item.label) };
    }
}
