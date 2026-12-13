/**
 * The one install list split between two screens: Installed models lists what
 * a machine has or is getting, the Model marketplace what it could get. Every
 * row lands in exactly one of them, so moving the finding to the marketplace
 * loses nothing.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => (key: string) => key }));

const { inShow } = await import("@/components/polar/computers/local-models-install");

const KINDS = [
    { kind: "available" },
    { kind: "installed", tag: "a" },
    { kind: "pulling", tag: "a", percent: 10 },
    { kind: "paused", tag: "a" },
    { kind: "failed", tag: "a", code: null }
] as const;

describe("splitting the install list", () => {
    it("puts every row in exactly one of the two screens, and all of them in the whole list", () => {
        for (const state of KINDS) {
            const row = { state } as Parameters<typeof inShow>[0];
            expect(inShow(row, "all")).toBe(true);
            expect(Number(inShow(row, "installed")) + Number(inShow(row, "available"))).toBe(1);
        }
    });

    it("narrows the machine's list to what is still under way for a screen that lists the installed ones itself", () => {
        expect(
            KINDS.filter((state) => inShow({ state } as never, "pending")).map(
                (state) => state.kind
            )
        ).toEqual(["pulling", "paused", "failed"]);
    });

    it("leaves only what is not on the machine to the marketplace", () => {
        expect(KINDS.filter((state) => inShow({ state } as never, "available"))).toEqual([
            { kind: "available" }
        ]);
    });
});
