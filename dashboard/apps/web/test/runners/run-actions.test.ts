/** What a press on a run may do, and everything that stops it. */

import { translatorFor } from "@/lib/i18n/translate";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ requirePermission: vi.fn() }));
const ci = vi.hoisted(() => ({ listCiRepos: vi.fn(), github: vi.fn() }));
const served = vi.hoisted(() => ({ canWriteActions: vi.fn() }));
const audit = vi.hoisted(() => ({ recordAudit: vi.fn() }));

vi.mock("@/lib/session", () => session);
vi.mock("@/lib/runners/ci-repos", () => ci);
vi.mock("@/lib/runners/served-repos", () => served);
vi.mock("@/lib/audit-service", () => audit);
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => translatorFor("en-US", "runners") }));

const { runAction } = await import("@/app/(app)/apps/runners/run-actions");
const press = { repo: "a/b", run: 42, action: "rerunFailed" };

beforeEach(() => {
    vi.resetAllMocks();
    session.requirePermission.mockResolvedValue({ id: "me" });
    ci.listCiRepos.mockResolvedValue([{ key: "a/b", owner: "a", repo: "b" }]);
    ci.github.mockResolvedValue(new Response(null, { status: 201 }));
    served.canWriteActions.mockResolvedValue(true);
});

describe("acting on a run", () => {
    it("asks GitHub for the owner's own repository, and records it", async () => {
        await expect(runAction(press)).resolves.toEqual({});
        expect(ci.listCiRepos).toHaveBeenCalledWith("me");
        expect(ci.github.mock.calls[0]![1]).toBe("/actions/runs/42/rerun-failed-jobs");
        expect(audit.recordAudit).toHaveBeenCalledOnce();
    });

    it("refuses a repository that is not one of theirs", async () => {
        await expect(runAction({ ...press, repo: "evil/other" })).resolves.toHaveProperty("error");
        expect(ci.github).not.toHaveBeenCalled();
    });

    it("refuses anybody without system.manage", async () => {
        session.requirePermission.mockRejectedValue(new Error("redirect"));
        await expect(runAction(press)).rejects.toThrow();
        expect(session.requirePermission).toHaveBeenCalledWith("system.manage");
        expect(ci.github).not.toHaveBeenCalled();
    });

    it("does not offer GitHub what the App may not do", async () => {
        served.canWriteActions.mockResolvedValue(false);
        await expect(runAction(press)).resolves.toHaveProperty("error");
        expect(ci.github).not.toHaveBeenCalled();
    });

    it("never builds a path from a run that is not a number", async () => {
        await expect(runAction({ ...press, run: "1/../../x" })).resolves.toHaveProperty("error");
        expect(ci.github).not.toHaveBeenCalled();
    });

    it("says when GitHub refuses, and records nothing", async () => {
        ci.github.mockResolvedValue(new Response(null, { status: 403 }));
        await expect(runAction(press)).resolves.toHaveProperty("error");
        expect(audit.recordAudit).not.toHaveBeenCalled();
    });
});
