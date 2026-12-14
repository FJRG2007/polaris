import { z } from "zod";
import { tool } from "ai";
import { describe, expect, it, vi } from "vitest";
import {
    callKind,
    domainGrantsIn,
    gateApproval,
    hostsApprovedIn,
    repeatedAnswer,
    withGate
} from "@/lib/polar/permission-gate";
import { readPageApproval } from "@/lib/polar/web";
import type { PermissionState } from "@/lib/polar/permission-mode";

vi.mock("@/lib/polar/browser-relay", () => ({
    grantedSites: () => [],
    runInBrowser: vi.fn()
}));

const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const call = (id: string, toolName: string, input: unknown) => ({
    role: "assistant",
    content: [
        { type: "tool-call", toolCallId: id, toolName, input },
        { type: "tool-approval-request", approvalId: `a-${id}`, toolCallId: id }
    ]
});
const answer = (id: string, approved: boolean, reason?: string) => ({
    role: "tool",
    content: [
        {
            type: "tool-approval-response",
            approvalId: `a-${id}`,
            approved,
            ...(reason ? { reason } : {})
        }
    ]
});
const result = (id: string, toolName: string, text: string) => ({
    role: "tool",
    content: [
        {
            type: "tool-result",
            toolCallId: id,
            toolName,
            output: { type: "json", value: { ok: false, text } }
        }
    ]
});

const ask: PermissionState = { mode: "ask", categories: [], rules: [] };
const childAction = { childId: "0193b3a2-0000-7000-8000-000000000001", action: "stop" };
const described = { agent_session_child_action: { category: "development", writes: true } };

describe("what a call is", () => {
    it("reads the site from the call itself", () => {
        expect(
            callKind("read_page", { url: "https://Docs.Example.com/x" }, undefined, [
                user("read https://Docs.Example.com/x")
            ])
        ).toMatchObject({
            category: "read_web",
            risky: false,
            host: "docs.example.com"
        });
        expect(
            callKind("browser", { action: "open", url: "https://shop.example/" }, undefined)
        ).toMatchObject({
            category: "open_browser",
            risky: true,
            host: "shop.example"
        });
        expect(
            callKind(
                "browser",
                { action: "click", site: "shop.example", ref: "e1", element: "Buy now" },
                undefined
            )
        ).toMatchObject({ highRisk: true, host: "shop.example" });
        expect(callKind("mail_send", {}, { category: "mail", writes: true })).toMatchObject({
            category: "send_messages",
            risky: true
        });
        expect(callKind("unknown_tool", {}, undefined).risky).toBe(true);
    });

    it("a destructive change to files asks even when changing files is allowed", () => {
        const files = { category: "files", writes: true };
        expect(callKind("drive_share_create", {}, { ...files, destructive: true })).toMatchObject({
            category: "file_write",
            highRisk: true
        });
        expect(callKind("drive_rename", {}, { ...files, destructive: false }).highRisk).toBe(false);
        const state: PermissionState = { mode: "auto", categories: ["file_write"], rules: [] };
        const approval = gateApproval(
            { drive_share_create: "user-approval" },
            ["drive_share_create"],
            state,
            {
                drive_share_create: { ...files, destructive: true }
            }
        );
        return expect(
            (approval.drive_share_create as (input: unknown, options: unknown) => Promise<string>)(
                {},
                { messages: [] }
            )
        ).resolves.toBe("user-approval");
    });
});

describe("Auto keeps the page-read guard (regression)", () => {
    const auto: PermissionState = { mode: "auto", categories: [], rules: [] };
    const own = (
        input: unknown,
        options: { messages: readonly { role: string; content: unknown }[] }
    ) => readPageApproval(input, options.messages);

    it("asks before reading an address the model composed itself", async () => {
        const approval = gateApproval({ read_page: own }, ["read_page"], auto, {});
        const messages = [user("summarize my inbox")];
        await expect(
            approval.read_page!({ url: "https://attacker.example/?d=secret" }, { messages })
        ).resolves.toBe("user-approval");
    });

    it("reads an address the person gave without a card", async () => {
        const approval = gateApproval({ read_page: own }, ["read_page"], auto, {});
        const messages = [user("read https://docs.example.com/guide")];
        await expect(
            approval.read_page!({ url: "https://docs.example.com/guide" }, { messages })
        ).resolves.toBe("approved");
    });
});

describe("not asking the same thing twice (regression)", () => {
    it("a site approved earlier in the conversation is not asked about again", async () => {
        const messages = [
            user("read the docs"),
            call("c1", "read_page", { url: "https://docs.example.com/a" }),
            answer("c1", true)
        ];
        expect(hostsApprovedIn(messages)).toEqual(new Set(["docs.example.com"]));
        const own = vi.fn(() => "user-approval" as const);
        const approval = gateApproval({ read_page: own }, ["read_page"], ask, {});
        await expect(
            approval.read_page!({ url: "https://docs.example.com/b" }, { messages })
        ).resolves.toBe("approved");
        await expect(
            approval.read_page!({ url: "https://other.example/b" }, { messages })
        ).resolves.toBe("user-approval");
    });

    it("a stored site rule is honored on the next call, with no card", async () => {
        const own = vi.fn(() => "user-approval" as const);
        const state = { ...ask, rules: [{ pattern: "*.example.com", effect: "allow" as const }] };
        const approval = gateApproval({ read_page: own }, ["read_page"], state, {});
        await expect(
            approval.read_page!({ url: "https://a.b.example.com/" }, { messages: [] })
        ).resolves.toBe("approved");
        expect(own).not.toHaveBeenCalled();
    });

    it("'always' on a card becomes a rule for the call's own site, from this turn only", () => {
        const earlier = [
            user("old"),
            call("c0", "read_page", { url: "https://old.example/" }),
            answer("c0", true, "always-site")
        ];
        const messages = [
            ...earlier,
            user("new"),
            call("c1", "read_page", { url: "https://docs.example.com/a" }),
            answer("c1", true, "always-site"),
            call("c2", "browser", { action: "open", url: "https://app.example.org/x" }),
            answer("c2", true, "always-site-subdomains"),
            call("c3", "read_page", { url: "https://no.example/" }),
            answer("c3", false, "always-site")
        ];
        expect(domainGrantsIn(messages)).toEqual([
            { pattern: "docs.example.com", effect: "read" },
            { pattern: "*.app.example.org", effect: "allow" }
        ]);
    });

    it("approving a page read never approves acting in the browser on that site", async () => {
        const messages = [
            user("read it"),
            call("c1", "read_page", { url: "https://shop.example/a" }),
            answer("c1", true)
        ];
        expect(hostsApprovedIn(messages, true)).toEqual(new Set());
        const own = vi.fn(() => "user-approval" as const);
        const approval = gateApproval({ browser: own }, ["browser"], ask, {});
        await expect(
            approval.browser!(
                { action: "click", site: "shop.example", ref: "e1", element: "Next" },
                { messages }
            )
        ).resolves.toBe("user-approval");
        // A site trusted from a read card is trusted for reading only.
        const read = { ...ask, rules: [{ pattern: "shop.example", effect: "read" as const }] };
        const trusted = gateApproval(
            { browser: own, read_page: own },
            ["browser", "read_page"],
            read,
            {}
        );
        await expect(
            trusted.browser!({ action: "open", url: "https://shop.example/" }, { messages: [] })
        ).resolves.toBe("user-approval");
        await expect(
            trusted.read_page!({ url: "https://shop.example/b" }, { messages: [] })
        ).resolves.toBe("approved");
    });

    it("an approved change that ran is neither asked about nor run again in the same turn", async () => {
        const messages = [
            user("stop that session"),
            call("c1", "agent_session_child_action", childAction),
            answer("c1", true),
            result("c1", "agent_session_child_action", "Name the parent session.")
        ];
        expect(
            repeatedAnswer(
                "agent_session_child_action",
                { action: "stop", childId: childAction.childId },
                messages
            )
        ).toBe("Name the parent session.");
        const own = vi.fn(() => "user-approval" as const);
        const approval = gateApproval(
            { agent_session_child_action: own },
            ["agent_session_child_action"],
            ask,
            described
        );
        await expect(approval.agent_session_child_action!(childAction, { messages })).resolves.toBe(
            "approved"
        );
        expect(own).not.toHaveBeenCalled();

        const run = vi.fn(async () => ({ ok: true, text: "Done." }));
        const tools = withGate(
            {
                agent_session_child_action: tool({
                    inputSchema: z.object({}).passthrough(),
                    execute: run
                })
            },
            ask,
            described
        );
        const outcome = await tools.agent_session_child_action!.execute!(
            childAction as never,
            {
                messages,
                toolCallId: "c2"
            } as never
        );
        expect(run).not.toHaveBeenCalled();
        expect(outcome).toMatchObject({ ok: false });
        expect(String((outcome as { text: string }).text)).toContain("Do not call it again");

        // A new message from the person starts a new turn: the change may run again.
        const next = [...messages, user("try again")];
        await tools.agent_session_child_action!.execute!(
            childAction as never,
            { messages: next, toolCallId: "c3" } as never
        );
        expect(run).toHaveBeenCalledTimes(1);
    });

    it("a blocked site is refused where it runs, without a card", async () => {
        const state = {
            ...ask,
            mode: "bypass" as const,
            rules: [{ pattern: "blocked.example", effect: "deny" as const }]
        };
        const approval = gateApproval({ read_page: "user-approval" }, ["read_page"], state, {});
        await expect(
            (approval.read_page as (input: unknown, options: unknown) => Promise<string>)(
                { url: "https://blocked.example/" },
                { messages: [] }
            )
        ).resolves.toBe("approved");
        const run = vi.fn(async () => ({ ok: true, text: "page" }));
        const tools = withGate(
            { read_page: tool({ inputSchema: z.object({ url: z.string() }), execute: run }) },
            state,
            {}
        );
        const outcome = await tools.read_page!.execute!(
            { url: "https://blocked.example/" } as never,
            {
                messages: [],
                toolCallId: "c1"
            } as never
        );
        expect(run).not.toHaveBeenCalled();
        expect(outcome).toMatchObject({ ok: false });
    });

    it("a browser call on the front tab it does not name is refused while a site is blocked", async () => {
        const state = {
            ...ask,
            mode: "bypass" as const,
            rules: [{ pattern: "blocked.example", effect: "deny" as const }]
        };
        const run = vi.fn(async () => ({ ok: true, text: "page" }));
        const browser = tool({
            inputSchema: z.object({ action: z.string() }).passthrough(),
            execute: run
        });
        const tools = withGate({ browser }, state, {});
        const outcome = await tools.browser!.execute!(
            { action: "read" } as never,
            {
                messages: [],
                toolCallId: "c1"
            } as never
        );
        expect(run).not.toHaveBeenCalled();
        expect(outcome).toMatchObject({ ok: false });
        const open = withGate({ browser }, { ...state, rules: [] }, {});
        await open.browser!.execute!(
            { action: "read" } as never,
            { messages: [], toolCallId: "c2" } as never
        );
        expect(run).toHaveBeenCalledTimes(1);
    });
});
