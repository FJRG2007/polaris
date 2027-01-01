/**
 * Stacked pull requests: which ones have to merge for number N to reach the
 * trunk, and whether they are still what the person confirmed. Pure: a list of
 * pull requests in, a plan or a refusal out. Anything that is not one straight,
 * open chain inside the repository is refused, never guessed at.
 */

export interface StackFact {
    readonly number: number;
    readonly title: string;
    readonly base: string;
    readonly head: string;
    readonly headSha: string;
    /** The head branch lives in another repository. */
    readonly fork: boolean;
    readonly draft: boolean;
    readonly state: "open" | "closed" | "merged";
}

export type StackLink = Pick<StackFact, "number" | "title" | "base" | "head" | "headSha">;

export type StackRefusal =
    | "missing"
    | "closed"
    | "draft"
    | "fork"
    | "gap"
    | "closedLink"
    | "twoParents"
    | "cycle"
    | "branched"
    | "tooLong";

export type StackPlan =
    | { ok: true; chain: StackLink[] }
    | { ok: false; reason: StackRefusal; number: number; branch?: string };

/** The longest stack one press merges. */
export const STACK_MAX = 20;

export type StackStep =
    | { readonly kind: "retarget"; readonly number: number }
    | { readonly kind: "merge"; readonly number: number; readonly headSha: string };

/** The chain from the trunk up to `number`, what has to merge first first. */
export function planStack(pulls: readonly StackFact[], number: number, trunk: string): StackPlan {
    const refuse = (reason: StackRefusal, at: number, branch?: string): StackPlan => ({
        ok: false,
        reason,
        number: at,
        ...(branch === undefined ? {} : { branch })
    });
    const open = pulls.filter((pull) => pull.state === "open");
    let current = pulls.find((pull) => pull.number === number);
    if (!current) return refuse("missing", number);
    const chain: StackFact[] = [];
    const walked = new Set<number>();
    for (;;) {
        if (walked.has(current.number)) return refuse("cycle", current.number);
        walked.add(current.number);
        if (current.state !== "open") return refuse("closed", current.number);
        if (current.fork) return refuse("fork", current.number);
        if (current.draft) return refuse("draft", current.number);
        chain.unshift(current);
        if (chain.length > STACK_MAX) return refuse("tooLong", number);
        if (current.base === trunk) break;
        const base: string = current.base;
        const parents: StackFact[] = open.filter((pull) => !pull.fork && pull.head === base);
        if (parents.length > 1) return refuse("twoParents", current.number, base);
        const parent: StackFact | undefined = parents[0];
        if (!parent) {
            const left = pulls.some((pull) => !pull.fork && pull.head === base);
            return refuse(left ? "closedLink" : "gap", current.number, base);
        }
        current = parent;
    }
    // A second child of anything below the one asked for would be left behind.
    for (const [index, link] of chain.slice(0, -1).entries()) {
        const next = chain[index + 1]!.number;
        if (open.some((pull) => pull.base === link.head && pull.number !== next))
            return refuse("branched", link.number, link.head);
    }
    return {
        ok: true,
        chain: chain.map(({ number, title, base, head, headSha }) => ({
            number,
            title,
            base,
            head,
            headSha
        }))
    };
}

/** What merging the chain does, in order: the next one is pointed at the trunk
 *  before the branch under it is merged, so no host closes it with that branch. */
export function stackSteps(chain: readonly StackLink[]): StackStep[] {
    return chain.flatMap((link, index): StackStep[] => {
        const next = chain[index + 1];
        const merge: StackStep = { kind: "merge", number: link.number, headSha: link.headSha };
        return next ? [{ kind: "retarget", number: next.number }, merge] : [merge];
    });
}

/**
 * Whether the repository still looks the way the confirmed chain says it should
 * after `done` steps: the pull request that does not, or null.
 */
export function stackSurprise(
    pulls: readonly StackFact[],
    chain: readonly StackLink[],
    done: number,
    trunk: string
): number | null {
    const taken = stackSteps(chain).slice(0, done);
    const merged = new Set(taken.flatMap((step) => (step.kind === "merge" ? [step.number] : [])));
    const moved = new Set(taken.flatMap((step) => (step.kind === "retarget" ? [step.number] : [])));
    const open = pulls.filter((pull) => pull.state === "open");
    for (const [index, link] of chain.entries()) {
        if (merged.has(link.number)) continue;
        const now = open.find((pull) => pull.number === link.number);
        const base = moved.has(link.number) ? trunk : link.base;
        if (
            !now ||
            now.fork ||
            now.draft ||
            now.head !== link.head ||
            now.headSha !== link.headSha ||
            now.base !== base
        )
            return link.number;
        const next = chain[index + 1];
        if (next && open.some((pull) => pull.base === link.head && pull.number !== next.number))
            return link.number;
    }
    return null;
}

export type StackAnswer = { ok: true } | { ok: false; message: string };

export interface StackHost {
    /** The open pull requests, or null when the host would not say. */
    readonly read: () => Promise<StackFact[] | null>;
    readonly retarget: (number: number, base: string) => Promise<StackAnswer>;
    readonly merge: (number: number, headSha: string) => Promise<StackAnswer>;
}

export interface StackRun {
    merged: number[];
    /** Where it stopped, or null when all of them merged. */
    stopped: {
        number: number;
        reason: "moved" | "unreachable" | "retarget" | "merge";
        message: string;
    } | null;
}

/** Merge a confirmed chain, reading everything again before each step. */
export async function runStack(
    host: StackHost,
    chain: readonly StackLink[],
    trunk: string
): Promise<StackRun> {
    const merged: number[] = [];
    for (const [done, step] of stackSteps(chain).entries()) {
        const stop = (
            reason: NonNullable<StackRun["stopped"]>["reason"],
            number = step.number,
            message = ""
        ): StackRun => ({ merged, stopped: { number, reason, message } });
        const pulls = await host.read();
        if (!pulls) return stop("unreachable");
        const surprise = stackSurprise(pulls, chain, done, trunk);
        if (surprise !== null) return stop("moved", surprise);
        const answer =
            step.kind === "merge"
                ? await host.merge(step.number, step.headSha)
                : await host.retarget(step.number, trunk);
        if (!answer.ok) return stop(step.kind, step.number, answer.message);
        if (step.kind === "merge") merged.push(step.number);
    }
    return { merged, stopped: null };
}
