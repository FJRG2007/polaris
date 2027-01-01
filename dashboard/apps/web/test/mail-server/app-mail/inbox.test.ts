/** Mail that arrives for an application: kept once, told once, and read back whole. */

import { beforeEach, expect, it, vi } from "vitest";
import * as core from "@polaris/core";

const state = vi.hoisted(() => ({
    waiting: [] as object[],
    marked: [] as string[][],
    rows: new Map<string, Record<string, unknown>>(),
    told: [] as unknown[][],
    sender: null as Record<string, unknown> | null
}));

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "test-master-key" }) }));
vi.mock("@polaris/db", () => ({
    prisma: {
        mailAppSender: {
            findMany: async ({ where }: { where: { receives: { hasSome: string[] } } }) =>
                (state.sender!.receives as string[]).some((one) => where.receives.hasSome.includes(one))
                    ? [state.sender]
                    : []
        },
        mailAppReceived: {
            upsert: async ({ create }: { create: Record<string, unknown> }) => {
                const key = String(create.engineId);
                const row = state.rows.get(key) ?? { id: `row-${key}`, ...create };
                state.rows.set(key, row);
                return row;
            }
        }
    }
}));
vi.mock("@/lib/mail-server/app-mail/send", () => ({ MailAppRefusal: class extends Error {} }));
vi.mock("@/lib/mail-server/operations", () => ({ listDomains: vi.fn(), reservedAt: vi.fn() }));
vi.mock("@/lib/mail-server/access", () => ({
    MailServerAccessError: class extends Error {},
    adminCredentials: vi.fn(),
    seal: vi.fn(),
    unseal: () => "password"
}));
vi.mock("@/lib/mail-server/transport", () => ({ endpointFor: async () => ({}) }));
vi.mock("@/lib/mail-server/stalwart", () => ({
    mailSession: async () => ({ accountId: "c", downloadUrl: "" }),
    download: vi.fn(),
    call: async (_endpoint: unknown, _who: unknown, calls: core.JmapCall[]) => ({
        methodResponses: calls.map(([name, args, id]) => {
            if (name === "Email/set") {
                state.marked.push(Object.keys((args as { update: object }).update));
                state.waiting = [];
                return [name, { updated: {} }, id];
            }
            return [name, { list: state.waiting }, id];
        })
    })
}));
vi.mock("@/lib/notifications/outbound-hooks", () => ({
    queueSubjectEvent: async (...input: unknown[]) => state.told.push(input)
}));

const { heardArrivals, parsed } = await import("@/lib/mail-server/app-mail/inbox");

const server = { id: "srv", applicationId: "app", primaryDomain: "shop.test" } as never;
const message = (id: string, extra: object = {}) => ({
    id,
    size: 10,
    receivedAt: "2026-12-31T00:00:00Z",
    subject: "Hi",
    from: [{ name: "Ana", email: "Ana@Example.com" }],
    hasAttachment: false,
    "header:Delivered-To:asText": " support@shop.test",
    "header:X-Spam-Status:asText": "No",
    ...extra
});

beforeEach(() => {
    state.waiting = [];
    state.marked = [];
    state.rows.clear();
    state.told = [];
    state.sender = { id: "sender-1", receives: ["support@shop.test"] };
});

it("reads the mailbox of the project written to, tagged addresses included", async () => {
    state.waiting = [message("a"), message("b", { subject: null, "header:X-Spam-Status:asText": "Yes, score=9" })];
    await heardArrivals(server, ["Support+vip@shop.test", "ana@shop.test"]);
    expect(state.told.map(([subject, event, key]) => [subject, event, key])).toEqual([
        ["mail.app:sender-1", "email.received", "mail:row-a"],
        ["mail.app:sender-1", "email.received", "mail:row-b"]
    ]);
    expect(state.told.map(([, , , data]) => data)).toMatchObject([
        { address: "support@shop.test", from: { address: "ana@example.com", name: "Ana" }, spam: false },
        { subject: "", spam: true }
    ]);
    expect(state.marked).toEqual([["a", "b"]]);
});

it("leaves mail for everybody else alone", async () => {
    state.waiting = [message("a")];
    await heardArrivals(server, ["ana@shop.test"]);
    expect(state.rows.size).toBe(0);
});

it("reads the same message again under the id it already had", async () => {
    state.waiting = [message("a")];
    await heardArrivals(server, ["support@shop.test"]);
    // Polaris stopped before the engine heard it was handled.
    state.waiting = [message("a")];
    await heardArrivals(server, ["support@shop.test"]);
    expect(state.rows.size).toBe(1);
    expect(new Set(state.told.map(([, , key]) => key))).toEqual(new Set(["mail:row-a"]));
});

it("gives back the text, the people and the attachments", async () => {
    const raw = [
        "From: Ana <ana@example.com>",
        "To: Team <support@shop.test>, leo@example.com",
        "Message-ID: <1@example.com>",
        "In-Reply-To: <0@shop.test>",
        "Subject: Hi",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="x"',
        "",
        "--x",
        "Content-Type: text/html; charset=utf-8",
        "",
        '<p>Hola</p><img src="https://example.com/p.png">',
        "--x",
        "Content-Type: text/plain",
        'Content-Disposition: attachment; filename="note.txt"',
        "Content-Transfer-Encoding: base64",
        "",
        "YWJj",
        "--x--",
        ""
    ].join("\r\n");
    const read = await parsed(Buffer.from(raw));
    expect(read).toMatchObject({
        to: [
            { address: "support@shop.test", name: "Team" },
            { address: "leo@example.com", name: "" }
        ],
        messageId: "<1@example.com>",
        inReplyTo: "<0@shop.test>"
    });
    expect(read.html).toContain('<img src="https://example.com/p.png">');
    expect(read.attachments).toEqual([
        { filename: "note.txt", contentType: "text/plain", contentId: null, size: 3, content: "YWJj" }
    ]);
});
