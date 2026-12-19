/**
 * The UniFi controller Polaris runs when the operator has none: started when
 * they add it, taken down when they remove it, nothing running in between.
 *
 * Starting it only asks the host daemon for the containers and returns: the
 * first start downloads the images and the application takes minutes to come
 * up, so the screen reads `controllerView` while it does.
 *
 * The application's first-run setup is finished by Polaris itself, with the
 * calls its own setup page makes (`controller-setup.ts`): it generates the
 * administrator's credentials, keeps them sealed, creates the account, names the
 * controller, sets the time zone and marks the setup done, so the operator never
 * sees the wizard. A step that fails is retried by the next `controllerView`.
 * Only when it genuinely cannot finish does the screen show the credentials
 * beside the steps of the setup page. Once the account signs in, Polaris puts the
 * controller on the equipment list and points the access points' inform address
 * at this machine, which an adopted access point could not otherwise reach.
 *
 * The secrets stay after a removal, with the data volumes, so adding the
 * controller again opens the same database and signs in with no new setup.
 *
 * Server-only.
 */

import { z } from "zod";
import { readFile } from "node:fs/promises";
import { getHostLanIp } from "@/lib/host-address";
import { randomBytes, randomUUID } from "node:crypto";
import { UnifiController, UnifiError } from "./unifi";
import { ensureServiceAdmin } from "./controller-admin";
import { finishSetup, hostTimezone, type SetupFailure, type SetupResult } from "./controller-setup";
import { getCapabilities } from "@polaris/config";
import { getSetting, setSetting } from "@/lib/setting-store";
import { openText, sealText } from "@/lib/tls/managed-certificates";
import { httpTransport, readFingerprint, type Transport } from "./transport";
import {
    EquipmentRefusal,
    type EquipmentRefusalCode,
    keepEquipment,
    removeEquipment,
    storedEquipment
} from "./service";
import { baseUrl, ipVersion, type StoredEquipment } from "./schema";
import {
    CONTROLLER_PORT,
    CONTROLLER_PROJECT,
    controllerSpec,
    controllerUp,
    informHostChanges,
    type ControllerPhase
} from "./controller";

export const CONTROLLER_KEY = "router.unifi-controller";
const SITE = "default";
const ADMIN_USER = "polaris";

/** The host daemon, loaded on use: the router screens that only read the
 *  controller address never pull the deploy runtime in. */
async function hostd() {
    const { HostdPorts } = await import("@/lib/deploy/ports-hostd");
    return new HostdPorts();
}

const stateSchema = z.object({
    active: z.boolean(),
    username: z.string().min(1),
    sealedPassword: z.string(),
    dbUser: z.string().min(1),
    sealedDbPassword: z.string(),
    sealedRootPassword: z.string(),
    equipmentId: z.string().uuid().nullable(),
    startedAt: z.string().nullable(),
    /** Why the last start failed, as a refusal code; null while none did. */
    failure: z.string().nullable().default(null),
    /** False from a first start until the setup calls have all gone through;
     *  absent on a state written before Polaris did the setup, which is finished
     *  only when the stored account cannot sign in. */
    setupFinished: z.boolean().optional()
});
type ControllerState = z.infer<typeof stateSchema>;

async function readState(): Promise<ControllerState | null> {
    const raw = await getSetting(CONTROLLER_KEY);
    if (!raw) return null;
    try {
        const parsed = stateSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

async function writeState(state: ControllerState): Promise<void> {
    await setSetting(CONTROLLER_KEY, JSON.stringify(state));
}

/** Hex only: the application takes the database password inside a URL. */
function secret(bytes = 24): string {
    return randomBytes(bytes).toString("hex");
}

function opened(sealed: string): string {
    const value = openText(sealed);
    if (value === null) throw new EquipmentRefusal("auth");
    return value;
}

/** For the reaper: whether the containers should exist. Null is unread. */
export async function unifiControllerWanted(): Promise<boolean> {
    return (await readState())?.active === true;
}

/**
 * The controller access points are told about in DHCP option 43: this machine
 * while Polaris runs one, else the first controller on the list kept by an IPv4
 * address. Null when there is none.
 */
export async function controllerAddress(): Promise<string | null> {
    if ((await readState())?.active) return getHostLanIp();
    const kept = (await storedEquipment()).find(
        (one) => one.kind === "unifi" && ipVersion(one.host) === 4
    );
    return kept?.host ?? null;
}

/** Whether this processor can run the database: MongoDB 5 and later need AVX on
 *  x86-64. Unknown counts as yes; the start then fails on its own terms. */
async function cpuRunsDatabase(): Promise<boolean> {
    if (process.arch !== "x64") return true;
    const info = await readFile("/proc/cpuinfo", "utf8").catch(() => null);
    const flags = info?.split("\n").find((line) => line.startsWith("flags"));
    return !flags || /\bavx\b/.test(flags);
}

function failureOf(error: unknown): EquipmentRefusal {
    if (error instanceof EquipmentRefusal) return error;
    const text = error instanceof Error ? error.message : String(error);
    if (/\b501\b/.test(text)) return new EquipmentRefusal("noDaemon");
    if (/hostd|ECONNREFUSED|ECONNRESET|ENOENT|EPIPE|socket hang up/i.test(text))
        return new EquipmentRefusal("daemonAway");
    if (/port is already allocated|address already in use/i.test(text))
        return new EquipmentRefusal("portTaken");
    console.error("polaris: the UniFi controller could not be started:", error);
    return new EquipmentRefusal("unexpected");
}

let changing = false;

async function bringUp(state: ControllerState): Promise<void> {
    const ports = await hostd();
    try {
        await ports.composeUp(
            controllerSpec({
                dbUser: state.dbUser,
                dbPassword: opened(state.sealedDbPassword),
                rootPassword: opened(state.sealedRootPassword)
            })
        );
    } catch (error) {
        const latest = await readState();
        // Removed while it was starting: nothing to report.
        if (latest?.active)
            await writeState({ ...latest, active: false, failure: failureOf(error).code });
    } finally {
        await ports.dispose();
    }
}

/** Starts the controller. Returns at once; `controllerView` follows it up. */
export async function startController(): Promise<void> {
    if (changing) throw new EquipmentRefusal("locked");
    changing = true;
    try {
        const kept = await readState();
        if (kept?.active) throw new EquipmentRefusal("controllerRunning");
        if (!getCapabilities().docker) throw new EquipmentRefusal("noDaemon");
        if (!(await cpuRunsDatabase())) throw new EquipmentRefusal("noAvx");
        const state: ControllerState = {
            username: ADMIN_USER,
            sealedPassword: sealText(secret(18)),
            dbUser: "unifi",
            sealedDbPassword: sealText(secret()),
            sealedRootPassword: sealText(secret()),
            ...kept,
            setupFinished: kept ? kept.setupFinished : false,
            active: true,
            equipmentId: null,
            startedAt: new Date().toISOString(),
            failure: null
        };
        await writeState(state);
        void bringUp(state).catch((error: unknown) =>
            console.error("polaris: the UniFi controller could not be started:", error)
        );
    } finally {
        changing = false;
    }
}

/** Takes the containers down and the controller off the list. Data volumes stay. */
export async function stopController(): Promise<void> {
    if (changing) throw new EquipmentRefusal("locked");
    changing = true;
    try {
        const state = await readState();
        const ports = await hostd();
        try {
            await ports.composeDown(CONTROLLER_PROJECT);
        } catch (error) {
            // The reaper takes it down later when the daemon was only away.
            const refusal = failureOf(error);
            if (refusal.code !== "noDaemon" && refusal.code !== "daemonAway") throw refusal;
        } finally {
            await ports.dispose();
        }
        if (state?.equipmentId) await removeEquipment(state.equipmentId).catch(() => undefined);
        for (const one of await storedEquipment())
            if (one.managed) await removeEquipment(one.id).catch(() => undefined);
        if (state)
            await writeState({
                ...state,
                active: false,
                equipmentId: null,
                startedAt: null,
                failure: null
            });
    } finally {
        changing = false;
    }
}

/** Removes a device; the controller Polaris runs is taken down with it. */
export async function removeAnyEquipment(id: string): Promise<void> {
    const found = (await storedEquipment()).find((one) => one.id === id);
    if (!found) throw new EquipmentRefusal("missing");
    if (found.managed) await stopController();
    else await removeEquipment(id);
}

export interface ControllerView {
    readonly phase: ControllerPhase | "failed" | "off";
    /** Why it could not start, for `failed`. */
    readonly failure: EquipmentRefusalCode | null;
    readonly startedAt: string | null;
    /** This machine's LAN address, for the link the operator opens; null when unknown. */
    readonly lanAddress: string | null;
    readonly port: number;
    readonly username: string | null;
    /** Only until setup is done: what the operator types on the setup page. */
    readonly password: string | null;
    readonly equipmentId: string | null;
    /** For `setup`: why Polaris could not finish the setup itself; null while it can. */
    readonly setupFailure: SetupFailure | null;
    /** The address Polaris dials the controller on, for `unreachable`; else null. */
    readonly dialed: string | null;
    /** Whether this edition can start containers at all. */
    readonly canRun: boolean;
}

const OFF: Omit<ControllerView, "lanAddress" | "canRun"> = {
    phase: "off",
    failure: null,
    startedAt: null,
    port: CONTROLLER_PORT,
    username: null,
    password: null,
    equipmentId: null,
    setupFailure: null,
    dialed: null
};

/**
 * What the dashboard dials the controller on: the host's own LAN address first.
 * The public address only works through a port forward and a router that hairpins
 * it, which a new router has neither of - the controller then sat in "starting"
 * forever while it was up. The deploy dial host is the fallback, for an install
 * that sets it on purpose.
 */
async function dialTarget(): Promise<{ scheme: "https"; host: string; port: number }> {
    const configured = (process.env.POLARIS_APP_DIAL_HOST ?? "").trim();
    const { localDialHost } = await import("@/lib/deploy/dial");
    const host = configured || (await getHostLanIp()) || (await localDialHost());
    if (!host) throw new EquipmentRefusal("unreachable");
    return { scheme: "https", host, port: CONTROLLER_PORT };
}

/**
 * Where the controller stands, moving it on when it can: the first sign-in with
 * Polaris's credentials puts it on the list. `transport` is swapped in tests.
 */
export async function controllerView(transport?: Transport): Promise<ControllerView> {
    const [state, lanAddress] = await Promise.all([readState(), getHostLanIp()]);
    const canRun = getCapabilities().docker;
    if (!state) return { ...OFF, lanAddress, canRun };
    if (!state.active)
        return state.failure
            ? {
                  ...OFF,
                  phase: "failed",
                  failure: state.failure as EquipmentRefusalCode,
                  lanAddress,
                  canRun
              }
            : { ...OFF, lanAddress, canRun };
    const base = {
        canRun,
        failure: null,
        setupFailure: null,
        dialed: null,
        startedAt: state.startedAt,
        lanAddress,
        port: CONTROLLER_PORT,
        username: state.username
    };
    if (state.equipmentId)
        return { ...base, phase: "ready", password: null, equipmentId: state.equipmentId };
    const password = opened(state.sealedPassword);
    const { phase, setupFailure } = await reach(state, password, transport);
    if (phase === "ready")
        return {
            ...base,
            phase,
            password: null,
            equipmentId: (await readState())?.equipmentId ?? null
        };
    const dialed =
        setupFailure === "unreachable"
            ? await dialTarget()
                  .then((one) => `${one.host}:${one.port}`)
                  .catch(() => null)
            : null;
    return { ...base, phase, password, equipmentId: null, setupFailure, dialed };
}

interface Reached {
    readonly phase: ControllerPhase;
    readonly setupFailure: SetupFailure | null;
}

const reached = (phase: ControllerPhase, setupFailure: SetupFailure | null = null): Reached => ({
    phase,
    setupFailure
});

let settingUp: Promise<SetupResult> | null = null;

/** How long a setup that could not sign in waits before it is tried again, so a
 *  polling card does not trip the controller's login throttling. */
const SETUP_RETRY_MS = 60_000;

let heldFailure: {
    readonly run: string;
    readonly at: number;
    readonly failure: SetupFailure;
} | null = null;

/** Runs the setup once however many views ask at the same time, and records it done. */
function completeSetup(
    input: Parameters<typeof finishSetup>[0],
    send: Transport,
    adminKnown: boolean
) {
    settingUp ??= finishSetup(input, send, adminKnown)
        .then(async (result) => {
            const latest = await readState();
            if (!result.failure && latest?.active)
                await writeState({ ...latest, setupFinished: true });
            return result;
        })
        .finally(() => {
            settingUp = null;
        });
    return settingUp;
}

/** How long a controller may take to come up before not answering is a fault
 *  worth showing, not a start still going on. */
const STALLED_MS = 10 * 60_000;

let lastAnswered: { readonly run: string | null; readonly at: number } | null = null;

function stalled(state: ControllerState): boolean {
    if (!state.startedAt) return false;
    const answeredAt = lastAnswered?.run === state.startedAt ? lastAnswered.at : 0;
    return Date.now() - Math.max(Date.parse(state.startedAt), answeredAt) > STALLED_MS;
}

async function reach(
    state: ControllerState,
    password: string,
    transport?: Transport
): Promise<Reached> {
    let target: Awaited<ReturnType<typeof dialTarget>>;
    let fingerprint: string;
    try {
        target = await dialTarget();
        fingerprint = transport ? "" : await readFingerprint(target);
    } catch {
        return reached("starting");
    }
    const send = transport ?? httpTransport(fingerprint);
    const status = await send({
        method: "GET",
        url: `${baseUrl(target)}/status`,
        headers: { accept: "application/json" }
    }).catch(() => null);
    if (!status || !controllerUp(status.text))
        return reached("starting", stalled(state) ? "unreachable" : null);
    lastAnswered = { run: state.startedAt, at: Date.now() };
    const controller = new UnifiController(
        { base: baseUrl(target), username: state.username, password, site: SITE, unifiOs: false },
        send
    );
    let signedIn = true;
    try {
        await controller.sites();
    } catch (error) {
        if (!(error instanceof UnifiError && (error.code === "auth" || error.code === "rejected")))
            return reached("starting", stalled(state) ? "unreachable" : null);
        signedIn = false;
    }
    if (!signedIn || state.setupFinished === false) {
        const run = `${state.startedAt}|${state.sealedPassword}`;
        if (heldFailure?.run === run && Date.now() - heldFailure.at < SETUP_RETRY_MS)
            return reached("setup", heldFailure.failure);
        // A finished setup whose account no longer signs in needs no wizard calls,
        // only the account back.
        let { failure, loginRefused } =
            signedIn || state.setupFinished !== true
                ? await completeSetup(
                      {
                          base: baseUrl(target),
                          username: state.username,
                          password,
                          site: SITE,
                          name: "Polaris",
                          email: `${state.username}@localhost`,
                          timezone: hostTimezone()
                      },
                      send,
                      signedIn
                  )
                : { failure: "signIn" as SetupFailure | null, loginRefused: true };
        // Someone else's setup, or the account was removed or changed: Polaris
        // owns the database, so it writes its own account back and signs in.
        if (failure && loginRefused && (await repairedAccount(state, password, controller))) {
            failure = null;
            const latest = await readState();
            if (latest?.active) await writeState({ ...latest, setupFinished: true });
        }
        heldFailure = failure && loginRefused ? { run, at: Date.now(), failure } : null;
        if (failure) return reached("setup", failure);
        try {
            await controller.sites();
        } catch {
            return reached("starting");
        }
    }
    await pointInform(controller);
    const stored: StoredEquipment = {
        id: randomUUID(),
        kind: "unifi",
        name: "UniFi",
        host: target.host,
        port: target.port,
        scheme: "https",
        username: state.username,
        sealedPassword: state.sealedPassword,
        site: SITE,
        fingerprint: fingerprint || null,
        unifiOs: false,
        managed: true,
        addedAt: new Date().toISOString()
    };
    return reached(await handedOver(stored));
}

let repairing: Promise<boolean> | null = null;

/** Writes Polaris's account into the controller's database, then signs in with it;
 *  once however many views ask at the same time. */
function repairedAccount(
    state: ControllerState,
    password: string,
    controller: UnifiController
): Promise<boolean> {
    repairing ??= writeAccount(state, password, controller).finally(() => {
        repairing = null;
    });
    return repairing;
}

async function writeAccount(
    state: ControllerState,
    password: string,
    controller: UnifiController
): Promise<boolean> {
    const ports = await hostd().catch(() => null);
    if (!ports) return false;
    try {
        const written = await ensureServiceAdmin(
            { username: state.username, password, email: `${state.username}@localhost` },
            (container, argv) => ports.runIn(container, argv)
        );
        if (!written) return false;
        await controller.sites();
        return true;
    } catch {
        return false;
    } finally {
        await ports.dispose().catch(() => undefined);
    }
}

let handoff: Promise<unknown> = Promise.resolve();

/** Puts the controller on the list once, however many views reach it at the same time. */
function handedOver(stored: StoredEquipment): Promise<ControllerPhase> {
    const next = handoff.then(async (): Promise<ControllerPhase> => {
        const latest = await readState();
        if (!latest?.active || latest.equipmentId)
            return latest?.equipmentId ? "ready" : "starting";
        await keepEquipment(stored);
        await writeState({ ...latest, equipmentId: stored.id });
        return "ready";
    });
    handoff = next.catch(() => undefined);
    return next;
}

/** Tells adopted access points to inform this machine, not the container. Best
 *  effort: adoption through option 43 works without it until the first provision. */
async function pointInform(controller: UnifiController): Promise<void> {
    const address = await getHostLanIp();
    if (!address) return;
    try {
        for (const change of informHostChanges(await controller.settings(), address))
            await controller.saveSetting(change.key, change.id, change.body);
    } catch (error) {
        console.error("polaris: the UniFi controller's inform host could not be set:", error);
    }
}

/** The administrator's password, for an operator who wants the controller's own
 *  screens after setup. */
export async function controllerPassword(): Promise<{ username: string; password: string } | null> {
    const state = await readState();
    if (!state) return null;
    return { username: state.username, password: opened(state.sealedPassword) };
}
