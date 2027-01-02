/**
 * The layout as this device has it, and its way to the server. Everything done
 * to it is kept as a step until it is stored: when another device stored its own
 * in between, the server answers with that one and only what was done here since
 * is done again on top of it.
 *
 * One per browser tab and person, and it outlives the page: walking from Polar
 * to another page and back can hand the page an answer from before the last
 * changes. Looking at somebody else's account keeps and stores nothing.
 */

import {
    emptyLayout,
    lookingAt,
    parseLayout,
    sameIds,
    type WorkbenchLayout
} from "@/lib/polar/workbench/layout";
import { takeStored, writeStored } from "@/lib/polar/stored";

/** How long after the last change the layout is stored: a drag is one write. */
const SAVE_MS = 800;
/** Steps remembered while nothing can be stored. */
const STEPS_MOST = 2000;
const ROUTE = "/api/polar/workbench";
/** What this tab of the browser showed when its page went, for the next one. */
const LEFT_KEY = "polar.layout.left";

export interface StoredLayout {
    readonly layout: WorkbenchLayout;
    /** Moves with every save; 0 before the first. */
    readonly revision: number;
}

export type LayoutStep = (layout: WorkbenchLayout) => WorkbenchLayout;
/** `minor` is a change nobody made - a title read again - which is stored only
 *  along with one somebody did. */
export type ChangeLayout = (step: LayoutStep, options?: { minor?: boolean }) => void;

interface Answer {
    readonly revision?: unknown;
    readonly layout?: unknown;
}

interface Kept {
    readonly run: LayoutStep;
    /** The ids it gave out, so doing it again makes the same tabs. */
    readonly ids: string[];
}

export class LayoutKeeper {
    private steps: Kept[] = [];
    /** What is on its way, one entry per request. */
    private sending: Kept[][] = [];
    private timer: ReturnType<typeof setTimeout> | undefined;
    private readonly listeners = new Set<() => void>();

    constructor(
        readonly userId: string,
        private stored: StoredLayout,
        private readonly saves: boolean
    ) {}

    readonly layout = (): WorkbenchLayout => this.stored.layout;

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    readonly change: ChangeLayout = (step, { minor = false } = {}) => {
        const ids: string[] = [];
        const layout = sameIds(ids, () => step(this.stored.layout));
        if (layout === this.stored.layout) return;
        if (this.saves && !minor) {
            this.steps = [...this.steps, { run: step, ids }].slice(-STEPS_MOST);
            this.later();
        }
        this.show({ ...this.stored, layout });
    };

    /** What the page was just given: taken when another device stored it after
     *  the one kept here. */
    adopt(read: StoredLayout): this {
        if (this.sending.length === 0 && read.revision > this.stored.revision) this.rebase(read);
        return this;
    }

    /** Stores what was done since the last save. `leaving` outlives the page;
     *  browsers cap such a body at 64 KiB. */
    async save(leaving = false): Promise<void> {
        clearTimeout(this.timer);
        // One at a time: what is done meanwhile goes next. A page on its way out
        // cannot wait, so it counts on the saves before it arriving.
        if (this.steps.length === 0 || (this.sending.length > 0 && !leaving)) return;
        const sent = this.steps;
        const revision = this.stored.revision + this.sending.length;
        this.sending = [...this.sending, sent];
        this.steps = [];
        let response: Response | null = null;
        let answer: Answer | null = null;
        try {
            response = await fetch(ROUTE, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ revision, layout: this.stored.layout }),
                keepalive: leaving
            });
            answer = (await response.json().catch(() => null)) as Answer | null;
        } catch {
            // No answer: kept below and stored with the next change.
        }
        this.sending = this.sending.filter((each) => each !== sent);
        const stored = typeof answer?.revision === "number" ? answer.revision : null;
        if (response?.ok && stored !== null) {
            this.stored = { ...this.stored, revision: Math.max(stored, this.stored.revision) };
        } else if (response?.status === 409 && stored !== null) {
            this.steps = [...sent, ...this.steps];
            this.rebase({ layout: parseLayout(answer?.layout) ?? emptyLayout(), revision: stored });
        } else if (!response || response.status >= 500) {
            this.steps = [...sent, ...this.steps];
            return;
        }
        // Any other refusal is for what it is, not for now: the same again is
        // no better.
        if (this.steps.length > 0) this.later();
    }

    /** The page is going: stored, and left for the next page of this tab, which
     *  can be drawn before the save arrives. */
    leave(): void {
        if (!this.saves) return;
        void this.save(true);
        writeStored(
            LEFT_KEY,
            JSON.stringify({
                userId: this.userId,
                revision: this.stored.revision + this.sending.length,
                layout: this.stored.layout
            }),
            "session"
        );
    }

    /** Goes on from what the page before left, unless what was read is as new. */
    resume(): void {
        const left = this.saves ? takeStored(LEFT_KEY, "session") : null;
        if (!left) return;
        try {
            const { userId, revision, layout } = JSON.parse(left) as Record<string, unknown>;
            const parsed = parseLayout(layout);
            if (userId === this.userId && typeof revision === "number" && parsed)
                if (revision > this.stored.revision) this.show({ layout: parsed, revision });
        } catch {
            // Not something this wrote: what was read stands.
        }
    }

    private later(): void {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.save(), SAVE_MS);
    }

    private rebase(read: StoredLayout): void {
        let { layout } = read;
        this.steps = this.steps.filter(({ run, ids }) => {
            const next = sameIds(ids, () => run(layout));
            const changed = next !== layout;
            layout = next;
            return changed;
        });
        this.show({ layout: lookingAt(layout, this.stored.layout), revision: read.revision });
    }

    private show(stored: StoredLayout): void {
        this.stored = stored;
        this.listeners.forEach((listener) => listener());
    }
}

let kept: LayoutKeeper | null = null;

/** The keeper of this person's layout, starting from what the page was given. */
export function layoutKeeper(userId: string, read: StoredLayout, saves: boolean): LayoutKeeper {
    if (!saves || typeof window === "undefined") return new LayoutKeeper(userId, read, saves);
    kept = kept?.userId === userId ? kept.adopt(read) : new LayoutKeeper(userId, read, saves);
    return kept;
}
