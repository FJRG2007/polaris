/**
 * An answer arriving in pieces, checked before any of it is let out. What a
 * rule might still be reading is held back, so a match split across pieces is
 * seen whole; a match that blocks throws before its first character leaves.
 */

import { blocked } from "@/lib/polar/rules/errors";
import type { Rule } from "@/lib/polar/rules/schema";
import { decide, pendingFrom, Redactor, type Decision, type Facts } from "@/lib/polar/rules/engine";

/** Work each character of an answer adds to what its request may spend: a long
 *  answer is read again as every piece of it arrives. */
const STEPS_PER_CHARACTER = 1000;

/** Characters already let out that are still read as what came before. */
const BEHIND = 64;

type StreamFacts = Omit<Facts, "text" | "size">;

export class StreamGuard {
    private behind = "";
    private pending = "";
    private seen = 0;

    constructor(
        private readonly rules: readonly Rule[],
        private readonly facts: StreamFacts,
        private readonly redactor: Redactor,
        private readonly note: (decision: Decision) => void = () => undefined
    ) {}

    push(delta: string): string {
        this.pending += delta;
        this.seen += delta.length;
        if (this.facts.budget) this.facts.budget.left += delta.length * STEPS_PER_CHARACTER;
        return this.release(false);
    }

    flush(): string {
        return this.release(true);
    }

    private release(final: boolean): string {
        const text = this.behind + this.pending;
        const floor = this.behind.length;
        let cut = final ? text.length : Math.max(floor, pendingFrom(this.rules, this.facts.phase, text, this.facts.budget));
        const decision = decide(this.rules, { ...this.facts, text, size: this.seen });
        const hits = decision.redactions.filter((hit) => hit.end > floor);
        // A match reaching into what is held is redacted once it is whole.
        for (let moved = !final; moved; ) {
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
        const sure = () => cut > floor && (cut === text.length || settledBlock(decision.block!, this.facts, text.slice(0, cut)));
        if (decision.block && (final || sure())) {
            this.note(decision);
            throw blocked(decision.block);
        }
        if (cut <= floor && !final) return "";
        const inside = hits
            .filter((hit) => hit.start < cut)
            .map((hit) => ({ ...hit, start: Math.max(0, hit.start - floor), end: Math.min(hit.end, cut) - floor }));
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
