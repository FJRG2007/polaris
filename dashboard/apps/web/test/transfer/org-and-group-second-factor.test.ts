/**
 * Transferring an organization's ownership, a chat group, or a Drive file
 * (moved, not copied) goes through the shared second-factor guard every time:
 * its refusal comes back as is and nothing changes hands.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    refusal: { error: "errors.noSecondFactor", code: "no-second-factor" } as null | Record<string, unknown>
}));
const transferProofRefusal = vi.fn(async () => state.refusal);
const transferOrg = vi.fn(async () => {});
const transferGroup = vi.fn(async () => {});
const sendTransfer = vi.fn(async () => [{ id: "t1" }]);
const user = { id: "user-me", name: "Fixture", isAdmin: false, sessionId: "s1" };

vi.mock("@/lib/transfer/second-factor", () => ({ transferProofRefusal }));
vi.mock("@/lib/session", () => ({
    requireUser: async () => user,
    requirePermission: async () => user,
    requirePermissionAny: async () => user
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async () => (key: string) => key,
    getLocale: async () => "en-US"
}));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn(async () => {}) }));
vi.mock("@/lib/orgs/org-service", async (actual) => ({
    ...(await actual<Record<string, unknown>>()),
    requireOrgOwner: vi.fn(async () => {}),
    transferOrg
}));
vi.mock("@/lib/chat/chat-service", async (actual) => ({
    ...(await actual<Record<string, unknown>>()),
    transferGroup
}));
vi.mock("@/lib/drive-transfer-service", async (actual) => ({
    ...(await actual<Record<string, unknown>>()),
    sendTransfer
}));

beforeEach(() => {
    state.refusal = { error: "errors.noSecondFactor", code: "no-second-factor" };
    vi.clearAllMocks();
});

describe("transferOrgAction", () => {
    it("refuses without the second factor and keeps the owner", async () => {
        const { transferOrgAction } = await import("@/app/(app)/account/organizations/actions");
        expect(await transferOrgAction("org-fixture", "user-next")).toEqual(state.refusal);
        expect(transferProofRefusal).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "s1" }));
        expect(transferOrg).not.toHaveBeenCalled();
    });
});

describe("transferGroupAction", () => {
    it("refuses without the second factor and keeps the owner", async () => {
        const { transferGroupAction } = await import("@/app/(app)/chat/actions");
        const answer = await transferGroupAction("channel-fixture", "018f2b7a-0000-7000-8000-0000000000f1");
        expect(answer).toEqual(state.refusal);
        expect(transferProofRefusal).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "s1" }));
        expect(transferGroup).not.toHaveBeenCalled();
    });
});

describe("sendTransferAction", () => {
    const input = (mode: "move" | "copy") => ({
        connectionId: "018f2b7a-0000-7000-8000-0000000000a9",
        path: "docs/report.txt",
        mode,
        to: [{ userId: "018f2b7a-0000-7000-8000-0000000000f2" }]
    });

    it("refuses a move without the second factor and sends nothing", async () => {
        const { sendTransferAction } = await import("@/app/(app)/drive/transfer-actions");
        expect(await sendTransferAction(input("move") as never)).toEqual(state.refusal);
        expect(sendTransfer).not.toHaveBeenCalled();
    });

    it("sends a copy without asking: nothing changes hands", async () => {
        const { sendTransferAction } = await import("@/app/(app)/drive/transfer-actions");
        await sendTransferAction(input("copy") as never);
        expect(transferProofRefusal).not.toHaveBeenCalled();
    });
});
