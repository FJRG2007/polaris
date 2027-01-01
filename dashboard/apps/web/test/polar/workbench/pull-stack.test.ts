import { describe, expect, it } from "vitest";
import * as stack from "@/lib/agents/pull-stack";

const pull = (
    number: number,
    base: string,
    head: string,
    more: Partial<stack.StackFact> = {}
): stack.StackFact => ({
    number,
    title: `#${number}`,
    base,
    head,
    headSha: `sha${number}`,
    fork: false,
    draft: false,
    state: "open",
    ...more
});

const three = [pull(1, "main", "a"), pull(2, "a", "b"), pull(3, "b", "c")];

const refusal = (pulls: stack.StackFact[], number: number) => {
    const plan = stack.planStack(pulls, number, "main");
    return plan.ok ? null : plan.reason;
};

const chainOf = (pulls: stack.StackFact[], number: number) => {
    const plan = stack.planStack(pulls, number, "main");
    if (!plan.ok) throw new Error(plan.reason);
    return plan.chain;
};

/** A host that does what it is told, with one change made before a read. */
function host(
    start: stack.StackFact[],
    meddle?: (pulls: stack.StackFact[], read: number) => void
) {
    const pulls = start.map((one) => ({ ...one }));
    const done: string[] = [];
    let reads = 0;
    const find = (number: number) => pulls.findIndex((one) => one.number === number);
    return {
        done,
        read: async () => {
            meddle?.(pulls, reads++);
            return pulls.map((one) => ({ ...one }));
        },
        retarget: async (number: number, base: string): Promise<stack.StackAnswer> => {
            done.push(`retarget ${number}`);
            pulls[find(number)] = { ...pulls[find(number)]!, base };
            return { ok: true };
        },
        merge: async (number: number, sha: string): Promise<stack.StackAnswer> => {
            done.push(`merge ${number} ${sha}`);
            pulls[find(number)] = { ...pulls[find(number)]!, state: "merged" };
            return { ok: true };
        }
    };
}

describe("planning a stack", () => {
    it("orders the chain from the trunk up to the one asked for", () => {
        expect(chainOf(three, 3).map((link) => link.number)).toEqual([1, 2, 3]);
        expect(chainOf(three, 2).map((link) => link.number)).toEqual([1, 2]);
        expect(chainOf(three, 1).map((link) => link.number)).toEqual([1]);
    });

    it("retargets the next one before the one under it merges", () => {
        expect(stack.stackSteps(chainOf(three, 3))).toEqual([
            { kind: "retarget", number: 2 },
            { kind: "merge", number: 1, headSha: "sha1" },
            { kind: "retarget", number: 3 },
            { kind: "merge", number: 2, headSha: "sha2" },
            { kind: "merge", number: 3, headSha: "sha3" }
        ]);
    });

    it("refuses every shape that is not one open chain", () => {
        expect(refusal(three, 9)).toBe("missing");
        expect(refusal([pull(1, "main", "a", { state: "closed" })], 1)).toBe("closed");
        expect(refusal([pull(1, "main", "a", { draft: true }), three[1]!], 2)).toBe("draft");
        expect(refusal([pull(1, "main", "a", { fork: true })], 1)).toBe("fork");
        expect(refusal([three[0]!, three[2]!], 3)).toBe("gap");
        expect(refusal([pull(1, "main", "a", { state: "closed" }), three[1]!], 2)).toBe(
            "closedLink"
        );
        expect(refusal([...three, pull(4, "x", "a")], 2)).toBe("twoParents");
        expect(refusal([pull(1, "b", "a"), pull(2, "a", "b")], 2)).toBe("cycle");
        expect(refusal([...three, pull(4, "a", "d")], 3)).toBe("branched");
    });

    it("lets the one asked for have several children", () => {
        expect(refusal([...three, pull(4, "c", "d"), pull(5, "c", "e")], 3)).toBeNull();
    });

    it("does not take a fork's branch for a parent", () => {
        expect(refusal([pull(1, "main", "a", { fork: true }), three[1]!], 2)).toBe("gap");
    });
});

describe("merging a stack", () => {
    it("merges all of them at the heads that were seen", async () => {
        const there = host(three);
        const run = await stack.runStack(there, chainOf(three, 3), "main");
        expect(run).toEqual({ merged: [1, 2, 3], stopped: null });
        expect(there.done).toHaveLength(5);
    });

    it.each<[string, Partial<stack.StackFact>]>([
        ["a new commit", { headSha: "other" }],
        ["a base that moved", { base: "elsewhere" }],
        ["a closed link", { state: "closed" }]
    ])("stops at %s and says where", async (_name, change) => {
        const there = host(three, (pulls, read) => {
            if (read === 2) pulls[1] = { ...pulls[1]!, ...change };
        });
        const run = await stack.runStack(there, chainOf(three, 3), "main");
        expect(run.merged).toEqual([1]);
        expect(run.stopped).toMatchObject({ number: 2, reason: "moved" });
        expect(there.done).toEqual(["retarget 2", "merge 1 sha1"]);
    });

    it("stops at a second child that appeared", async () => {
        const there = host(three, (pulls, read) => {
            if (read === 0) pulls.push(pull(4, "a", "d"));
        });
        const run = await stack.runStack(there, chainOf(three, 3), "main");
        expect(run.stopped?.reason).toBe("moved");
        expect(there.done).toEqual([]);
    });

    it("stops at the host's refusal", async () => {
        const there = host(three);
        const run = await stack.runStack(
            { ...there, merge: async () => ({ ok: false, message: "Required checks." }) },
            chainOf(three, 3),
            "main"
        );
        expect(run).toEqual({
            merged: [],
            stopped: { number: 1, reason: "merge", message: "Required checks." }
        });
    });
});
