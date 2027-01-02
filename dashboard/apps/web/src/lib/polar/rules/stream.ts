/**
 * An answer arriving in pieces, checked before any of it is let out. What a
 * rule might still be reading is held back, so a match split across pieces is
 * seen whole; a match that blocks throws before its first character leaves.
 */

import { blocked } from "@/lib/polar/rules/errors";
import type { Rule } from "@/lib/polar/rules/schema";
import {
    decide,
    holdsWhole,
    patternsOf,
    pendingFrom,
    Redactor,
    type Decision,
    type Facts
} from "@/lib/polar/rules/engine";

/** Work each character read may take, for each pattern, before it is charged to
 *  its request. An ordinary pattern takes less, so only one that blows up runs
 *  out, however long the answer and however small its pieces. */
const STEPS_PER_CHARACTER = 1000;

/** Text being held is read again once it has grown by this part of itself, so
 *  the work of a long hold stays in line with its length. */
const GROWTH = 1 / 4;

/** Characters already let out that are still read as what came before. */
const BEHIND = 64;

type StreamFacts = Omit<Facts, "text" | "size">;

export class StreamGuard {
    private behind = "";
    private pending = "";
    private seen = 0;
    /** How much has to be waiting before it is read again. */
    private readAt = 0;
    private readonly whole: boolean;
    private readonly allowance: number;

    constructor(
        private readonly rules: readonly Rule[],
        private readonly facts: StreamFacts,
        private readonly redactor: Redactor,
        private readonly note: (decision: Decision) => void = () => undefined
    ) {
        this.whole = holdsWhole(rules, facts.phase);
        this.allowance = patternsOf(rules, facts.phase) * STEPS_PER_CHARACTER;
    }

    push(delta: string): string {
        this.pending += delta;
        this.seen += delta.length;
        // A rule that needs the whole answer is judged once, when it ends.
        if (this.whole || this.pending.length < this.readAt) return "";
        const out = this.read(false);
        this.readAt = this.pending.length * (1 + GROWTH);
        return out;
    }

    flush(): string {
        return this.read(true);
    }

    private read(final: boolean): string {
        const { budget } = this.facts;
        if (!budget) return this.release(final);
        const before = budget.left;
        budget.left += (this.behind.length + this.pending.length) * this.allowance;
        try {
            return this.release(final);
        } finally {
            // What this read did not use is not saved for a later one.
            budget.left = Math.min(before, budget.left);
        }
    }

    private release(final: boolean): string {
        const text = this.behind + this.pending;
        const floor = this.behind.length;
        let cut = final
            ? text.length
            : Math.max(floor, pendingFrom(this.rules, this.facts.phase, text, this.facts.budget));
        const decision = decide(this.rules, { ...this.facts, text, size: this.seen });
        const hits = decision.redactions.filter((hit) => hit.end > floor);
        // A match reaching into what is held is redacted once it is whole.
        for (let moved = !final; moved;) {
            moved = false;
            for (const hit of hits) {
                if (hit.start < cut && hit.end > cut && hit.start >= floor) {
                    cut = hit.start;
                    moved = true;
                }
            }
        }
        // A blocking match counts once what goes out would carry it. A rule
        // holding everything settles nothing before the answer ends.
        const sure = () =>
            cut > floor &&
            (cut === text.length || settledBlock(decision.block!, this.facts, text.slice(0, cut)));
        if (decision.block && (final || sure())) {
            this.note(decision);
            throw blocked(decision.block);
        }
        if (cut <= floor && !final) return "";
        const inside = hits
            .filter((hit) => hit.start < cut)
            .map((hit) => ({
                ...hit,
                start: Math.max(0, hit.start - floor),
                end: Math.min(hit.end, cut) - floor
            }));
        const out = this.redactor.apply(text.slice(floor, cut), inside);
        // Each match is noted once, when the text holding it goes out.
        if (inside.length > 0 || final) this.note(decision);
        this.behind = text.slice(Math.max(0, cut - BEHIND), cut);
        this.pending = text.slice(cut);
        return out;
    }
}

function settledBlock(rule: Rule, facts: StreamFacts, settled: string): boolean {
    return decide([rule], { ...facts, text: settled }).block !== null;
}

/**
 * Placeholders turned back into their values as the answer goes to the person,
 * holding a half-written placeholder until the rest of it arrives.
 */
export class Restorer {
    private pending = "";

    constructor(private readonly redactor: Redactor) {}

    push(delta: string): string {
        this.pending += delta;
        const cut = this.redactor.pendingFrom(this.pending);
        const out = this.redactor.restore(this.pending.slice(0, cut));
        this.pending = this.pending.slice(cut);
        return out;
    }

    flush(): string {
        const out = this.redactor.restore(this.pending);
        this.pending = "";
        return out;
    }
}
