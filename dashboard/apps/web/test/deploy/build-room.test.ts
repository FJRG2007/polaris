/** The room a build gets: the script both sides share, what it writes on a machine, and
 *  how a server over SSH builds inside it. */

import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";

vi.mock("@polaris/db", () => ({ prisma: {} }));

const { buildLimitsView, storedBuildLimits } = await import("@/lib/deploy/build-limits");
const { NO_ROOM, ROOM_SCRIPT, roomLines, roomWords, shimLines } = await import(
    "@/lib/deploy/build-room"
);

const rust = readFileSync(
    new URL("../../../../../crates/polaris-hostd/src/build_room.rs", import.meta.url),
    "utf8"
);

it("runs the same script as the host daemon, and says the same when it cannot", () => {
    expect(rust).toContain(`r#"${ROOM_SCRIPT}"#`);
    expect(rust).toContain(NO_ROOM);
});

it("keeps only limits that make sense, in a group of the service's own", () => {
    expect(storedBuildLimits("A1-b2", {})).toEqual({});
    expect(storedBuildLimits("A1-b2", { limits: { cpus: 1.5, memoryMb: null } })).toEqual({
        limits: { group: "a1-b2", cpus: 1.5 }
    });
    expect(buildLimitsView({ limits: { cpus: -1, memoryMb: 512 } })).toEqual({
        cpus: null,
        memoryMb: null
    });
    expect(roomWords({ group: "a1-b2", cpus: 1.5, memoryMb: 2048 })).toEqual(["a1-b2", "150", "2048"]);
    expect(roomWords(undefined)).toEqual(["any", "0", "0"]);
    expect(() => roomWords({ group: "../a" })).toThrow();
});

describe.skipIf(process.platform === "win32")("on a machine", () => {
    const dir = mkdtempSync(join(tmpdir(), "room-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    /** Run the script over a pretend tree of groups, and read one back. */
    const room = (name: string, files: readonly string[], ...words: string[]) => {
        const root = join(dir, name);
        for (const file of files) {
            mkdirSync(dirname(join(root, file)), { recursive: true });
            writeFileSync(join(root, file), "");
        }
        mkdirSync(root, { recursive: true });
        const { stdout } = spawnSync(
            "sh",
            ["-c", ROOM_SCRIPT.replace("c=/cg;", `c=${root};`), "polaris", ...words],
            { windowsHide: true, encoding: "utf8" }
        );
        return {
            said: stdout.trim(),
            at: (file: string) => readFileSync(join(root, file), "utf8").trim()
        };
    };

    it("puts every build behind the services, and a service's own limits inside that", () => {
        const { said, at } = room("v2", ["cgroup.controllers"], "app", "150", "512");
        expect(said).toBe("POLARIS_BUILD=polaris-build.slice/app");
        expect(at("polaris-build.slice/cpu.weight")).toBe("20");
        expect(Number(at("polaris-build.slice/memory.max"))).toBeGreaterThan(0);
        expect(at("polaris-build.slice/app/cpu.max")).toBe("150000 100000");
        expect(at("polaris-build.slice/app/memory.max")).toBe(String(512 * 1024 * 1024));
        expect(at("polaris-build.slice/app/memory.swap.max")).toBe("0");
    });

    it("takes limits off again when the service no longer has them", () => {
        room("off", ["cgroup.controllers"], "app", "150", "512");
        const { said, at } = room("off", ["cgroup.controllers"], "app", "0", "0");
        expect(said).toBe("POLARIS_BUILD=polaris-build.slice/app");
        expect(at("polaris-build.slice/app/cpu.max")).toBe("max 100000");
        expect(at("polaris-build.slice/app/memory.max")).toBe("max");
    });

    it("does the same where groups are kept the old way", () => {
        const { said, at } = room("v1", ["memory/tasks", "cpu/tasks"], "app", "50", "256");
        expect(said).toBe("POLARIS_BUILD=polaris-build.slice/app");
        expect(at("cpu/polaris-build.slice/app/cpu.cfs_quota_us")).toBe("50000");
        expect(at("memory/polaris-build.slice/app/memory.limit_in_bytes")).toBe(
            String(256 * 1024 * 1024)
        );
    });

    it("says nothing on a machine without groups", () => {
        expect(room("none", [], "app", "150", "512").said).toBe("");
    });

    /** Run a server's lines against an engine that says how it was called. */
    const onServer = (lines: readonly string[], env: Record<string, string>) => {
        const bin = join(dir, "bin");
        mkdirSync(bin, { recursive: true });
        writeFileSync(
            join(bin, "docker"),
            [
                "#!/bin/sh",
                'case "$1" in',
                '    buildx) [ -n "$CURRENT" ] ;;',
                '    run) [ -z "$ROOM" ] || echo "POLARIS_BUILD=$ROOM" ;;',
                '    *) echo "called: $*"; cat ;;',
                "esac"
            ].join("\n")
        );
        chmodSync(join(bin, "docker"), 0o755);
        const { stdout } = spawnSync("sh", ["-c", lines.join("\n")], {
            encoding: "utf8",
            input: "the context",
            env: { ...process.env, ...env, PATH: `${bin}:${process.env.PATH}` }
        });
        return stdout.trim().split("\n");
    };
    const build = 'docker build ${room:+--cgroup-parent "$room"} $old -t app -';
    const limits = { group: "app", cpus: 0.5, memoryMb: 256 };

    it("builds inside the room, with its context untouched", () => {
        expect(onServer([...roomLines(limits), build], { CURRENT: "1", ROOM: "slice/app" })).toEqual([
            "called: build --cgroup-parent slice/app -t app -",
            "the context"
        ]);
    });

    it("builds all the same without one, and says so only when limits were asked for", () => {
        const plain = ["called: build -t app -", "the context"];
        expect(onServer([...roomLines(limits), build], { CURRENT: "1" })).toEqual([NO_ROOM, ...plain]);
        expect(onServer([...roomLines(undefined), build], { CURRENT: "1" })).toEqual(plain);
    });

    it("gives the limits to the old builder itself", () => {
        expect(onServer([...roomLines(limits), build], {})[0]).toBe(
            "called: build --memory 256m --memory-swap 256m --cpu-period 100000 --cpu-quota 50000 -t app -"
        );
    });

    it("reaches a build that another tool starts", () => {
        const shim = join(dir, "shim");
        mkdirSync(shim, { recursive: true });
        const lines = [
            "set -e",
            ...roomLines(undefined),
            ...shimLines(`'${shim}'`),
            "sh -c 'docker build --tag app . </dev/null; docker images </dev/null'"
        ];
        expect(onServer(lines, { CURRENT: "1", ROOM: "slice/any" })).toEqual([
            "called: build --cgroup-parent slice/any --tag app .",
            "called: images"
        ]);
    });
});
