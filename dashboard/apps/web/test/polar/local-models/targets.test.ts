/**
 * A machine on the local models screen is a server or one of the reader's
 * computers, and a computer's entry says what its app reported.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/polar/server-models/service", () => ({ listEngines: vi.fn(async () => []) }));
vi.mock("@/lib/host-service", () => ({ listHosts: vi.fn(async () => []) }));
vi.mock("@/lib/polar/local-models/runtime", () => ({ runtimeView: vi.fn(async () => null) }));
vi.mock("@/lib/polar/local-models/downloads", () => ({ downloadsOn: vi.fn(async () => []) }));
vi.mock("@/lib/polar/local-models/presets", () => ({ listPresets: vi.fn(async () => []) }));
vi.mock("@/lib/computers/computer-service", () => ({ listComputers: vi.fn(async () => [computer({}), computer({ id: "22222222-2222-4222-8222-222222222222", localModels: null })]) }));

import { readTarget } from "@/lib/polar/local-models/targets";
import type { ComputerView } from "@/lib/computers/computer-service";
import { computerEntry, localModelsScreen } from "@/lib/polar/local-models/screen";

const ID = "11111111-1111-4111-8111-111111111111";

function computer(over: Partial<ComputerView>): ComputerView {
    return {
        id: ID,
        name: "Desk",
        online: true,
        lastSeenAt: null,
        platform: "win32",
        osRelease: null,
        runnerVersion: null,
        clis: [],
        tokenHint: "",
        createdAt: "",
        nativeAgent: false,
        localModels: { lanHosts: [], servers: [], install: { hardware: null, runtime: null, jobs: [], installed: [] } },
        ...over
    } as ComputerView;
}

describe("targets", () => {
    it("reads a server or a computer, nothing else", () => {
        expect(readTarget("local")).toEqual({ kind: "server", id: "local" });
        expect(readTarget(`computer:${ID}`)).toEqual({ kind: "computer", id: ID });
        expect(readTarget("computer:nope")).toBeNull();
        expect(readTarget("computer:../x")).toBeNull();
        expect(readTarget(42)).toBeNull();
    });

    it("words a computer's runtime state", () => {
        expect(computerEntry(computer({ online: false })).engine).toBe("stopped");
        expect(computerEntry(computer({})).engine).toBe("none");
        const running = computer({ localModels: { lanHosts: [], servers: [], install: { hardware: null, runtime: { version: "0.9", running: true }, jobs: [], installed: [] } } });
        expect(computerEntry(running)).toMatchObject({ engine: "running", kind: "computer", runnerId: ID, serverId: `computer:${ID}` });
        const installing = computer({ localModels: { lanHosts: [], servers: [], install: { hardware: null, runtime: null, jobs: [{ kind: "runtime", step: "download" }], installed: [] } } });
        expect(computerEntry(installing).engine).toBe("installing");
    });

    it("lists the reader's computers that serve models only when asked, and opens one", async () => {
        const without = await localModelsScreen("u1", true, null, false);
        expect(without.servers.some((entry) => entry.kind === "computer")).toBe(false);
        const withComputers = await localModelsScreen("u1", true, `computer:${ID}`, true);
        expect(withComputers.servers.filter((entry) => entry.kind === "computer").map((entry) => entry.runnerId)).toEqual([ID]);
        expect(withComputers.serverId).toBe(`computer:${ID}`);
        expect(withComputers.computer?.name).toBe("Desk");
        expect(withComputers.view).toBeNull();
    });
});
