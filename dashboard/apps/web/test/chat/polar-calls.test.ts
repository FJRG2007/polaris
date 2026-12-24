/**
 * `@polar` with tools in Chat: reads run as the asker, a change only waits for
 * their approval, tools over secrets are never offered, and only the asker can
 * approve or cancel - once.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ran: { tool: string; input: unknown }[] = [];
const answered: unknown[][] = [];
let row: Record<string, unknown> | null = null;
let claimed = 1;
const created: Record<string, unknown>[] = [];
const sealedCalls: { kind: string; args: unknown[] }[] = [];
/** Why Polar and apps are off in a conversation, by id (`apps-off.ts`). */
const appsOff = new Map<string, "sealed" | "shielded">();
/** Conversations the asker may post in. */
const postable = new Set<string>(["c1", "c2"]);
/** Whether the asker turned lockdown mode on (Account > Security). */
let lockedDown = false;

function entry(name: string, category: string, writes: boolean) {
    return { name, category, writes };
}

const catalogue = [
    entry("tasks_list", "tasks", false),
    entry("tasks_create", "tasks", true),
    entry("vault_items", "vault", false),
    entry("mail_send", "mail", true)
];

vi.mock("@polaris/db", () => ({
    prisma: {
        polarChatCall: {
            findUnique: async () => row,
            create: async ({ data }: { data: Record<string, unknown> }) => void created.push(data),
            deleteMany: async () => ({ count: claimed })
        },
        chatMessage: {
            findUnique: async ({ where }: { where: { id: string } }) =>
                where.id === "m1"
                    ? { body: "Wants to tasks_create" }
                    : {
                          id: "q1",
                          channelId: "c1",
                          authorId: "u1",
                          parentId: null,
                          replyToId: null,
                          body: "@polar make a task",
                          deletedAt: null
                      }
        }
    }
}));
vi.mock("@/lib/mcp/acting-user", () => ({
    actingUser: async (id: string) => ({
        id,
        email: "",
        name: "Ana",
        isAdmin: false,
        sessionId: ""
    })
}));
vi.mock("@polaris/auth", () => ({ polarLockdownOn: async () => lockedDown }));
vi.mock("@/lib/polar/tools", async () => {
    const { withheldUnderLockdown } = await import("@/lib/polar/lockdown");
    const offered = (off: { lockdown?: boolean } | null) =>
        catalogue.filter(
            ({ name, writes }) =>
                off?.lockdown !== true || !withheldUnderLockdown({ name, readOnly: !writes })
        );
    return {
        polarTools: async (_user: unknown, _code: unknown, off: { lockdown?: boolean } | null) => ({
            catalog: offered(off).map(({ name, category }) => ({
                name,
                category,
                description: `${name} tool`
            })),
            tools: Object.fromEntries(
                offered(off).map(({ name }) => [
                    name,
                    {
                        description: `${name} tool`,
                        inputSchema: {},
                        execute: async (input: unknown) => {
                            ran.push({ tool: name, input });
                            return { ok: true, text: `${name} ran` };
                        }
                    }
                ])
            ),
            described: Object.fromEntries(
                catalogue.map(({ name, category, writes }) => [
                    name,
                    { title: name, category, writes, destructive: false }
                ])
            ),
            approval: {}
        })
    };
});
vi.mock("ai", () => ({
    tool: (definition: unknown) => definition
}));
vi.mock("@/lib/chat/polar-mention", () => ({
    answerPolarMention: async (...args: unknown[]) => {
        answered.push(args);
        return "m1";
    }
}));
vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_MASTER_KEY: Buffer.alloc(32, 7).toString("base64") })
}));
vi.mock("@/lib/chat/apps-off", () => {
    const refusal = (reason: string) =>
        Object.assign(new Error(reason), {
            text: {
                key: reason === "sealed" ? "errors.sealedChatNoApps" : "errors.privateChatNoApps"
            }
        });
    return {
        appsOffIn: async (id: string) => appsOff.get(id) ?? null,
        appsOffError: refusal,
        requireAppsOn: async (id: string) => {
            const off = appsOff.get(id);
            if (off) throw refusal(off);
        }
    };
});
vi.mock("@/lib/chat/access", async (original) => ({
    ...(await original<typeof import("@/lib/chat/access")>()),
    channelAccess: async (_actor: unknown, id: string) =>
        postable.has(id) ? { channelId: id, mayPost: true } : null
}));
vi.mock("@/lib/chat/e2ee/sealed-polar", () => ({
    cancelSealedPolar: async (...args: unknown[]) => void sealedCalls.push({ kind: "cancel", args })
}));
vi.mock("@/lib/chat/text", () => ({
    chatWordsFor: async () => (key: string) => key,
    chatText: (_locale: string, text: { key: string }) => text.key
}));

const calls = await import("@/lib/chat/polar-calls");

function pressed(userId: string, value = "call1") {
    const updates: unknown[] = [];
    return {
        updates,
        press: {
            user: { id: userId, isAdmin: false },
            message: {
                id: "m1",
                channelId: "c1",
                replyToId: "q1",
                parentId: null,
                agent: "polar",
                authorLabel: "Polar"
            },
            value,
            values: [],
            fields: {},
            update: async (patch: unknown) => {
                updates.push(patch);
            },
            followUp: async () => "f1"
        }
    };
}

beforeEach(() => {
    ran.length = 0;
    answered.length = 0;
    created.length = 0;
    sealedCalls.length = 0;
    appsOff.clear();
    claimed = 1;
    lockedDown = false;
    row = {
        id: "call1",
        ownerId: "u1",
        messageId: "m1",
        mentionId: "q1",
        tool: "tasks_create",
        input: { list: "Inbox", name: "Fix staging" },
        done: [],
        createdAt: new Date()
    };
});

describe("the tools a mention offers", () => {
    it("runs reads, holds a change without running it, and offers nothing over secrets", async () => {
        const kit = await calls.mentionToolkit("u1");
        expect(kit).not.toBeNull();
        const tools = kit!.tools as Record<
            string,
            { execute: (input: unknown) => Promise<{ text: string }> }
        >;
        expect(Object.keys(tools).sort()).toEqual([
            "find_tools",
            "mail_send",
            "tasks_create",
            "tasks_list"
        ]);

        await tools.tasks_list!.execute({});
        expect(ran).toEqual([{ tool: "tasks_list", input: {} }]);

        const waiting = await tools.tasks_create!.execute({ list: "Inbox" });
        expect(waiting.text).toContain("Not run yet");
        expect(kit!.pending()).toEqual({
            tool: "tasks_create",
            title: "tasks_create",
            input: { list: "Inbox" }
        });
        // One change at a time: a second is refused, the first still waits.
        const second = await tools.mail_send!.execute({ to: "x" });
        expect(second.text).toContain("only one change");
        expect(kit!.pending()?.tool).toBe("tasks_create");
        expect(ran).toHaveLength(1);
    });
});

describe("a mention under lockdown mode", () => {
    it("offers no tool that sends anything out, and keeps the asker's own tasks", async () => {
        lockedDown = true;
        const kit = await calls.mentionToolkit("u1", { channelId: "c1" });
        expect(Object.keys(kit!.tools)).not.toContain("mail_send");
        expect(Object.keys(kit!.tools)).toContain("tasks_create");
    });

    it("runs nothing that sends anything out, even from an offer made before it was turned on", async () => {
        lockedDown = true;
        row = { ...row!, tool: "mail_send", input: { to: "x" } };
        const { press } = pressed("u1");
        await calls.approveCall(press as never);
        expect(ran).toEqual([]);
    });
});

describe("a message Polar sends from a mention", () => {
    const send = async (conversationId: string) => {
        const kit = await calls.mentionToolkit("u1", { channelId: "c1" });
        const tools = kit!.tools as Record<
            string,
            { execute: (input: unknown) => Promise<{ text: string }> }
        >;
        const answer = await tools.chat_send!.execute({ conversationId, body: "hola" });
        return { answer, pending: kit!.pending() };
    };
    beforeEach(() => void catalogue.push(entry("chat_send", "chat", true)));
    afterEach(
        () =>
            void catalogue.splice(
                catalogue.findIndex((item) => item.name === "chat_send"),
                1
            )
    );

    it("is offered for this conversation", async () => {
        const { pending } = await send("c1");
        expect(pending?.tool).toBe("chat_send");
    });

    it("is offered for another one the asker can post in", async () => {
        const { pending } = await send("c2");
        expect(pending?.input).toEqual({ conversationId: "c2", body: "hola" });
    });

    it("cannot target a conversation the asker cannot post in, nor one where apps are off (BUG-0079)", async () => {
        const nowhere = await send("c9");
        expect(nowhere.pending).toBeNull();
        expect(nowhere.answer.text).toContain("cannot be written to from here");
        appsOff.set("c2", "shielded");
        const shielded = await send("c2");
        expect(shielded.pending).toBeNull();
        expect(ran).toHaveLength(0);
    });
});

describe("approving a change", () => {
    it("runs it as the asker, closes the offer without an edit, and answers in a new message (BUG-0079)", async () => {
        const { press, updates } = pressed("u1");
        await calls.approveCall(press as never);
        expect(ran).toEqual([
            { tool: "tasks_create", input: { list: "Inbox", name: "Fix staging" } }
        ]);
        // The offer is settled in place, not an edit, and its buttons come off.
        expect(updates).toEqual([
            { body: "Wants to tasks_create\n\npolar.callApproved", components: [], edited: false }
        ]);
        // The follow-up is a new message: nothing is written over the offer.
        expect(answered[0]?.[1]).toBeNull();
        expect(answered[0]?.[2]).toEqual([
            { tool: "tasks_create", title: "tasks_create", ok: true, text: "tasks_create ran" }
        ]);
    });

    it("runs nothing where advanced chat privacy was turned on since the offer (BUG-0079)", async () => {
        appsOff.set("c1", "shielded");
        const { press, updates } = pressed("u1");
        await expect(calls.approveCall(press as never)).rejects.toMatchObject({
            text: { key: "errors.privateChatNoApps" }
        });
        expect(ran).toHaveLength(0);
        expect(updates).toHaveLength(0);
        expect(answered).toHaveLength(0);
    });

    it("is refused to anybody but the asker, and runs nothing", async () => {
        const { press } = pressed("u2");
        await expect(calls.approveCall(press as never)).rejects.toMatchObject({
            text: { key: "errors.componentNotYours" }
        });
        expect(ran).toHaveLength(0);
    });

    it("runs once when pressed twice", async () => {
        claimed = 0;
        const { press } = pressed("u1");
        await expect(calls.approveCall(press as never)).rejects.toBeTruthy();
        expect(ran).toHaveLength(0);
    });

    it("never runs a call from another message", async () => {
        row = { ...row, messageId: "other" };
        const { press } = pressed("u1");
        await expect(calls.approveCall(press as never)).rejects.toBeTruthy();
        expect(ran).toHaveLength(0);
    });

    it("never runs one left waiting past its day", async () => {
        row = { ...row, createdAt: new Date(Date.now() - calls.CALL_TTL_MS - 1000) };
        const { press } = pressed("u1");
        await expect(calls.approveCall(press as never)).rejects.toBeTruthy();
        expect(ran).toHaveLength(0);
    });
});

describe("canceling a change", () => {
    it("runs nothing and says so on the message", async () => {
        const { press, updates } = pressed("u1");
        await calls.cancelCall(press as never);
        expect(ran).toHaveLength(0);
        expect(updates).toEqual([{ body: "polar.callCancelled", components: [], edited: false }]);
    });
});

describe("a change as it is shown", () => {
    it("names it and lists its fields, cut short", () => {
        const text = calls.describeCall(
            {
                tool: "tasks_create",
                title: "Create task",
                input: { name: "a\nb", empty: "", long: "x".repeat(300) }
            },
            (title) => `**${title}**`
        );
        const lines = text.split("\n");
        expect(lines[0]).toBe("**Create task**");
        expect(lines[1]).toBe("- name: a b");
        expect(lines[2]!.length).toBeLessThan(220);
        expect(lines).toHaveLength(3);
    });
});

describe("a change offered in a sealed conversation", () => {
    const call = {
        tool: "tasks_create",
        title: "tasks_create",
        input: { list: "Inbox", name: "Fix staging" }
    };
    const earlier = [{ tool: "tasks_list", title: "tasks_list", ok: true, text: "3 tasks" }];
    const hold = () =>
        calls.holdCall({
            id: "call1",
            ownerId: "u1",
            messageId: "m1",
            mentionId: "q1",
            call,
            done: earlier,
            sealed: true
        });

    it("is kept with no word of it in the clear, and opens back whole", async () => {
        await hold();
        const kept = created[0]!;
        expect(kept).toMatchObject({ id: "call1", tool: "tasks_create", input: {} });
        const stored = JSON.stringify(kept);
        expect(stored).not.toContain("Fix staging");
        expect(stored).not.toContain("3 tasks");
        expect(calls.openHeld(kept as never)).toEqual({
            input: call.input,
            done: earlier,
            sealed: true
        });
        // Plain rows read as before.
        expect(calls.openHeld({ id: "x", input: { a: 1 }, done: [] })).toEqual({
            input: { a: 1 },
            done: [],
            sealed: false
        });
    });

    it("does not open on another row", async () => {
        await hold();
        expect(
            calls.openHeld({ ...(created[0] as { input: unknown; done: unknown }), id: "call2" })
        ).toBeNull();
        const done = created[0]!.done as { sealed: { ciphertext: string } };
        const bytes = Buffer.from(done.sealed.ciphertext, "base64");
        bytes[0] = bytes[0]! ^ 1;
        expect(
            calls.openHeld({
                id: "call1",
                input: {},
                done: { sealed: { ...done.sealed, ciphertext: bytes.toString("base64") } }
            })
        ).toBeNull();
    });

    it("never runs on approval: Polar does not act in a sealed conversation (BUG-0079)", async () => {
        await hold();
        row = { ...row, ...created[0], createdAt: new Date() };
        const { press, updates } = pressed("u1");
        await expect(calls.approveCall(press as never)).rejects.toMatchObject({
            text: { key: "errors.sealedChatNoApps" }
        });
        expect(ran).toHaveLength(0);
        expect(updates).toHaveLength(0);
        expect(answered).toHaveLength(0);
    });

    it("runs nothing when the kept change no longer opens", async () => {
        await hold();
        row = {
            ...row,
            ...created[0],
            id: "call1",
            done: { sealed: { ciphertext: "AAAA", nonce: "AAAA", keyId: "x" } },
            createdAt: new Date()
        };
        const { press } = pressed("u1");
        await expect(calls.approveCall(press as never)).rejects.toMatchObject({
            text: { key: "errors.componentGone" }
        });
        expect(ran).toHaveLength(0);
    });

    it("is canceled sealed, never with a clear body", async () => {
        await hold();
        row = { ...row, ...created[0], createdAt: new Date() };
        const { press, updates } = pressed("u1");
        await calls.cancelCall(press as never);
        expect(ran).toHaveLength(0);
        expect(updates).toEqual([]);
        expect(sealedCalls).toEqual([
            { kind: "cancel", args: ["c1", "m1", "polar.callCancelled"] }
        ]);
    });
});
