// @vitest-environment jsdom
/** A session's changes on a phone: discard with undo, the diff and its notes. */

import { MessagesWrapper } from "../../setup/i18n";
import { keepFiles } from "@/lib/polar/phone/undo";
import { changeStarts } from "@/components/polar/phone/diff";
import { PhoneChanges } from "@/components/polar/phone/changes";
import { parseUnifiedDiff } from "@/lib/agents/session-review-loop";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.unmock("@/components/agents/sessions/sessions-polls");
vi.mock("@/components/agents/sessions/session-turns", () => ({ SessionTurns: () => null }));
vi.mock("@/components/agents/sessions/session-pr-tab", () => ({ SessionPullTab: () => null }));
vi.mock("@/components/i18n/client-namespaces", () => ({
    ClientMessages: ({ children }: { children: unknown }) => children
}));

const DIFF = "@@ -1,2 +1,2 @@\n-old\n+new\n same\n@@ -9 +9,2 @@\n nine\n+ten";
const status = {
    branch: "fix",
    upstream: "origin/fix",
    hasRemote: true,
    ahead: 0,
    behind: 0,
    staged: [],
    changed: [{ path: "a.ts", code: "modified" }],
    untracked: [],
    conflicts: [],
    doing: null,
    truncated: false
};
let sent: { url: string; body: any }[] = [];
let file: unknown;

const answer = (value: unknown) => new Response(JSON.stringify({ value }));

beforeEach(() => {
    sent = [];
    file = { kind: "text", path: "a.ts", text: "mine\n", version: "v1" };
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: { body?: string }) => {
            if (init?.body) sent.push({ url, body: JSON.parse(init.body) });
            if (url.includes("checkout/status")) return answer({ ok: true, status });
            if (url.includes("sessions/changes"))
                return answer({
                    answer: {
                        kind: "listing",
                        listing: { kind: "ok", total: 1, files: [{ path: "a.ts", added: 2, removed: 1 }], next: null }
                    }
                });
            if (url.includes("sessions/diff"))
                return answer({ answer: { kind: "diff", diff: { kind: "diff", text: DIFF } } });
            if (url.includes("sessions/file?")) return answer({ answer: file });
            return answer({ ok: true, repos: [] });
        })
    );
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const session = { id: "s1", title: "Fix", branch: "fix", state: "working" } as never;
const ops = () => sent.map(({ url }) => url.split("/").at(-1));

describe("keeping what a discard throws away", () => {
    it("writes a file back, and deletes again what was deleted", async () => {
        const back = await keepFiles("s1", ["a.ts"]);
        await back!();
        expect(sent.at(-1)).toMatchObject({ body: { input: { path: "a.ts", text: "mine\n", force: true } } });
        file = { kind: "missing" };
        await (await keepFiles("s1", ["gone.ts"]))!();
        expect(sent.at(-1)).toMatchObject({ body: { input: { paths: ["gone.ts"] } } });
    });

    it("promises nothing for a file it cannot read as text, or too many", async () => {
        file = { kind: "binary" };
        expect(await keepFiles("s1", ["a.png"])).toBeNull();
        expect(await keepFiles("s1", Array.from({ length: 21 }, (_, i) => `${i}`))).toBeNull();
    });
});

describe("the phone's changes screen", () => {
    it("discards at once and puts it back on Undo", async () => {
        render(<PhoneChanges session={session} live wake="" />, { wrapper: MessagesWrapper });
        fireEvent.click(await screen.findByRole("button", { name: "Discard: a.ts" }));
        fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
        await waitFor(() => expect(ops()).toContain("write"));
        expect(ops().indexOf("paths")).toBeLessThan(ops().indexOf("write"));
        expect(await screen.findByText("Put back.")).toBeTruthy();
    });

    it("opens a file's diff, takes a note on a line and sends it to the agent", async () => {
        render(<PhoneChanges session={session} live wake="" />, { wrapper: MessagesWrapper });
        fireEvent.click(await screen.findByRole("button", { name: /^a\.ts/ }));
        fireEvent.click(await screen.findByRole("button", { name: /Note on line 1: \+new/ }));
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "Name it better" } });
        fireEvent.click(screen.getByRole("button", { name: "Add note" }));
        fireEvent.click(screen.getByRole("button", { name: "Send 1 note to the agent" }));
        await waitFor(() => expect(screen.getByText("Sent to the agent.")).toBeTruthy());
        expect(sent.at(-1)).toMatchObject({
            url: "/api/agents/sessions/review",
            body: {
                op: "send",
                input: {
                    sessionId: "s1",
                    comments: [{ path: "a.ts", line: 1, side: "new", code: "+new", body: "Name it better" }]
                }
            }
        });
        expect(screen.queryByRole("button", { name: /^Send \d/ })).toBeNull();
    });

    it("finds where each change starts", () => {
        expect(changeStarts(parseUnifiedDiff(DIFF))).toEqual([1, 6]);
    });
});
