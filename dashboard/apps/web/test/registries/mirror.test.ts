/** The Docker Hub mirror: its address, the script both sides share, what the script does
 *  to a machine, and which servers are asked for it. */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { MIRROR_SCRIPT } from "@/lib/registries/mirror-script";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mirrorSchema, parseMirror } from "@/lib/registries/mirror-form";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const settings = new Map<string, string>();
const asked: string[] = [];
let said: string | null;

vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => void settings.set(key, value)
}));
vi.mock("@/lib/build-stamp", () => ({ buildStamp: () => "build-1" }));
vi.mock("@/lib/local-server", () => ({ getLocalServerName: async () => null }));
vi.mock("@/lib/deploy/image-store-lock", () => ({ LOCAL_MACHINE: "local" }));
vi.mock("@/lib/deploy/server-space", () => ({
    serversWithDeployments: async () => [{ id: "s1", name: "S1" }],
    onServer: async (id: string, command: string) => {
        asked.push(`${id} ${/https:\S+$/.exec(command)?.[0] ?? "none"}`);
        return said;
    }
}));
vi.mock("@polaris/hostd-client", () => ({
    HostdClient: class {
        async hostSecurity(action: string, target: { mirror?: string }) {
            asked.push(`${action} ${target.mirror ?? "none"}`);
            return { exitCode: 0, output: said ?? "" };
        }
    }
}));

const mirrors = await import("@/lib/registries/mirror");
const M = "https://mirror.example.com";
const HOUR = 3_600_000;

beforeEach(() => {
    settings.clear();
    asked.length = 0;
    said = "POLARIS_MIRROR=on\n";
});

it("keeps one form of an address, and refuses what is not one", () => {
    const read = (typed: string) => {
        const parsed = mirrorSchema.safeParse(typed);
        return parsed.success ? parsed.data : parsed.error.issues[0]?.message;
    };
    expect(read(" Mirror.Example.com/ ")).toBe(M);
    expect(read("https://10.0.0.5:5000")).toBe("https://10.0.0.5:5000");
    expect(read("http://mirror.example.com")).toBe("needsHttps");
    expect(read("registry-1.docker.io")).toBe("isDockerHub");
    for (const bad of ["", "https://", "https://a b", `${M}/v2`, `${M}?a`, "https://me:pw@host"])
        expect(read(bad), bad).toBe("invalid");
});

it("runs the same script as the host daemon, and reads only its own answer", () => {
    const rust = readFileSync(
        new URL("../../../../../crates/polaris-hostd/src/host_security.rs", import.meta.url),
        "utf8"
    );
    expect(rust).toContain(`r#"${MIRROR_SCRIPT}"#`);
    expect(spawnSync("sh", ["-n", "-c", MIRROR_SCRIPT], { windowsHide: true }).status).toBe(0);
    expect(parseMirror("noise\nPOLARIS_MIRROR=refused\n")).toBe("refused");
    expect(parseMirror("POLARIS_MIRROR=maybe")).toBeNull();
});

describe("which servers are asked", () => {
    it("touches none until a mirror is chosen", async () => {
        expect(await mirrors.sweepMirror()).toBe(0);
        expect(asked).toEqual([]);
        expect(await mirrors.mirrorView()).toEqual({ mirror: null, servers: [] });
    });

    it("asks every server at once, then leaves them alone", async () => {
        await mirrors.chooseMirror(M);
        await vi.waitFor(async () =>
            expect((await mirrors.mirrorView()).servers.map((one) => one.state)).toEqual(["on", "on"])
        );
        expect([...asked].sort()).toEqual([`mirror-set ${M}`, `s1 ${M}`]);
        expect(await mirrors.sweepMirror()).toBe(0);
    });

    it("takes it away everywhere it was", async () => {
        await mirrors.chooseMirror(M);
        await vi.waitFor(() => expect(asked).toHaveLength(2));
        said = "POLARIS_MIRROR=off\n";
        await mirrors.chooseMirror(null);
        await vi.waitFor(() => expect(asked.slice(2).sort()).toEqual(["mirror-set none", "s1 none"]));
    });

    it("says a server did not answer, and tries it again hours later", async () => {
        said = null;
        await mirrors.chooseMirror(M);
        await vi.waitFor(() => expect(asked).toHaveLength(2));
        const later = Date.now() + HOUR;
        await vi.waitFor(async () =>
            expect((await mirrors.mirrorView(later)).servers[1]?.state).toBe("silent")
        );
        expect(await mirrors.sweepMirror(later)).toBe(0);
        expect(asked).toHaveLength(2);
        said = "POLARIS_MIRROR=on\n";
        expect(await mirrors.sweepMirror(Date.now() + 8 * HOUR)).toBe(2);
    });
});

// A pretend machine with a real shell and a real jq, which is what CI's Linux has.
const real = process.platform === "linux" && spawnSync("jq", ["--version"], { windowsHide: true }).status === 0;
describe.skipIf(!real)("on a machine", () => {
    const dir = mkdtempSync(join(tmpdir(), "mirror-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const harness = fileURLToPath(new URL("./fixtures/mirror-machine.sh", import.meta.url));
    const on = (name: string) => {
        writeFileSync(join(dir, "script"), MIRROR_SCRIPT);
        const { stdout } = spawnSync("bash", [harness, join(dir, "script"), join(dir, name), name], {
            windowsHide: true,
            encoding: "utf8"
        });
        const lines = stdout.trim().split("\n");
        const value = (key: string) =>
            lines.find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1);
        return {
            said: lines.filter((line) => line.startsWith("POLARIS_")).map((line) => line.slice(15)),
            file: value("file"),
            hups: Number(value("hups")),
            left: value("left")?.trim()
        };
    };
    const only = `{"registry-mirrors":["${M}"]}`;
    const own = '{"log-driver":"local","registry-mirrors":["https://own.example.com"]}';

    it.each([
        ["new", ["on", "on"], only, 1],
        ["off", ["on", "off"], own, 2],
        ["changed", ["on", "on"], only, 2],
        ["untouched", ["off"], '{"log-driver":"local"}', 0],
        // It was there before Polaris, so it is not Polaris's to take away.
        ["already", ["on", "off"], only, 0],
        ["invalid", ["refused"], '{"bad-key":1}', 0],
        ["broken", ["unsupported"], "", 0],
        ["link", ["unsupported"], "{}", 0],
        ["flags", ["unsupported"], "", 0],
        ["inside", ["unsupported"], "", 0],
        ["none", ["unsupported"], "", 0],
        // The engine never took it: the file is back as it was.
        ["deaf", ["refused"], '{"log-driver":"local"}', 2],
        ["old-engine", ["on"], only, 1]
    ])(
        "%s",
        (name, answers, file, hups) => {
            const machine = on(name);
            expect(machine).toMatchObject({ said: answers, file, hups });
            expect(["", "daemon.json"]).toContain(machine.left);
        },
        40_000
    );
});
