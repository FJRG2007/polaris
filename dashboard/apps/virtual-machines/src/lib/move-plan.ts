/**
 * Whether a machine can go to another server, and how: decided from what both
 * servers say, before anything is touched. Pure, so every case is tested
 * without a server.
 */

import type { InstanceDefinition } from "./engine/incus";

/**
 * `live`: it keeps running all the way. `short`: copied while it runs, then
 * stopped only for what changed meanwhile. `off`: it is off, and stays off.
 */
export type MoveMode = "live" | "short" | "off";

/** What keeps it from moving at all. */
export type MoveProblem = "paused" | "nameTaken" | "profile" | "network" | "hardware" | "disk" | "memory" | "ports";

/** Why a machine that is on has to stop for a moment. */
export type MoveReason = "container" | "version" | "setting" | "installer";

export interface MovePlan {
    readonly mode: MoveMode;
    /** Set with `short` alone. */
    readonly reason: MoveReason | null;
    /** With `version`: which of the two servers is behind. */
    readonly behind: readonly ("here" | "there")[];
    readonly problems: readonly MoveProblem[];
    /** The other server's network gives it another address. */
    readonly newAddress: boolean;
    /** Devices left behind: an installer's disc, of no use once it is off. */
    readonly without: readonly string[];
}

export interface OtherServer {
    readonly extensions: ReadonlySet<string>;
    readonly instances: readonly string[];
    readonly profiles: readonly string[];
    /** The networks this machine uses, as that server knows them. */
    readonly networks: ReadonlyMap<string, { readonly managed: boolean; readonly address: string | null } | null>;
    readonly freeMemoryMiB: number | null;
}

/**
 * What a server needs so the machine is never running in two places: without
 * it the original carries on after the move, and what it writes is lost.
 */
const HAND_OVER = "instance_migration_keep_paused";

/** Parts of the server it is on: another server has others, or none. */
const HARDWARE = new Set(["gpu", "usb", "pci", "infiniband", "unix-char", "unix-block", "unix-hotplug"]);

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The networks a machine's cards are on, by the name its server gives them. */
export function networksOf(machine: InstanceDefinition): string[] {
    const cards = Object.values({ ...machine.expanded_devices, ...machine.devices }).filter((device) => device.type === "nic");
    return [...new Set(cards.map((card) => text(card.network) || text(card.parent)).filter(Boolean))];
}

export function planMove(
    machine: InstanceDefinition,
    memoryMiB: number | null,
    here: { readonly extensions: ReadonlySet<string>; readonly networks: OtherServer["networks"] },
    there: OtherServer
): MovePlan {
    const problems = new Set<MoveProblem>();
    const without: string[] = [];
    if (there.instances.includes(machine.name)) problems.add("nameTaken");
    if (machine.profiles.some((name) => !there.profiles.includes(name))) problems.add("profile");
    if (machine.status !== "Running" && machine.status !== "Stopped") problems.add("paused");

    for (const [name, device] of Object.entries({ ...machine.expanded_devices, ...machine.devices })) {
        if (HARDWARE.has(text(device.type))) problems.add("hardware");
        else if (device.type === "disk" && device.path !== "/") {
            // The disc Polaris attached to install from; any other disk holds something.
            if (name === "install" && device.source) without.push(name);
            else problems.add("disk");
        }
    }

    let newAddress = false;
    for (const name of networksOf(machine)) {
        const [near, far] = [here.networks.get(name), there.networks.get(name)];
        if (!far) problems.add("network");
        // A network a server runs by itself ends at that server.
        else if (near?.managed || far.managed) newAddress = true;
    }

    const running = machine.status === "Running";
    if (running && memoryMiB !== null && there.freeMemoryMiB !== null && memoryMiB > there.freeMemoryMiB) problems.add("memory");

    const reason: MoveReason | null = !running
        ? null
        : machine.type === "container"
          ? "container"
          : without.length > 0
            ? "installer"
            : !here.extensions.has(HAND_OVER) || !there.extensions.has(HAND_OVER)
              ? "version"
              : text(machine.expanded_config["migration.stateful"]) !== "true"
                ? "setting"
                : null;
    const behind = reason !== "version" ? [] : (["here", "there"] as const).filter((which) => !(which === "here" ? here : there).extensions.has(HAND_OVER));
    return { mode: !running ? "off" : reason ? "short" : "live", reason, behind, problems: [...problems], newAddress, without };
}
