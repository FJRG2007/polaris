// @vitest-environment jsdom
/** A commit message half written outlives the panel it is written in. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const load = async () => {
    vi.resetModules();
    return import("@/lib/polar/workbench/commit-draft");
};

beforeEach(() => sessionStorage.clear());

describe("a commit message", () => {
    it("is there after a reload, for its own session", async () => {
        const before = await load();
        before.writeCommitDraft("a", { message: "Half a mess" });
        before.writeCommitDraft("a", { amend: true });
        const after = await load();
        expect(after.commitDraft("a")).toEqual({ message: "Half a mess", amend: true });
        expect(after.commitDraft("b")).toEqual({ message: "", amend: false });
    });

    it("leaves nothing behind once it is emptied", async () => {
        const drafts = await load();
        drafts.writeCommitDraft("a", { message: "x" });
        expect(sessionStorage.length).toBe(1);
        drafts.writeCommitDraft("a", { message: "" });
        expect(sessionStorage.length).toBe(0);
    });

    it("starts empty over something stored that is not one", async () => {
        sessionStorage.setItem("polar.commit:a", "{broken");
        expect((await load()).commitDraft("a")).toEqual({ message: "", amend: false });
    });
});
