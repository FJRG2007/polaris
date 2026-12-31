import { describe, expect, it } from "vitest";
import { viewerProblem } from "@/app/(app)/account/terminals/viewer-problem";

describe("why a terminal did not open in the viewer", () => {
    it("names the relay's own reasons", () => {
        expect(viewerProblem({ code: "offline" })).toEqual({ key: "offline" });
        expect(viewerProblem({ code: "timeout" })).toEqual({ key: "timeout" });
        expect(viewerProblem({ code: "not_found" })).toEqual({ key: "notFound" });
        expect(viewerProblem({ code: "something-new" })).toEqual({ key: "failed" });
    });

    it("turns the terminal's refusals with a next step into that step", () => {
        const refusal = (code: string) => ({
            envelope: { response: { status: "error", error: { code, message: "ignored" } } }
        });
        expect(viewerProblem(refusal("local_control_disabled"))).toEqual({ key: "controlOff" });
        expect(viewerProblem(refusal("bridge_unavailable"))).toEqual({ key: "notReady" });
    });

    it("passes any other refusal through as one short line", () => {
        const answer = {
            envelope: { response: { status: "error", error: { code: "stale_target", message: "pane id\nnot found" } } }
        };
        expect(viewerProblem(answer)).toEqual({ key: "refused", reason: "pane id not found" });
        const long = { envelope: { error: { code: "invalid_request", message: "x".repeat(400) } } };
        const out = viewerProblem(long);
        expect(out.key).toBe("refused");
        expect(out.key === "refused" && out.reason.length).toBe(160);
    });

    it("stays generic when the answer says nothing", () => {
        expect(viewerProblem({ envelope: null })).toEqual({ key: "failed" });
        expect(viewerProblem({ envelope: { response: { status: "error" } } })).toEqual({ key: "failed" });
    });
});

describe("what the viewer asks the terminal", () => {
    it("sends no-parameter actions as {}, the only form the terminal accepts", async () => {
        const { readFileSync } = await import("node:fs");
        const source = readFileSync("src/app/(app)/account/terminals/terminal-viewer.tsx", "utf8");
        expect(source).toContain("params: params ?? {}");
        expect(source).not.toContain("params: params ?? null");
    });
});
