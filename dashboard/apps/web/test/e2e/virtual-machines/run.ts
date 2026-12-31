/**
 * The Virtual machines engine against two real Incus servers (servers.sh):
 * everything a machine's page offers, and a machine that writes its clock to
 * disk ten times a second while it is moved from one to the other.
 *
 * Usage: node run.mjs <the directory servers.sh wrote>
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { createReadStream, createWriteStream, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { connect as tcpConnect } from "node:net";
import { spawnSync } from "node:child_process";
import { installSteps } from "../../../../virtual-machines/src/lib/install-plan";
import { DISK_REPAIR_SCRIPT } from "../../../src/lib/disk-health/repair-script";
import { WATCHDOG_SCRIPTS } from "../../../src/lib/overload-guard/watchdog-scripts";
import { decodeTrustToken } from "../../../../virtual-machines/src/model/catalog";
import { IncusEngine } from "../../../../virtual-machines/src/lib/engine/incus";

const dir = process.argv[2]!;
const read = (name: string) => readFileSync(join(dir, name), "utf8").trim();
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

let last = Date.now();
function step(name: string): void {
    const now = Date.now();
    console.log(`ok ${name} (${((now - last) / 1000).toFixed(1)}s)`);
    last = now;
}

async function server(name: string): Promise<IncusEngine> {
    const token = read(`${name}.token`).split("\n").pop()!.trim();
    const address = read(`${name}.address`);
    const made = new IncusEngine({
        connect: () =>
            new Promise((resolve, reject) => {
                const socket = tcpConnect({ host: address, port: 8443 });
                socket.once("connect", () => resolve(socket));
                socket.once("error", reject);
            }),
        identity: { certificatePem: read("client.crt"), keyPem: read("client.key"), serverFingerprint: decodeTrustToken(token)!.fingerprint },
        project: "default",
        pool: "default"
    });
    await made.trustWithToken(token, "polaris");
    const probe = await made.probe();
    assert.equal(probe.trusted, true);
    console.log(`${name}: Incus ${probe.version}`);
    return made;
}

async function status(engine: IncusEngine, name: string): Promise<string | null> {
    return (await engine.listInstances()).find((one) => one.name === name)?.status ?? null;
}

/** Run a line in the machine once its agent answers. */
async function sh(engine: IncusEngine, name: string, line: string, tries = 60): Promise<string> {
    for (let left = tries; ; left -= 1) {
        try {
            const result = await engine.exec(name, { argv: ["sh", "-c", line] });
            assert.equal(result.exitCode, 0, `${line}: ${result.stderr}`);
            return result.stdout.trim();
        } catch (caught) {
            if (left <= 0 || caught instanceof assert.AssertionError) throw caught;
            await sleep(2000);
        }
    }
}

/** Everything a machine's page offers, on one server. */
async function everyday(one: IncusEngine, kind: "container" | "virtual-machine"): Promise<void> {
    const name = `day-${kind === "container" ? "ct" : "vm"}`;
    await one.createInstance({ name, kind, source: { kind: "image", alias: "debian/trixie" }, cpus: 1, memoryMiB: 512, diskGiB: 8, start: true });
    await sh(one, name, "true");
    step(`${kind}: created and answering`);

    await one.writeFile(name, "/root/note.txt", Buffer.from("hello"));
    const file = await one.readPath(name, "/root/note.txt");
    assert.equal(file.kind === "file" && Buffer.from(file.content).toString("utf8"), "hello");
    const folder = await one.readPath(name, "/root");
    assert.ok(folder.kind === "directory" && folder.entries.includes("note.txt"));
    step(`${kind}: files`);

    const cut = await one.exec(name, { argv: ["timeout", "-k", "5", "1", "sh", "-c", "echo out; echo err >&2; sleep 30"] });
    assert.deepEqual([cut.exitCode, cut.stdout.trim(), cut.stderr.trim()], [124, "out", "err"]);
    step(`${kind}: a command, its output and its time limit`);

    // Answering commands comes before the network has given it an address.
    let usage = await one.usage(name);
    for (let look = 0; look < 30 && usage.addresses.length === 0; look++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        usage = await one.usage(name);
    }
    assert.ok(usage.cpuSeconds !== null && usage.networkBytes !== null && usage.addresses.length > 0, JSON.stringify(usage));
    await one.power(name, "pause", false);
    assert.equal(await status(one, name), "Frozen");
    await one.power(name, "resume", false);
    assert.equal(await status(one, name), "Running");
    step(`${kind}: usage, pause, resume`);

    await one.createSnapshot(name, "before", new Date(Date.now() + 86_400_000));
    await one.copyInstance({ from: name, snapshot: "before", to: `${name}-copy`, start: true });
    assert.equal(await sh(one, `${name}-copy`, "cat /root/note.txt"), "hello");
    await one.power(`${name}-copy`, "stop", true);
    await one.deleteInstance(`${name}-copy`);
    step(`${kind}: copied while it runs`);

    await one.setSchedule(name, { every: "daily", keepDays: 7 });
    assert.deepEqual((await one.listInstances()).find((row) => row.name === name)?.schedule, { every: "daily", keepDays: 7 });
    await one.resize(name, { cpus: 2, memoryMiB: 640, diskGiB: null }).then(
        () => step(`${kind}: resized while it runs`),
        (caught: { detail?: string }) => console.log(`note ${kind}: not resized while it runs: ${caught.detail}`)
    );
    await one.deleteFile(name, "/root/note.txt");
    await one.power(name, "stop", true);
    await one.restoreSnapshot(name, "before");
    await one.power(name, "start", false);
    assert.equal(await sh(one, name, "cat /root/note.txt"), "hello");
    await one.deleteSnapshot(name, "before");
    step(`${kind}: snapshot restored`);
}

const CLOCK = "nohup sh -c 'while :; do date +%s%3N >> /root/clock; sync /root/clock; sleep 0.1; done' >/dev/null 2>&1 &";

async function liveMove(one: IncusEngine, two: IncusEngine): Promise<void> {
    const name = "moving";
    await one.createInstance({ name, kind: "virtual-machine", source: { kind: "image", alias: "debian/trixie" }, cpus: 1, memoryMiB: 512, diskGiB: 8, start: false });
    await one.allowLiveMoves(name);
    await one.power(name, "start", false);
    await sh(one, name, "true");
    const boot = await sh(one, name, "cat /proc/sys/kernel/random/boot_id");
    await sh(one, name, CLOCK);
    await sleep(5000);
    step("live move: a machine writing its clock");

    let bytes = 0;
    await one.moveTo(two, name, { live: true, whileRunning: false, refresh: false, without: [] }, (count) => (bytes += count));
    step(`live move: moved, ${(bytes / 1024 / 1024).toFixed(0)} MiB`);
    assert.equal(await status(two, name), "Running");
    const left = await status(one, name);
    console.log(`the original is ${left}`);
    assert.notEqual(left, "Running", "it must never run in both");

    await sleep(5000);
    assert.equal(await sh(two, name, "cat /proc/sys/kernel/random/boot_id"), boot, "it was not restarted");
    const clock = (await sh(two, name, "cat /root/clock")).split("\n").map(Number);
    let longest = 0;
    for (let at = 1; at < clock.length; at += 1) longest = Math.max(longest, clock[at]! - clock[at - 1]!);
    console.log(`${clock.length} ticks, the longest wait between two of them ${longest} ms`);
    assert.ok(clock.length > 80 && longest < 10_000);
    await one.power(name, "stop", true);
    await one.deleteInstance(name);
    assert.equal(await status(two, name), "Running");
    step("live move: the original removed, the machine still running");
}

/** One that cannot move while it runs: copied running, then the rest while it is off. */
async function shortStop(one: IncusEngine, two: IncusEngine, name: string): Promise<void> {
    await sh(one, name, "echo first > /root/kept; sync");
    await one.moveTo(two, name, { live: false, whileRunning: true, refresh: false, without: [] }, () => {});
    step(`${name}: copied while it runs`);
    await sh(one, name, "echo second > /root/kept; sync");
    const off = Date.now();
    await one.power(name, "stop", false);
    await one.moveTo(two, name, { live: false, whileRunning: false, refresh: true, without: [] }, () => {});
    await two.power(name, "start", false);
    console.log(`${name}: off for ${((Date.now() - off) / 1000).toFixed(1)}s`);
    assert.equal(await sh(two, name, "cat /root/kept"), "second");
    step(`${name}: moved with a short stop`);
}

/** Copied out whole while it runs, then brought back as another and with its own address. */
async function wholeCopy(one: IncusEngine, kind: "container" | "virtual-machine"): Promise<void> {
    const name = `whole-${kind}`;
    await one.createInstance({ name, kind, source: { kind: "image", alias: "debian/trixie" }, cpus: 1, memoryMiB: 512, diskGiB: 8, start: true });
    await sh(one, name, "echo kept > /root/note.txt");
    const boot = await sh(one, name, "cat /proc/sys/kernel/random/boot_id");
    const file = join(tmpdir(), `${name}.tar.gz`);
    const { config } = await one.definition(name);
    const address = config["volatile.eth0.hwaddr"] as string;
    console.log(`room: ${JSON.stringify(await one.room())}`);

    await one.createSnapshot(name, "whole");
    await one.copyInstance({ from: name, snapshot: "whole", to: "polaris-backup-whole", start: false, config: { "boot.autostart": "false", "snapshots.schedule": "" } });
    await one.deleteSnapshot(name, "whole");
    const size = await one.exportTo("polaris-backup-whole", createWriteStream(file));
    await one.deleteInstance("polaris-backup-whole");
    assert.equal(await sh(one, name, "cat /proc/sys/kernel/random/boot_id"), boot, "it carried on");
    step(`${kind}: copied out whole while it runs, ${(size / 1024 / 1024).toFixed(0)} MiB`);

    await sh(one, name, "echo changed > /root/note.txt; sync");
    await one.importFrom(`${name}-restored`, createReadStream(file));
    const off = Date.now();
    await one.power(name, "stop", false).catch(() => one.power(name, "stop", true));
    await one.rename(name, `${name}-before`);
    await one.configure(`${name}-before`, { "volatile.eth0.hwaddr": "", "boot.autostart": "false" });
    await one.rename(`${name}-restored`, name);
    await one.configure(name, { "volatile.eth0.hwaddr": address, "volatile.cloud-init.instance-id": String(config["volatile.cloud-init.instance-id"] ?? "") });
    await one.power(name, "start", false);
    console.log(`${name}: off for ${((Date.now() - off) / 1000).toFixed(1)}s`);
    assert.equal(await sh(one, name, "cat /root/note.txt"), "kept");
    assert.equal(await sh(one, name, "cat /sys/class/net/e*/address"), address);
    await one.deleteInstance(`${name}-before`);
    await one.power(name, "stop", true);
    await one.deleteInstance(name);
    step(`${kind}: put back from its file, with its own address`);
}

/** Wait for a machine to come back from a restart. Answers how long it took. */
async function restarted(one: IncusEngine, name: string, boot: string): Promise<number> {
    const at = Date.now();
    for (let now = boot; now === boot; ) {
        assert.ok(Date.now() - at < 8 * 60_000, "it came back");
        await sleep(5000);
        now = await one
            .exec(name, { argv: ["cat", "/proc/sys/kernel/random/boot_id"] })
            .then((done) => done.stdout.trim() || boot, () => boot);
    }
    return Math.round((Date.now() - at) / 1000);
}

/** A server that freezes comes back by itself, and would again: its first process is
 *  made to crash, which is how systemd stops for good without stopping the kernel. */
async function frozen(one: IncusEngine): Promise<void> {
    const name = "freezes";
    await one.createInstance({ name, kind: "virtual-machine", source: { kind: "image", alias: "ubuntu/noble" }, cpus: 1, memoryMiB: 1024, diskGiB: 10, start: true });
    const holds = "ls -l /proc/1/fd | grep -c /dev/watchdog || true";
    const boot = await sh(one, name, "cat /proc/sys/kernel/random/boot_id", 120);
    assert.match(await sh(one, name, WATCHDOG_SCRIPTS["watchdog-on"]), /POLARIS_WATCHDOG=own/);
    assert.match(await sh(one, name, WATCHDOG_SCRIPTS["watchdog-on"]), /POLARIS_WATCHDOG=own/);
    await sh(one, name, "kill -SEGV 1", 0);
    console.log(`back ${await restarted(one, name, boot)} s after it froze`);
    let held = "0";
    for (let tries = 0; held === "0" && tries < 30; tries += 1) {
        await sleep(2000);
        held = await sh(one, name, holds);
    }
    assert.equal(held, "1", "and it is watched again after the restart");
    assert.match(await sh(one, name, WATCHDOG_SCRIPTS["watchdog-off"]), /POLARIS_WATCHDOG=off/);
    assert.equal(await sh(one, name, holds), "0");
    step("a frozen server restarted by itself");

    // The same server with a damaged disk: mended before it is used, once.
    const damage = "cat /sys/fs/ext4/*/errors_count | sort -n | tail -1";
    await sh(one, name, "for f in /sys/fs/ext4/*/trigger_fs_error; do echo test > $f; done; sync; sleep 6");
    assert.notEqual(await sh(one, name, damage), "0");
    const before = await sh(one, name, "cat /proc/sys/kernel/random/boot_id");
    // This image, as many, says its disk is never to be checked.
    const table = await sh(one, name, "cat /etc/fstab");
    const said = await sh(one, name, DISK_REPAIR_SCRIPT);
    console.log(`with a damaged disk: ${said}`);
    assert.match(said, /POLARIS_DISK_REPAIR=scheduled/);
    console.log(`back ${await restarted(one, name, before)} s after it was asked to`);
    assert.match(await sh(one, name, "cat /proc/cmdline"), /fsck.repair=yes/);
    console.log(await sh(one, name, "cat /proc/cmdline /etc/fstab; journalctl -b --no-pager | grep -i fsck | head -20"));
    assert.equal(await sh(one, name, damage), "0", "the disk is mended");
    let left = "1";
    for (let tries = 0; left !== "0" && tries < 60; tries += 1) {
        await sleep(2000);
        left = await sh(one, name, "ls /etc/default/grub.d/*polaris* /etc/systemd/system/polaris-disk* 2>/dev/null | wc -l; ! grep -q fsck.repair /boot/grub/grub.cfg || echo 1");
    }
    assert.equal(left, "0", "and the next restart is an ordinary one");
    assert.equal(await sh(one, name, "cat /etc/fstab"), table);
    await one.power(name, "stop", true);
    await one.deleteInstance(name);
    step("a damaged disk was mended");
}

/** The distribution's old Incus brought up to date under a machine that is on. */
async function update(): Promise<void> {
    const old = (argv: readonly string[], input?: string) => {
        const done = spawnSync("sudo", ["incus", "exec", "old", "--", ...argv], { encoding: "utf8", input: input ?? "" });
        assert.equal(done.status, 0, `${argv.join(" ")}: ${done.stderr}`);
        return done.stdout.trim();
    };
    const running = () => old(["incus", "exec", "keeps-running", "--", "cat", "/proc/1/stat"]).split(" ")[21];
    const before = running();
    const from = old(["incus", "--version"]);
    for (const { argv, input } of installSteps(old(["cat", "/etc/os-release"]))!) old(argv, input);
    console.log(`Incus ${from} -> ${old(["incus", "--version"])}`);
    assert.equal(running(), before, "the machine on it was not restarted");
    step("Incus updated under a running machine");
}

const one = await server("one");
const two = await server("two");
const problems: string[] = [];
async function attempt(name: string, work: () => Promise<void>): Promise<void> {
    try {
        await work();
    } catch (caught) {
        problems.push(name);
        console.error(`FAILED ${name}:`, caught, (caught as { detail?: string }).detail ?? "");
    }
}
await attempt("update", update);
await attempt("container", () => everyday(one, "container"));
await attempt("virtual machine", () => everyday(one, "virtual-machine"));
await attempt("container, whole copy", () => wholeCopy(one, "container"));
await attempt("virtual machine, whole copy", () => wholeCopy(one, "virtual-machine"));
await attempt("frozen", () => frozen(one));
await attempt("live move", () => liveMove(one, two));
await attempt("container, short stop", () => shortStop(one, two, "day-ct"));
await attempt("virtual machine, short stop", () => shortStop(one, two, "day-vm"));
if (problems.length > 0) console.error(`failed: ${problems.join(", ")}`);
process.exit(problems.length > 0 ? 1 : 0);
