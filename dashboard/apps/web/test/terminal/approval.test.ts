/**
 * The approval screen's read of a waiting request: a terminal is linked whatever
 * the account holds, its key is offered only what the account holds, and every
 * other client is still refused when nothing is left.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

let held: string[] = [];

vi.mock("@polaris/auth", () => ({ scopesAvailableTo: async () => held }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/device-grace", () => ({ newDeviceRefusal: async () => null }));
vi.mock("@/app/(app)/account/security/action-messages", () => ({
    localized: async (value: unknown) => value
}));
vi.mock("@/lib/cli/sign-in", () => ({
    answerCliSignIn: async () => true,
    describeCliSignIn: async (_code: string, _now: Date, kind: string) => ({
        userCode: "BCDFGHJK",
        device: "desk",
        kind,
        scopes:
            kind === "terminal" ? ["polar.use", "polar.spend", "terminal.control"] : ["deploy.read"]
    })
}));

const { describeSignInFor } = await import("@/lib/cli/approval");
const user = { id: "u1", isAdmin: false } as never;

beforeEach(() => {
    held = [];
});

describe("describing a terminal's request", () => {
    it("can be approved by an account with no Polar access", async () => {
        held = ["terminal.control"];
        const found = await describeSignInFor(user, "BCDFGHJK", "terminal");
        expect(found.error).toBeUndefined();
        expect(found.pending).toMatchObject({
            scopes: ["terminal.control"],
            withheld: ["polar.use", "polar.spend"]
        });
    });

    it("can be approved by an account that holds none of it, and offers nothing", async () => {
        const found = await describeSignInFor(user, "BCDFGHJK", "terminal");
        expect(found.pending?.scopes).toEqual([]);
    });

    it("never offers more than the account holds", async () => {
        held = ["polar.use", "deploy.manage"];
        const found = await describeSignInFor(user, "BCDFGHJK", "terminal");
        expect(found.pending?.scopes).toEqual(["polar.use"]);
    });

    it("still refuses the command line when nothing is left", async () => {
        const found = await describeSignInFor(user, "BCDFGHJK", "cli");
        expect(found).toEqual({ error: "cli.errors.noScopes" });
    });
});
