import { describe, expect, it, vi } from "vitest";
import { mentionsSchema } from "@/lib/polar/menu/mentions";

vi.mock("@/lib/computers/computer-bus", () => ({ onRunnerLive: vi.fn(), publishRunnerLive: vi.fn() }));

const { openApps } = await import("@/lib/polar/computer-menu");
const { lastLook, rememberLook } = await import("@/lib/polar/computer-last-look");

describe("the computer in the composer", () => {
    it("offers the apps a computer says are open", () => {
        expect(openApps("Open: Sheets, Notes\nInstalled: Other")).toEqual(["Sheets", "Notes"]);
        expect(openApps("Open: none")).toEqual([]);
    });

    it("keeps a computer mention, with or without an app", () => {
        const ref = { kind: "computer", id: "6f9619ff-8b86-4d01-b42d-00c04fc964ff" };
        expect(mentionsSchema.parse([{ label: "Computer", ref }])[0]!.ref).toEqual({ ...ref, app: "" });
    });

    it("shows a task's last picture to its own person, for a while", () => {
        rememberLook("u1", "t1", "QUJD", 0);
        expect(lastLook("u1", "t1", 1_000)).toBe("QUJD");
        expect(lastLook("u2", "t1", 1_000)).toBeNull();
        expect(lastLook("u1", "t1", 11 * 60_000)).toBeNull();
    });
});
