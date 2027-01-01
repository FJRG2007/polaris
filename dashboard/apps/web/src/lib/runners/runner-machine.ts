/**
 * The machine a pool runs its jobs on, whichever machine that is.
 *
 * Polaris reaches a registered server over SSH and the box it runs on through the
 * host daemon, and those are genuinely different: one has a login that can be
 * given a directory to work in, the other only has a container engine on the far
 * side of an allowlist. Everything above this file - the reconciler, the pool
 * service - should not have to know which it is holding, so both are driven
 * through one interface and picked once, here.
 */

import { RunnerHost } from "./runner-host";
import type { CallbackRoute } from "./callback-route";
import type { RunnerRelease } from "./runner-release";
import { LocalRunnerHost } from "./local-runner-host";
import { LOCAL_SERVER_ID, type JobFacts, type MachineResources, type RunnerContainerLimits, type RunnerIsolation, type RunnerPriority, type VmSupport } from "@polaris/core";

/** Where one ephemeral runner can be found again on the machine. */
export interface RunnerHandle {
    readonly isolation: RunnerIsolation;
    /** Container name, or the pid of the detached process. */
    readonly handle: string;
}

/** What the machine turned out to be, asked rather than remembered: a container
 *  engine can be installed, removed, or have its group membership revoked long
 *  after the machine was enrolled. */
export interface RunnerProbe {
    readonly platform: string;
    readonly arch: string;
    readonly containerEngine: boolean;
    /** Whether it can boot virtual machines. */
    readonly vm: VmSupport;
    readonly resources: MachineResources;
}

/** What one runner is started with, beyond the runner itself. */
export interface RunnerStart {
    readonly name: string;
    readonly isolation: RunnerIsolation;
    readonly release: RunnerRelease;
    readonly jitConfig: string;
    /** What a contained runner may take from the machine. */
    /** `diskGb` is set for a virtual machine. */
    readonly limits: RunnerContainerLimits & { readonly diskGb?: number };
    /** Whether it yields to everything else on the machine. */
    readonly priority: RunnerPriority;
    /** Polaris's own private address, for a repository whose jobs report back. */
    readonly callback: CallbackRoute;
    /**
     * The script GitHub runs once a job has been assigned to this runner and
     * before any step of it runs. It is what decides whether the job is allowed
     * at all, so it is attached at start rather than configured on the machine:
     * a runner without it is a runner that would take anything.
     */
    readonly guard: string;
    /** The secrets this runner's jobs may read, as environment variables. Every
     *  value is a single line, which is what both ways of carrying them can
     *  actually represent. */
    readonly secrets: Readonly<Record<string, string>>;
}

/** What was left of a runner once it was taken off the machine. */
export interface RunnerRemains {
    /** The tail of its log - the only account of why one that never registered
     *  gave up. */
    readonly log: string;
    /** What the job turned out to be, as the guard recorded it, or null when the
     *  runner was stood down before it was ever given one. */
    readonly facts: JobFacts | null;
}

/** One job of Polaris's own engine: a throwaway container that waits for its
 *  job to be written into it. */
export interface EngineStart {
    readonly name: string;
    readonly image: string;
    readonly limits: RunnerContainerLimits;
    readonly priority: RunnerPriority;
}

/** `unknown` is a machine that did not answer, which says nothing about the job. */
export type JobContainerState = "running" | "exited" | "gone" | "unknown";

export interface JobBox {
    startJob(input: EngineStart): Promise<void>;
    /** Write a file inside the running container. The content travels on the
     *  call's input only: never an argument, an environment value or a log. */
    writeJobFile(name: string, path: string, content: Buffer): Promise<void>;
    jobState(name: string): Promise<JobContainerState>;
    /** Asks the job to cancel, and ends it after `graceSeconds`. */
    stopJob(name: string, graceSeconds: number): Promise<void>;
    /** The end of the container's log, without the engine's own timestamps. */
    jobLog(name: string): Promise<string>;
    removeJob(name: string): Promise<void>;
}

export interface RunnerMachine extends JobBox {
    /** How Polaris drives it, which decides what isolation it can offer. */
    readonly reach: "login" | "engine";
    probe(): Promise<RunnerProbe>;
    /** Put what a job will need in place, before any registration is minted. */
    prepare(release: RunnerRelease, isolation: RunnerIsolation): Promise<void>;
    start(input: RunnerStart): Promise<RunnerHandle>;
    isAlive(runner: RunnerHandle): Promise<boolean>;
    /** What a contained runner has written inside its container, or null when it
     *  cannot be measured. */
    diskBytes(runner: RunnerHandle): Promise<number | null>;
    /** Take a finished runner off the machine and report what it left behind. */
    reap(name: string, runner: RunnerHandle): Promise<RunnerRemains>;
    /** Remove whatever no live runner accounts for. */
    sweep(live: readonly string[]): Promise<void>;
    close(): void;
}

/** Where the guard and its record live inside a job container. The image runs as
 *  the `runner` user out of its home directory, which is the one place a job is
 *  certain to be able to write. */
export const CONTAINER_RUNNER_ROOT = "/home/runner";

/** Open the machine a pool runs on. `serverId` is a Host id, or "local" for the
 *  box Polaris runs on. */
export async function openRunnerMachine(serverId: string, ownerId: string): Promise<RunnerMachine> {
    return serverId === LOCAL_SERVER_ID ? LocalRunnerHost.open() : RunnerHost.open(serverId, ownerId);
}

/** The server a stored pool points at. A null hostId is the local box, the same
 *  way a deploy target of kind "local" carries no host. */
export function poolServerId(hostId: string | null): string {
    return hostId ?? LOCAL_SERVER_ID;
}
