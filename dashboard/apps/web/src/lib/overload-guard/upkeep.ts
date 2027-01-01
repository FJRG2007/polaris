/**
 * Something Polaris keeps on every server it manages: a script that puts it there, one
 * that takes it away, and what each machine was last found with.
 *
 * On unless somebody turned it off. Each machine is looked at after an update, once a
 * week, and every few hours while it does not answer, a few machines a pass so a fleet
 * is never touched all at once.
 *
 * The scripts run as root on the host, one container at a time with the other host
 * actions; the daemon carries the same ones, and a test holds the two together.
 *
 * Server-only.
 */

import { quoteArgv } from "@polaris/deploy";
import { buildStamp } from "@/lib/build-stamp";
import { HostdClient } from "@polaris/hostd-client";
import { upkeepDue, type UpkeepRecord } from "./report";
import { getSetting, setSetting } from "@/lib/setting-store";
import { LOCAL_MACHINE } from "@/lib/deploy/image-store-lock";
import { onServer, serversWithDeployments } from "@/lib/deploy/server-space";

/** The daemon's `HOST_CONTAINER` and `TOOLS_IMAGE`. */
export const HOST_CONTAINER = "polaris-secscan-host";
export const TOOLS_IMAGE =
    "alpine:3.22@sha256:5291449c3df73caf6ed85e649dec1b9e818b39a5d8c871e97afc13e9cd5e8fa8";

/** The command a server is given over SSH: what the daemon runs on its own machine. */
export function hostScriptCommand(script: string): string {
    return hostCommand(["chroot", "/host", "/bin/sh", "-c", script]);
}

/** The same container, with the host's root at `/host` and `command` run beside it. */
export function hostCommand(command: readonly string[]): string {
    return quoteArgv([
        ...["docker", "run", "--rm", "--name", HOST_CONTAINER, "--cpu-shares", "64"],
        ...["--privileged", "--pid", "host", "--network", "host", "-v", "/:/host"],
        TOOLS_IMAGE,
        ...command
    ]);
}

/** How many machines one pass changes. */
const PER_PASS = 3;

type HostAction = Parameters<HostdClient["hostSecurity"]>[0];

export interface Upkeep<Found> {
    read(machine: string): Promise<UpkeepRecord<Found>>;
    /** Keep the choice, and act on it now without making anybody wait for it. */
    choose(machine: string, wanted: boolean): Promise<void>;
    /** Look at every machine that is due. Returns how many answered. */
    sweep(now?: number): Promise<number>;
}

export function upkeep<Found, Action extends HostAction>(kind: {
    /** Where the choice is kept, before the machine's id. */
    readonly key: string;
    /** Named in the server's log when it could not be changed. */
    readonly what: string;
    readonly on: Action;
    readonly off: Action;
    readonly scripts: Readonly<Record<Action, string>>;
    readonly parse: (output: string) => Found | null;
}): Upkeep<Found> {
    async function run(machine: string, action: Action): Promise<Found | null> {
        if (machine !== LOCAL_MACHINE) {
            const said = await onServer(machine, hostScriptCommand(kind.scripts[action]));
            return said === null ? null : kind.parse(said);
        }
        const answer = await new HostdClient().hostSecurity(action).catch(() => null);
        return answer === null || typeof answer === "string" ? null : kind.parse(answer.output);
    }

    async function read(machine: string): Promise<UpkeepRecord<Found>> {
        const none: UpkeepRecord<Found> = { wanted: true, found: null, triedAt: 0, build: null };
        const raw = await getSetting(`${kind.key}.${machine}`).catch(() => null);
        if (!raw) return none;
        try {
            return { ...none, ...(JSON.parse(raw) as Partial<UpkeepRecord<Found>>) };
        } catch {
            return none;
        }
    }

    const write = (machine: string, record: UpkeepRecord<Found>) =>
        setSetting(`${kind.key}.${machine}`, JSON.stringify(record));

    /** Bring one machine to what was chosen for it. False when it did not answer. */
    async function settle(machine: string, wanted: boolean, now: number): Promise<boolean> {
        const found = await run(machine, wanted ? kind.on : kind.off);
        // Read again: the choice may have been changed while the script was running.
        const kept = await read(machine);
        await write(machine, {
            wanted: kept.wanted,
            found: found ?? kept.found,
            triedAt: now,
            build: found && kept.wanted === wanted ? buildStamp() : null
        });
        return found !== null;
    }

    return {
        read,
        async choose(machine, wanted) {
            await write(machine, { ...(await read(machine)), wanted, build: null });
            void settle(machine, wanted, Date.now()).catch((error: unknown) =>
                console.error(`polaris: a server's ${kind.what} could not be changed:`, error)
            );
        },
        async sweep(now = Date.now()) {
            const servers = await serversWithDeployments().catch(() => []);
            let tried = 0;
            let answered = 0;
            for (const machine of [LOCAL_MACHINE, ...servers.map((server) => server.id)]) {
                if (tried >= PER_PASS) break;
                const kept = await read(machine);
                if (!upkeepDue(kept, buildStamp(), now)) continue;
                tried += 1;
                if (await settle(machine, kept.wanted, now)) answered += 1;
            }
            return answered;
        }
    };
}
