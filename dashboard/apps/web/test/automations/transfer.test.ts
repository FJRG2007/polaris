/**
 * Export and import: a round trip keeps the automation, no secret or typed-in
 * credential leaves, a bad file is refused with the reason, nothing is dropped
 * silently, and a reader imports nothing.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    current: null as Awaited<
        ReturnType<(typeof import("./fixtures/fake-prisma"))["createFakeDb"]>
    > | null
}));
const access = vi.hoisted(() => ({ edit: true }));

// No quota on anybody here: the write runs as it stands.
vi.mock("@/lib/limits/room", () => ({
    withRoom: async (_user: string, _checks: unknown, write: (db: unknown) => unknown) =>
        write((await import("@polaris/db")).prisma)
}));
vi.mock("@polaris/db", async () => {
    const { createFakeDb: make } = await import("./fixtures/fake-prisma");
    db.current = make();
    return { prisma: db.current.prisma };
});
vi.mock("@/lib/automations/runner", () => ({
    automationRunner: async () => ({ id: "u1", isAdmin: false }),
    mayReadShelf: async () => true,
    mayEditShelf: async () => access.edit,
    mayAllowLocalNetwork: async () => false
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/app-extensions/registry", () => ({ appAutomationNodes: async () => [] }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k".repeat(64) }) }));
vi.mock("@/lib/automations/secrets", () => ({
    listSecrets: async () => [{ id: SECRET, name: "Billing API", kind: "token" }]
}));

const SECRET = "01890000-0000-7000-8000-0000000000aa";
const transfer = await import("@/lib/automations/transfer");

const fake = () => db.current!;
const actor = { id: "u1", isAdmin: false };
const mine = { orgId: null, userId: "u1" };

const graph = (): core.AutomationGraph =>
    core.automationGraphSchema.parse({
        nodes: [
            { id: "start", type: "core.manual", pinned: { who: "a@example.com" } },
            {
                id: "call",
                type: "core.http",
                config: {
                    url: "https://user:pass@api.example.com/x?api_key=abc&page=2",
                    auth: { kind: "bearer", secretId: SECRET },
                    headers: [
                        { name: "Authorization", value: "Bearer typed-in" },
                        { name: "Accept", value: "application/json" }
                    ]
                }
            }
        ]
    });

async function seed() {
    const row = await fake().prisma.automation.create({
        data: {
            name: "Invoices",
            description: "",
            draft: graph(),
            enabled: false,
            userId: "u1",
            mode: "single",
            maxRuns: 10,
            rateLimit: 20,
            tags: ["money"],
            updatedAt: new Date()
        }
    });
    return row.id as string;
}

beforeEach(() => {
    fake().reset();
    access.edit = true;
});

describe("export", () => {
    it("carries no secret, typed credential or pinned data", async () => {
        const text = JSON.stringify(await transfer.exportAutomations(actor, [await seed()]));
        for (const leak of [SECRET, "typed-in", "abc", "user:pass", "a@example.com"])
            expect(text).not.toContain(leak);
        expect(text).toContain("Billing API");
        expect(text).toContain("page=2");
        expect(text).toContain("application/json");
    });
});

describe("import", () => {
    it("round trips into a draft with the chosen secret", async () => {
        const file = await transfer.exportAutomations(actor, [await seed()]);
        const read = core.readAutomationFile(JSON.stringify(file));
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        const ref = read.file.automations[0]!.secrets[0]!.ref;
        const { created, skipped } = await transfer.importAutomations(actor, mine, read.file, {
            [ref]: SECRET
        });
        expect(skipped).toEqual([]);
        const row = await fake().prisma.automation.findUnique({ where: { id: created[0]! } });
        expect(row).toMatchObject({ name: "Invoices", tags: ["money"], createdById: "u1" });
        expect(row!.enabled).toBeFalsy();
        const call = (row!.draft as core.AutomationGraph).nodes[1]!;
        expect(call.config).toMatchObject({ auth: { kind: "bearer", secretId: SECRET } });
    });

    it("refuses a secret that is not the shelf's", async () => {
        const file = await transfer.exportAutomations(actor, [await seed()]);
        await expect(
            transfer.importAutomations(actor, mine, file, {
                [file.automations[0]!.secrets[0]!.ref]: "01890000-0000-7000-8000-0000000000bb"
            })
        ).rejects.toMatchObject({ code: "secretMissing" });
    });

    it("says why a file is not one of these", () => {
        const reason = (text: string) => {
            const read = core.readAutomationFile(text);
            return read.ok ? "ok" : read.reason;
        };
        expect(reason("{")).toBe("notJson");
        expect(reason("{}")).toBe("notAutomations");
        expect(reason('{"format":"polaris.automations","version":2}')).toBe("newerVersion");
        expect(reason('{"format":"polaris.automations","version":1,"automations":[]}')).toBe(
            "invalid"
        );
        expect(reason("x".repeat(core.TRANSFER_LIMITS.characters + 1))).toBe("tooLarge");
    });

    it("names what it cannot read or does not have", async () => {
        const file = await transfer.exportAutomations(actor, [await seed()]);
        const odd = {
            ...file,
            automations: [
                { ...file.automations[0]!, name: "Broken", graph: { nodes: 3 }, secrets: [] },
                {
                    ...file.automations[0]!,
                    name: "Foreign",
                    graph: { nodes: [{ id: "a", type: "acme.action.ping" }] },
                    secrets: []
                }
            ]
        };
        const preview = await transfer.previewImport(actor, mine, odd);
        expect(preview.items[0]).toMatchObject({ readable: false });
        expect(preview.items[1]).toMatchObject({ unknown: ["acme.action.ping"] });
        const done = await transfer.importAutomations(actor, mine, odd, {});
        expect(done.skipped).toEqual(["Broken"]);
        expect(done.created).toHaveLength(1);
    });

    it("is refused to a reader", async () => {
        const file = await transfer.exportAutomations(actor, [await seed()]);
        access.edit = false;
        await expect(transfer.importAutomations(actor, mine, file, {})).rejects.toMatchObject({
            code: "forbidden"
        });
    });
});
