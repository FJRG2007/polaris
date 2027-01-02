import type { SessionUser } from "@/lib/session";
import { preset, PRESETS } from "@/lib/polar/rules/presets";
import { ruleInputSchema } from "@/lib/polar/rules/schema";
import { rule, contains, CARD } from "./fixtures";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ use: true, manages: [] as string[] }));

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/polar/access", () => ({ polarAccessFor: async () => ({ use: state.use }) }));
vi.mock("@/lib/orgs/org-service", () => ({
    requireOrgPermission: async (_actor: unknown, orgId: string, permission: string) => {
        if (permission !== "polar.manage" || !state.manages.includes(orgId)) throw new Error("no");
    }
}));

const { rulesScope, RulesAccessError } = await import("@/lib/polar/rules/access");
const { tryRules } = await import("@/lib/polar/rules/try");

const ORG = "00000000-0000-4000-8000-000000000001";
const person = (more: Partial<SessionUser> = {}) =>
    ({ id: "me", isAdmin: false, ...more }) as SessionUser;

beforeEach(() => {
    state.use = true;
    state.manages = [];
});

describe("who may open a list of rules", () => {
    it("gives a person their own, whatever id they send", async () => {
        await expect(
            rulesScope(person(), { level: "user", ownerId: "other" }, true)
        ).resolves.toEqual({
            level: "user",
            ownerId: "me"
        });
    });

    it("keeps the list for everyone to administrators", async () => {
        await expect(rulesScope(person(), { level: "instance" }, false)).rejects.toThrow(
            RulesAccessError
        );
        await expect(
            rulesScope(person({ isAdmin: true }), { level: "instance" }, true)
        ).resolves.toEqual({
            level: "instance",
            ownerId: ""
        });
    });

    it("keeps an organization's list to whoever manages Polar there", async () => {
        await expect(rulesScope(person(), { level: "org", ownerId: ORG }, false)).rejects.toThrow(
            RulesAccessError
        );
        state.manages = [ORG];
        await expect(rulesScope(person(), { level: "org", ownerId: ORG }, true)).resolves.toEqual({
            level: "org",
            ownerId: ORG
        });
    });

    it("refuses writes while viewing as somebody, and anybody without Polar", async () => {
        const viewing = person({ viewingAs: { mode: "user" } as SessionUser["viewingAs"] });
        await expect(rulesScope(viewing, { level: "user" }, true)).rejects.toThrow(
            RulesAccessError
        );
        await expect(rulesScope(viewing, { level: "user" }, false)).resolves.toBeTruthy();
        state.use = false;
        await expect(rulesScope(person(), { level: "user" }, false)).rejects.toThrow(
            RulesAccessError
        );
        await expect(rulesScope(person(), { level: "nope" }, false)).rejects.toThrow(
            RulesAccessError
        );
    });
});

describe("try it", () => {
    const subject = { userId: "me", orgIds: [], teamIds: [], apiKeyId: null, agentId: null };

    it("says what a rule would do, also while it only watches, with a masked sample", () => {
        const cards = rule(
            {
                action: "redact",
                when: { match: "any", conditions: [{ type: "detector", detector: "card" }] }
            },
            { mode: "monitor", level: "user", ownerId: "me" }
        );
        const blocked = rule(
            { action: "block", when: contains("falcon") },
            { level: "user", ownerId: "me" }
        );
        const result = tryRules([cards, blocked], subject, {
            text: `card ${CARD}`,
            phase: "prompt"
        });
        expect(result.outcome).toBe("redact");
        expect(result.redacted).toBe("card [CARD_1]");
        expect(result.matched).toMatchObject([{ mode: "monitor", sample: "•••• 1111" }]);
    });
});

describe("ready-made rules", () => {
    it("are all valid and only watch", () => {
        for (const id of PRESETS) {
            const made = preset(id, "name", "message");
            expect(ruleInputSchema.safeParse(made).success, id).toBe(true);
            expect(made.mode).toBe("monitor");
        }
    });
});
