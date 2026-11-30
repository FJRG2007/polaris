/**
 * BUG-0136: a Code session's sidebar title was its prompt's first line as it
 * stood - for a pasted table, a row of box-drawing characters. The session
 * now carries the prompt's first line that reads as words, and is named by
 * the owner's helper model once a turn ends, as a chat thread is.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { firstLineTitle, isPromptTitle, promptTitle } from "@/lib/agents/session-title-text";

const SESSION = "00000000-0000-4000-8000-000000000001";
const OWNER = "00000000-0000-4000-8000-0000000000aa";

/** The prompt the owner saw named "┌─────────────┬────...". */
const TABLE_PROMPT = [
    "┌─────────────┬──────────────────────────┐",
    "│ Field       │ Problem                  │",
    "├─────────────┼──────────────────────────┤",
    "│ Email       │ accepts spaces           │",
    "└─────────────┴──────────────────────────┘",
    "Fix the validation of these signup fields and add tests"
].join("\n");

const db = vi.hoisted(() => ({
    session: null as { title: string; startedById: string | null } | null,
    messages: [] as { role: string; kind: string; body: string; createdAt: Date }[],
    writes: 0
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentSession: {
            findUnique: async () => (db.session ? { ...db.session } : null),
            updateMany: async ({ where, data }: { where: { title: string }; data: { title: string } }) => {
                if (!db.session || db.session.title !== where.title) return { count: 0 };
                db.session.title = data.title;
                db.writes++;
                return { count: 1 };
            }
        },
        agentSessionMessage: {
            findFirst: async ({ where }: { where: { role: string } }) =>
                db.messages.find((message) => message.role === where.role) ?? null
        }
    }
}));
vi.mock("@/lib/agents/session-live", () => ({ touchSession: vi.fn() }));
vi.mock("@/lib/agents/session-history", () => ({ syncSessionHistorySoon: vi.fn() }));
vi.mock("@/lib/polar/titles", () => ({ askTitle: vi.fn() }));
vi.mock("@/lib/polar/models", () => ({ resolvePolarModel: vi.fn() }));
vi.mock("@/lib/polar/preferences", () => ({ polarPreferences: vi.fn() }));
vi.mock("@/lib/polar/helper-model", () => ({
    helperMaySpend: vi.fn(),
    helperReasoning: vi.fn(),
    polarHelperModel: vi.fn(),
    recordHelperUsage: vi.fn()
}));
vi.mock("@/lib/polar/automatic", () => ({ PLAIN_TURN: {} }));
vi.mock("@/lib/polar/shared", () => ({ automaticChoice: () => ({}) }));

const { titleSessionAfterTurn } = await import("@/lib/agents/session-title");

function ports(title: string | null | Error) {
    return {
        name: vi.fn(async () => {
            if (title instanceof Error) throw title;
            return title;
        }),
        sync: vi.fn(async () => undefined)
    };
}

beforeEach(() => {
    db.writes = 0;
    db.messages = [
        { role: "user", kind: "text", body: TABLE_PROMPT, createdAt: new Date(1) },
        { role: "agent", kind: "text", body: "Email now rejects spaces; 4 tests added.", createdAt: new Date(2) }
    ];
    // The title the browser gave it before this fix.
    db.session = { title: firstLineTitle(TABLE_PROMPT), startedById: OWNER };
});

describe("the title a prompt gives a session", () => {
    it("skips a table's borders and rows for the first line of words", () => {
        expect(promptTitle(TABLE_PROMPT)).toBe("Fix the validation of these signup fields and add tests");
    });

    it("takes Markdown marks, links and fences out", () => {
        expect(promptTitle("## **Fix** the `login` form\nmore")).toBe("Fix the login form");
        expect(promptTitle("```\nnpm ERR! 404\n```\nWhy does the [install](https://x.test) fail?")).toBe(
            "Why does the install fail?"
        );
        expect(promptTitle("| a | b |\n|---|---|\n| 1 | 2 |")).toBe("a b");
        expect(promptTitle("   \n  ")).toBe("");
    });

    it("cuts a long line to the sidebar's bound", () => {
        const title = promptTitle("x".repeat(200));
        expect(title.length).toBe(80);
        expect(title.endsWith("...")).toBe(true);
    });

    it("knows its own placeholders, old and new, from a chosen title", () => {
        expect(isPromptTitle(firstLineTitle(TABLE_PROMPT), TABLE_PROMPT)).toBe(true);
        expect(isPromptTitle(promptTitle(TABLE_PROMPT), TABLE_PROMPT)).toBe(true);
        expect(isPromptTitle("Signup validation", TABLE_PROMPT)).toBe(false);
    });
});

describe("naming a session after its turn", () => {
    it("replaces the prompt's title with the model's, from the prompt and the answer", async () => {
        const named = ports("Signup field validation");
        expect(await titleSessionAfterTurn(SESSION, named)).toBe("Signup field validation");
        expect(db.session?.title).toBe("Signup field validation");
        expect(named.sync).toHaveBeenCalled();
        expect(named.name).toHaveBeenCalledWith(OWNER, TABLE_PROMPT, "Email now rejects spaces; 4 tests added.");
    });

    it("asks once: a model title is not a placeholder", async () => {
        await titleSessionAfterTurn(SESSION, ports("Signup field validation"));
        const again = ports("Something else");
        expect(await titleSessionAfterTurn(SESSION, again)).toBeNull();
        expect(again.name).not.toHaveBeenCalled();
        expect(db.session?.title).toBe("Signup field validation");
    });

    it("never replaces a title somebody chose", async () => {
        db.session = { title: "My signup work", startedById: OWNER };
        const named = ports("Signup field validation");
        expect(await titleSessionAfterTurn(SESSION, named)).toBeNull();
        expect(named.name).not.toHaveBeenCalled();
        expect(db.session.title).toBe("My signup work");
    });

    it("falls back to the cleaned prompt title when the model cannot answer, and asks again next turn", async () => {
        expect(await titleSessionAfterTurn(SESSION, ports(new Error("402")))).toBe(
            "Fix the validation of these signup fields and add tests"
        );
        expect(await titleSessionAfterTurn(SESSION, ports("Signup field validation"))).toBe("Signup field validation");
    });

    it("cleans the title of a session nobody owns without asking a model", async () => {
        db.session = { title: firstLineTitle(TABLE_PROMPT), startedById: null };
        const named = ports("Signup field validation");
        expect(await titleSessionAfterTurn(SESSION, named)).toBe(
            "Fix the validation of these signup fields and add tests"
        );
        expect(named.name).not.toHaveBeenCalled();
    });
});
