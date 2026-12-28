import { beforeEach, describe, expect, it, vi } from "vitest";
import { changeSceneCandidateAction } from "../../../../places/src/screens/scenes/actions";

const change = vi.fn(async () => null as string | null);
const requireHome = vi.fn(async () => ({ user: { id: "user-1" }, install: { id: "i" } }));
const recordAudit = vi.fn(async () => undefined);
const overLimit = vi.fn(async () => null as string | null);

vi.mock("@polaris/app-host", () => ({
    host: { auditService: { recordAudit: (...args: unknown[]) => recordAudit(...(args as [])) } }
}));
vi.mock("../../../../places/src/lib/access", () => ({
    requireHome: (...args: unknown[]) => requireHome(...(args as [])),
    requireHomeReach: vi.fn()
}));
vi.mock("../../../../places/src/lib/action-guard", () => ({
    guard: async (run: () => Promise<unknown>) => ({ value: await run() }),
    overLimit: (...args: unknown[]) => overLimit(...(args as []))
}));
vi.mock("../../../../places/src/lib/current-place", () => ({ currentPlace: vi.fn() }));
vi.mock("../../../../places/src/lib/scene-tv", () => ({}));
vi.mock("../../../../places/src/lib/scenes", () => ({
    scenes: { change: (...args: unknown[]) => change(...(args as [])) }
}));

const ID = "01890000-0000-7000-8000-000000000001";

beforeEach(() => vi.clearAllMocks());

describe("changeSceneCandidateAction", () => {
    it("refuses anything but a known change to an id", async () => {
        expect(await changeSceneCandidateAction("x", "mark")).toEqual({ refused: "invalid" });
        expect(await changeSceneCandidateAction(ID, "delete")).toEqual({ refused: "invalid" });
        expect(change).not.toHaveBeenCalled();
    });

    it("takes operating the house, and audits only what was allowed", async () => {
        change.mockResolvedValueOnce("forbidden");
        expect(await changeSceneCandidateAction(ID, "publish")).toEqual({ refused: "forbidden" });
        expect(recordAudit).not.toHaveBeenCalled();
        expect(await changeSceneCandidateAction(ID, "mark")).toEqual({});
        expect(requireHome).toHaveBeenCalledWith("home.control");
        expect(change).toHaveBeenLastCalledWith("user-1", ID, "mark");
        expect(recordAudit).toHaveBeenCalledTimes(1);
    });

    it("is refused under a Places limit that does not let this person edit it", async () => {
        overLimit.mockResolvedValueOnce("limited");
        expect(await changeSceneCandidateAction(ID, "publish")).toEqual({ error: "limited" });
        expect(overLimit).toHaveBeenCalledWith("user-1", "edit", { automation: ID });
        expect(change).not.toHaveBeenCalled();
        expect(recordAudit).not.toHaveBeenCalled();
    });
});
