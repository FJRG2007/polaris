/**
 * Memory in reserve on every server Polaris manages.
 *
 * A machine with no swap has nothing between "full" and "processes are being ended",
 * and most cloud machines ship without any. Each one gets a file for it, half its
 * memory and 4 GB at most, used only once memory runs short - enough for the overload
 * guard to act while the machine still answers. It is never made where there is swap
 * already, where the disk has less than 10 GB to spare besides, or on a file system
 * it is not safe on. A machine that dies in a kernel panic restarts by itself.
 *
 * The scripts run as root on the host, one container at a time with the other host
 * actions; the daemon carries the same ones, and a test holds the two together.
 *
 * Server-only.
 */

import { quoteArgv } from "@polaris/deploy";
import { buildStamp } from "@/lib/build-stamp";
import { HostdClient } from "@polaris/hostd-client";
import { getSetting, setSetting } from "@/lib/setting-store";
import { LOCAL_MACHINE } from "@/lib/deploy/image-store-lock";
import { onServer, serversWithDeployments } from "@/lib/deploy/server-space";
import { parseReserve, reserveDue, type Reserve, type ReserveRecord } from "./report";

export const RESERVE_SCRIPTS = {
    "reserve-on": `D=/var/lib/polaris; F=$D/reserve.swap; C=/etc/sysctl.d/90-polaris-reserve.conf; total=$(awk '/^SwapTotal:/{print $2}' /proc/meminfo); mem=$(awk '/^MemTotal:/{print $2}' /proc/meminfo); if [ "$(cat /proc/sys/kernel/panic 2>/dev/null)" = 0 ]; then mkdir -p /etc/sysctl.d && echo 'kernel.panic = 10' > $C && sysctl -q -w kernel.panic=10 >/dev/null 2>&1; fi; if grep -qs "^$F " /proc/swaps; then echo "POLARIS_RESERVE=own $((total/1024))"; exit 0; fi; if [ "\${total:-0}" -gt 0 ] || grep -Eqs '^[^#[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+swap[[:space:]]' /etc/fstab; then echo "POLARIS_RESERVE=other $((\${total:-0}/1024))"; exit 0; fi; size=$((mem/2048)); [ $size -lt 1024 ] && size=1024; [ $size -gt 4096 ] && size=4096; mkdir -p $D || { echo 'POLARIS_RESERVE=unsupported 0'; exit 0; }; case $(stat -f -c %T $D 2>/dev/null) in ext2/ext3|xfs) ;; *) echo 'POLARIS_RESERVE=unsupported 0'; exit 0 ;; esac; free=$(df -Pm $D | awk 'NR==2{print $4}'); [ "\${free:-0}" -ge $((size+10240)) ] || { echo 'POLARIS_RESERVE=no-room 0'; exit 0; }; umask 077; rm -f $F; slow='nice -n 19'; command -v ionice >/dev/null 2>&1 && slow="$slow ionice -c3"; if $slow dd if=/dev/zero of=$F bs=1M count=$size conv=fsync 2>/dev/null && { chcon -t swapfile_t $F 2>/dev/null || true; } && mkswap $F >/dev/null 2>&1 && swapon $F 2>/dev/null; then [ -n "$(tail -c1 /etc/fstab 2>/dev/null)" ] && echo >> /etc/fstab; echo "$F none swap sw,nofail 0 0" >> /etc/fstab; echo 'vm.swappiness = 10' >> $C; sysctl -q -w vm.swappiness=10 >/dev/null 2>&1; echo "POLARIS_RESERVE=own $size"; else rm -f $F; echo 'POLARIS_RESERVE=unsupported 0'; fi`,
    "reserve-off": `D=/var/lib/polaris; F=$D/reserve.swap; C=/etc/sysctl.d/90-polaris-reserve.conf; if grep -qs "^$F " /proc/swaps; then used=$(awk -v f=$F '$1==f{print $4}' /proc/swaps); left=$(awk '/^MemAvailable:/{print $2}' /proc/meminfo); if [ "\${left:-0}" -le $((\${used:-0}+262144)) ] || ! swapoff $F 2>/dev/null; then echo 'POLARIS_RESERVE=in-use 0'; exit 0; fi; fi; [ -f $F ] && sed -i "\\|^$F |d" /etc/fstab; rm -f $F; [ -f $C ] && sed -i '/^vm.swappiness/d' $C; echo 'POLARIS_RESERVE=off 0'`
} as const;
type ReserveAction = keyof typeof RESERVE_SCRIPTS;

/** The daemon's `HOST_CONTAINER` and `TOOLS_IMAGE`. */
export const HOST_CONTAINER = "polaris-secscan-host";
export const TOOLS_IMAGE =
    "alpine:3.22@sha256:5291449c3df73caf6ed85e649dec1b9e818b39a5d8c871e97afc13e9cd5e8fa8";

/** The command a server is given over SSH: what the daemon runs on its own machine. */
export function reserveCommand(action: ReserveAction): string {
    return quoteArgv([
        ...["docker", "run", "--rm", "--name", HOST_CONTAINER, "--cpu-shares", "64"],
        ...["--privileged", "--pid", "host", "--network", "host", "-v", "/:/host"],
        ...[TOOLS_IMAGE, "chroot", "/host", "/bin/sh", "-c", RESERVE_SCRIPTS[action]]
    ]);
}

async function run(machine: string, action: ReserveAction): Promise<Reserve | null> {
    if (machine !== LOCAL_MACHINE) {
        const said = await onServer(machine, reserveCommand(action));
        return said === null ? null : parseReserve(said);
    }
    const answer = await new HostdClient().hostSecurity(action).catch(() => null);
    return answer === null || typeof answer === "string" ? null : parseReserve(answer.output);
}

const key = (machine: string) => `servers.reserve.${machine}`;

export async function readReserve(machine: string): Promise<ReserveRecord> {
    const none: ReserveRecord = { wanted: true, found: null, triedAt: 0, build: null };
    const raw = await getSetting(key(machine)).catch(() => null);
    if (!raw) return none;
    try {
        return { ...none, ...(JSON.parse(raw) as Partial<ReserveRecord>) };
    } catch {
        return none;
    }
}

/** Bring one machine to what was chosen for it. False when it did not answer. */
async function settle(machine: string, wanted: boolean, now: number): Promise<boolean> {
    const found = await run(machine, wanted ? "reserve-on" : "reserve-off");
    // Read again: the choice may have been changed while a file was being written.
    const kept = await readReserve(machine);
    await setSetting(
        key(machine),
        JSON.stringify({
            wanted: kept.wanted,
            found: found ?? kept.found,
            triedAt: now,
            build: found && kept.wanted === wanted ? buildStamp() : null
        } satisfies ReserveRecord)
    );
    return found !== null;
}

/** Keep the choice, and act on it now without making anybody wait for a file of
 *  several gigabytes to be written. */
export async function chooseReserve(machine: string, wanted: boolean): Promise<void> {
    const kept = await readReserve(machine);
    await setSetting(key(machine), JSON.stringify({ ...kept, wanted, build: null }));
    void settle(machine, wanted, Date.now()).catch((error: unknown) =>
        console.error("polaris: a server's memory reserve could not be changed:", error)
    );
}

/** How many servers one pass writes a file on, so a fleet is not slowed down at once. */
const PER_PASS = 3;

/** Look at every machine that is due. Returns how many answered. */
export async function sweepReserves(now = Date.now()): Promise<number> {
    const servers = await serversWithDeployments().catch(() => []);
    let tried = 0;
    let answered = 0;
    for (const machine of [LOCAL_MACHINE, ...servers.map((server) => server.id)]) {
        if (tried >= PER_PASS) break;
        const kept = await readReserve(machine);
        if (!reserveDue(kept, buildStamp(), now)) continue;
        tried += 1;
        if (await settle(machine, kept.wanted, now)) answered += 1;
    }
    return answered;
}
