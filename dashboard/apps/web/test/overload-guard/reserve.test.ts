/** Memory in reserve: the scripts the two sides share, what a machine says back, and
 *  when it is looked at again. */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { parseReserve, upkeepDue } from "@/lib/overload-guard/report";

const settings = new Map<string, string>();
const asked: string[] = [];
let said: string | null;

vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => void settings.set(key, value)
}));
vi.mock("@/lib/build-stamp", () => ({ buildStamp: () => "build-1" }));
vi.mock("@/lib/deploy/image-store-lock", () => ({ LOCAL_MACHINE: "local" }));
vi.mock("@/lib/deploy/server-space", () => ({
    serversWithDeployments: async () => [1, 2, 3, 4].map((n) => ({ id: `s${n}`, name: `S${n}` })),
    onServer: async (id: string, command: string) => {
        asked.push(`${id} ${command.includes("swapoff") ? "off" : "on"}`);
        return said;
    }
}));
vi.mock("@polaris/hostd-client", () => ({
    HostdClient: class {
        async hostSecurity(action: string) {
            asked.push(`local ${action}`);
            return { exitCode: 0, output: said ?? "" };
        }
    }
}));

const upkeep = await import("@/lib/overload-guard/upkeep");
const { RESERVE_SCRIPTS, reserve } = await import("@/lib/overload-guard/reserve");

beforeEach(() => {
    settings.clear();
    asked.length = 0;
    said = "POLARIS_RESERVE=own 2048\n";
});

it("runs the same scripts, in the same container, as the host daemon", () => {
    const rust = readFileSync(
        new URL("../../../../../crates/polaris-hostd/src/host_security.rs", import.meta.url),
        "utf8"
    );
    for (const script of Object.values(RESERVE_SCRIPTS)) {
        expect(rust).toContain(`r#"${script}"#`);
        expect(spawnSync("sh", ["-n", "-c", script]).status).toBe(0);
    }
    expect(rust).toContain(`"${upkeep.HOST_CONTAINER}"`);
    expect(rust).toContain(`"${upkeep.TOOLS_IMAGE}"`);
});

it("reads what a machine answers, and nothing else", () => {
    expect(parseReserve("noise\nPOLARIS_RESERVE=own 2048\n")).toEqual({
        state: "own",
        megabytes: 2048
    });
    expect(parseReserve("POLARIS_RESERVE=maybe 1")).toBeNull();
    expect(parseReserve("permission denied")).toBeNull();
});

it("reaches a few servers a pass, and leaves the ones it has settled", async () => {
    expect(await reserve.sweep(1_000)).toBe(3);
    expect(asked).toEqual(["local reserve-on", "s1 on", "s2 on"]);
    expect(await reserve.sweep(2_000)).toBe(2);
    expect(asked.slice(3)).toEqual(["s3 on", "s4 on"]);
    expect(await reserve.sweep(3_000)).toBe(0);
});

it("asks again in a few hours when a server did not answer, and after an update", () => {
    const hour = 3_600_000;
    const silent = { wanted: true, found: null, triedAt: hour, build: null };
    expect(upkeepDue(silent, "b", 2 * hour)).toBe(false);
    expect(upkeepDue(silent, "b", 8 * hour)).toBe(true);
    const settled = { ...silent, build: "a" };
    expect(upkeepDue(settled, "a", 8 * hour)).toBe(false);
    expect(upkeepDue(settled, "b", 8 * hour)).toBe(true);
    expect(upkeepDue(settled, "a", 24 * 8 * hour)).toBe(true);
});

it("keeps it off once somebody turned it off", async () => {
    said = "POLARIS_RESERVE=off 0\n";
    await reserve.choose("s1", false);
    await vi.waitFor(async () =>
        expect(await reserve.read("s1")).toMatchObject({
            wanted: false,
            build: "build-1",
            found: { state: "off" }
        })
    );
    expect(asked).toEqual(["s1 off"]);
});

/** Run a script against a made-up machine: its own folders, and the commands that
 *  would touch the real one answered by hand. */
function onMachine(
    action: keyof typeof RESERVE_SCRIPTS,
    machine: { swaps?: string; memory: Record<string, number>; freeMb?: number; fstab?: string },
    root = mkdtempSync(join(tmpdir(), "polaris-reserve-")).replaceAll("\\", "/")
) {
    for (const folder of ["proc", "etc/sysctl.d", "var"]) mkdirSync(`${root}/${folder}`, { recursive: true });
    const lines = Object.entries(machine.memory).map(([name, kb]) => `${name}: ${kb} kB`);
    writeFileSync(`${root}/proc/meminfo`, `${lines.join("\n")}\n`);
    writeFileSync(`${root}/proc/panic`, "0\n");
    writeFileSync(`${root}/proc/swaps`, `Filename Type Size Used\n${machine.swaps ?? ""}`);
    if (machine.fstab !== undefined) writeFileSync(`${root}/etc/fstab`, machine.fstab);
    const stubs = [
        "stat() { echo ext2/ext3; }",
        `df() { printf 'h\\nd 1 1 ${machine.freeMb ?? 50_000} 1 /\\n'; }`,
        "nice() { : > $F; echo \"wrote $size\" >&2; }",
        "chcon() { :; }; sysctl() { :; }; mkswap() { :; }; swapon() { :; }; swapoff() { :; }",
        "command() { return 1; }"
    ];
    const script = RESERVE_SCRIPTS[action]
        .replaceAll("/proc/sys/kernel/panic", `${root}/proc/panic`)
        .replaceAll("/proc/meminfo", `${root}/proc/meminfo`)
        .replaceAll("/proc/swaps", `${root}/proc/swaps`)
        .replaceAll("/var/lib/polaris", `${root}/var`)
        .replaceAll("/etc/", `${root}/etc/`);
    const { stdout, stderr } = spawnSync("sh", ["-c", `${stubs.join("\n")}\n${script}`], {
        encoding: "utf8"
    });
    const read = (path: string) =>
        existsSync(`${root}/${path}`) ? readFileSync(`${root}/${path}`, "utf8") : null;
    return { root, said: parseReserve(stdout), stderr, read };
}

const GB = 1024 * 1024;

it("gives a server with no swap half its memory, 1 GB at least and 4 at most", () => {
    for (const [memory, megabytes] of [
        [GB, 1024],
        [4 * GB, 2048],
        [64 * GB, 4096]
    ] as const) {
        const done = onMachine("reserve-on", {
            memory: { MemTotal: memory, SwapTotal: 0 },
            // With no line break at its end, as somebody editing it by hand leaves it.
            fstab: "UUID=1 / ext4 defaults 0 1"
        });
        expect(done.said).toEqual({ state: "own", megabytes });
        expect(done.read("etc/fstab")?.trim().split("\n")).toEqual([
            "UUID=1 / ext4 defaults 0 1",
            `${done.root}/var/reserve.swap none swap sw,nofail 0 0`
        ]);
        expect(done.read("etc/sysctl.d/90-polaris-reserve.conf")).toBe(
            "kernel.panic = 10\nvm.swappiness = 10\n"
        );
    }
}, 20_000);

it("leaves alone a server with swap of its own, or without the disk to spare", () => {
    const own = onMachine("reserve-on", { memory: { MemTotal: GB, SwapTotal: GB } });
    expect(own.said).toEqual({ state: "other", megabytes: 1024 });
    const listed = onMachine("reserve-on", {
        memory: { MemTotal: GB, SwapTotal: 0 },
        fstab: "/dev/sda2 none swap sw 0 0\n"
    });
    expect(listed.said?.state).toBe("other");
    const full = onMachine("reserve-on", {
        memory: { MemTotal: 8 * GB, SwapTotal: 0 },
        freeMb: 14_000
    });
    expect(full.said?.state).toBe("no-room");
    expect(full.read("var/reserve.swap")).toBeNull();
}, 20_000);

it("takes the file away, unless what is in it would not fit in memory", () => {
    const root = mkdtempSync(join(tmpdir(), "polaris-reserve-")).replaceAll("\\", "/");
    mkdirSync(`${root}/var`, { recursive: true });
    writeFileSync(`${root}/var/reserve.swap`, "");
    const machine = {
        swaps: `${root}/var/reserve.swap file 2097152 1048576\n`,
        fstab: `UUID=1 / ext4 defaults 0 1\n${root}/var/reserve.swap none swap sw,nofail 0 0\n`
    };
    const busy = onMachine("reserve-off", { ...machine, memory: { MemAvailable: GB } }, root);
    expect(busy.said?.state).toBe("in-use");
    expect(busy.read("var/reserve.swap")).not.toBeNull();
    const done = onMachine("reserve-off", { ...machine, memory: { MemAvailable: 4 * GB } }, root);
    expect(done.said?.state).toBe("off");
    expect(done.read("var/reserve.swap")).toBeNull();
    expect(done.read("etc/fstab")).toBe("UUID=1 / ext4 defaults 0 1\n");
}, 20_000);
