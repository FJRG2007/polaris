/**
 * The network filter: its settings, turning it on and off, and where it
 * stands.
 *
 * Two installs. The `dns-blocker` app is the screen and holds the settings (as
 * JSON on its own install row, key `dns`), and runs nothing. The engine
 * (`dns-blocker-engine`) is a container on this machine answering port 53, and
 * exists only between somebody pressing Turn on and Turn off - never because of
 * an install, an update or a boot. Its whole configuration is one environment
 * value, rendered from the settings, so applying a change is writing that value
 * and deploying again.
 *
 * Where it stands is asked of port 53 itself rather than read from Polaris's own
 * records, because the question the operator has is whether this machine is
 * answering DNS and blocking, and only the port knows.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { randomUUID } from "node:crypto";
import { isPortTaken } from "@polaris/deploy";
import { ENV_VALUE_MAX } from "@polaris/core";
import { boundAddress, boundSource, dnsPublishSpec, sourcePublishesTls } from "./publish";
import { getHostLanIp, getHostLanIps } from "@/lib/host-address";
import { setEnvVar } from "@/lib/env-var-service";
import { deployApplication } from "@/lib/deploy-service";
import { createVolume } from "@/lib/deploy-volume-service";
import { QUERY_LOG_DIR } from "./query-log";
import { encodeBlockyConfig, ruleFiles, serviceFiles } from "./render";
import { edgeHostnameTaken } from "@/lib/app-edge";
import { wildcardCertificate } from "@/lib/wildcard-cert-service";
import {
    DOT_PORT,
    dotFiles,
    dotHostname,
    engineTlsFor,
    servedTlsFiles,
    type DotCertificate,
    type EngineTls
} from "./dot";
import { forgetEngineFiles, pruneEngineCertificates, writeEngineFiles } from "./engine-files";
import { DNS_CHECK_NAME } from "./settings";
import { certificateRenewalDecision, clockChangeDecision } from "./clock-change";
import {
    fetchRegistry,
    namesFromRegistry,
    resolveServiceNames,
    type ServiceNames
} from "./services-registry";
import { installApp, uninstallApp } from "@/lib/apps/install-service";
import { answerBlocks, probeDns, tcpListening, type DnsProbeAnswer } from "./probe";
import { patchInstallConfig, readInstallConfig } from "@/lib/apps/install-config";
import {
    addsRepeatedDevice,
    DNS_BLOCKER_APP,
    DNS_ENGINE_APP,
    dnsServiceCategoriesInUse,
    dnsSettingsSchema,
    readDnsSettings,
    type DnsSettings
} from "./settings";

/** The environment value the engine's entrypoint writes its configuration from. */
export const DNS_CONFIG_ENV = "BLOCKY_CONFIG_BASE64";
/** The key the settings live under on the app's install row. */
const CONFIG_KEY = "dns";
/** The reputation pass's place in the query log. */
const CURSOR_KEY = "dnsLogCursor";
/** When each router's devices were last sent to the filter. */
const SENDS_KEY = "dnsDeviceSends";

/** Why something the operator asked for was not done, as a key the screen says
 *  in their language (`dnsBlocker` `errors.<code>`). */
export type DnsRefusalCode =
    | "notInstalled"
    | "tooLarge"
    | "noAddress"
    | "portTaken"
    | "portBusy"
    | "notApplied"
    | "notRunning"
    | "notAnswering"
    | "servicesOffline"
    | "servicesMissing"
    | "deviceTaken";

export class DnsBlockerRefusal extends Error {
    constructor(readonly code: DnsRefusalCode) {
        super(code);
        this.name = "DnsBlockerRefusal";
    }
}

/**
 * Where the blocker stands, as the screen explains it.
 *
 * - `off`: no engine, and nothing else answers on port 53.
 * - `portTaken`: no engine, and another DNS server already answers on port 53
 *   of this machine - turning on would fail.
 * - `starting`: the engine exists and is coming up.
 * - `portHeld`: the engine's last deploy failed and nothing answers. Most often
 *   port 53 is held by something that does not answer the network (on Linux,
 *   the machine's own resolver listening for itself), but a failed image pull
 *   reads the same.
 * - `conflict`: the engine exists, and what answers port 53 is not it.
 * - `blocking`: the engine answers, and blocks.
 * - `noAddress`: this machine has no address on the network Polaris knows of.
 */
export type DnsBlockerState =
    "off" | "portTaken" | "starting" | "portHeld" | "conflict" | "blocking" | "noAddress";

export interface DnsBlockerStatus {
    readonly state: DnsBlockerState;
    /** The address devices are told to use as their DNS server. */
    readonly address: string | null;
    readonly settings: DnsSettings;
    /** The DNS server runs another configuration than these settings render to
     *  now: saved while it could not take them, rendered differently by a newer
     *  Polaris, or with schedules a daylight-saving change has since moved. */
    readonly stale: boolean;
    /** Absent from a status a browser kept from before it existed. */
    readonly encryptedDns?: EncryptedDnsStatus;
}

/**
 * Encrypted DNS as the screen and a TV read it.
 * - `hostname`: the name a device sets as its Private DNS, or null when there is
 *   no certificate to serve it with.
 * - `blocker`: why it cannot be switched on here (`noCertificate`: no deploy
 *   domain with a wildcard certificate; `noAddress`: no address on the network;
 *   `nameTaken`: a deployed app or the dashboard already answers for the
 *   hostname; `portTaken`: something other than the filter holds port 853 here).
 * - `listening`: the filter publishes 853, answers on its address now, and was
 *   given the certificate there is now.
 */
export interface EncryptedDnsStatus {
    readonly enabled: boolean;
    readonly hostname: string | null;
    readonly blocker: "noCertificate" | "noAddress" | "nameTaken" | "portTaken" | null;
    readonly listening: boolean;
}

interface EngineRow {
    readonly id: string;
    readonly ownerId: string;
    readonly applicationId: string | null;
    readonly status: string;
}

async function appRow(): Promise<{ id: string; config: string | null } | null> {
    return prisma.installedApp.findFirst({
        where: { catalogId: DNS_BLOCKER_APP, status: { not: "removed" } },
        select: { id: true, config: true },
        orderBy: { createdAt: "asc" }
    });
}

export async function engineRow(): Promise<EngineRow | null> {
    return prisma.installedApp.findFirst({
        where: { catalogId: DNS_ENGINE_APP, status: { not: "removed" } },
        select: { id: true, ownerId: true, applicationId: true, status: true },
        orderBy: { createdAt: "asc" }
    });
}

async function requireApp(): Promise<{ id: string; config: string | null }> {
    const row = await appRow();
    if (!row) throw new DnsBlockerRefusal("notInstalled");
    return row;
}

/** The certificate encrypted DNS is served with, or null when there is none or
 *  its hostname already belongs to a deployed app or the dashboard: the filter
 *  would answer that name with itself for every device on the network. */
async function servableCertificate(): Promise<DotCertificate | null> {
    const certificate = await wildcardCertificate().catch(() => null);
    if (!certificate) return null;
    const taken = await edgeHostnameTaken(dotHostname(certificate.base)).catch(() => true);
    return taken ? null : certificate;
}

/** What the engine serves encrypted DNS with, answering at `address`, or null
 *  when it is off, there is no address, or there is no certificate to serve. */
async function engineTls(settings: DnsSettings, address: string | null): Promise<EngineTls | null> {
    if (!settings.encryptedDns || !address) return null;
    const certificate = await servableCertificate();
    return certificate ? engineTlsFor(certificate, address) : null;
}

/** The configuration the engine was last given, or null. */
async function storedConfig(engine: EngineRow | null): Promise<string | null> {
    if (!engine?.applicationId) return null;
    const stored = await prisma.envVar.findFirst({
        where: { scopeType: "application", scopeId: engine.applicationId, key: DNS_CONFIG_ENV },
        select: { value: true }
    });
    return stored?.value ?? null;
}

/** The engine's configuration, or a refusal when it would not fit the one
 *  environment value it travels in. */
export function encodedConfig(settings: DnsSettings, tls: EngineTls | null = null): string {
    const encoded = encodeBlockyConfig(settings, undefined, tls);
    if (encoded.length > ENV_VALUE_MAX) throw new DnsBlockerRefusal("tooLarge");
    return encoded;
}

/** Whether the engine was last given the configuration the stored settings
 *  render to now. False for an engine deployed before a change to what is
 *  rendered, which keeps running the old one until it is applied again. */
export async function engineConfigCurrent(
    engine: EngineRow,
    known?: DnsSettings
): Promise<boolean> {
    if (!engine.applicationId) return false;
    const [settings, stored] = await Promise.all([
        known ?? readSettings(),
        prisma.envVar.findFirst({
            where: { scopeType: "application", scopeId: engine.applicationId, key: DNS_CONFIG_ENV },
            select: { value: true }
        })
    ]);
    const tls = await engineTls(settings, await getHostLanIp().catch(() => null));
    return stored?.value === encodeBlockyConfig(settings, undefined, tls);
}

/** Where the reputation pass stopped reading the query log, or null. Kept in
 *  the app's own config beside the settings, which nothing on screen edits. */
export async function readLogCursor(): Promise<unknown> {
    const row = await requireApp();
    return readInstallConfig(row.config)[CURSOR_KEY] ?? null;
}

export async function saveLogCursor(cursor: unknown): Promise<void> {
    const row = await requireApp();
    await patchInstallConfig(row.id, { [CURSOR_KEY]: cursor });
}

/** The send records as stored; null when the app is not installed. */
const BYPASS_KEY = "bypass";

/** The stored record of routers bypassing the filter; null without the app. */
export async function readStoredBypass(): Promise<unknown> {
    const row = await appRow();
    return row ? (readInstallConfig(row.config)[BYPASS_KEY] ?? {}) : null;
}

export async function writeStoredBypass(value: unknown): Promise<void> {
    const row = await appRow();
    if (row) await patchInstallConfig(row.id, () => ({ [BYPASS_KEY]: value }));
}

export async function readStoredSends(): Promise<unknown> {
    const row = await appRow();
    return row ? (readInstallConfig(row.config)[SENDS_KEY] ?? {}) : null;
}

export async function updateStoredSends(change: (stored: unknown) => unknown): Promise<void> {
    const row = await appRow();
    if (!row) return;
    await patchInstallConfig(row.id, (config) => ({
        [SENDS_KEY]: change(config[SENDS_KEY] ?? {})
    }));
}

/** The settings as stored, whole whatever was stored. */
export async function readSettings(): Promise<DnsSettings> {
    const row = await requireApp();
    return readDnsSettings(readInstallConfig(row.config)[CONFIG_KEY]);
}

/** Whether the last deploy of the engine failed. */
async function lastDeployFailed(engine: EngineRow): Promise<boolean> {
    if (engine.status === "failed") return true;
    if (!engine.applicationId) return false;
    const last = await prisma.deployment.findFirst({
        where: { deployableType: "application", deployableId: engine.applicationId },
        select: { status: true },
        orderBy: { createdAt: "desc" }
    });
    return last?.status === "failed";
}

/** The state, from what answered port 53. Pure; exported for tests. */
export function stateOf(input: {
    readonly address: string | null;
    readonly engine: boolean;
    readonly deployFailed: boolean;
    readonly answer: DnsProbeAnswer;
}): DnsBlockerState {
    if (!input.address) return "noAddress";
    if (!input.engine) return input.answer.kind === "answered" ? "portTaken" : "off";
    if (answerBlocks(input.answer)) return "blocking";
    if (input.answer.kind === "answered") return "conflict";
    return input.deployFailed ? "portHeld" : "starting";
}

export async function dnsBlockerStatus(): Promise<DnsBlockerStatus> {
    const [settings, engine, address] = await Promise.all([
        readSettings(),
        engineRow(),
        getHostLanIp().catch(() => null)
    ]);
    const [answer, deployFailed, current] = await Promise.all([
        address
            ? probeDns(address, DNS_CHECK_NAME)
            : Promise.resolve<DnsProbeAnswer>({ kind: "silent" }),
        engine ? lastDeployFailed(engine) : Promise.resolve(false),
        engine?.applicationId ? engineConfigCurrent(engine, settings) : Promise.resolve(true)
    ]);
    return {
        state: stateOf({ address, engine: Boolean(engine), deployFailed, answer }),
        address,
        settings,
        stale: !current,
        encryptedDns: await encryptedDnsStatus(settings, address, engine)
    };
}

/** Where encrypted DNS stands, for the screen and for a TV. Port 853 is only
 *  asked while encrypted DNS is on or the engine publishes it. */
export async function encryptedDnsStatus(
    settings: DnsSettings,
    address: string | null,
    engine: EngineRow | null
): Promise<EncryptedDnsStatus> {
    const [certificate, published, stored] = await Promise.all([
        wildcardCertificate().catch(() => null),
        enginePublishesTls(engine),
        storedConfig(engine).catch(() => null)
    ]);
    const hostname = certificate ? dotHostname(certificate.base) : null;
    const taken = hostname ? await edgeHostnameTaken(hostname).catch(() => true) : false;
    const asked = certificate !== null && address !== null && (settings.encryptedDns || published);
    const answers = asked && address ? await tcpListening(address, 1500, DOT_PORT) : false;
    const blocker = !certificate
        ? "noCertificate"
        : !address
          ? "noAddress"
          : taken
            ? "nameTaken"
            : answers && !published
              ? "portTaken"
              : null;
    const current =
        certificate !== null &&
        address !== null &&
        servedTlsFiles(stored)?.certFile === engineTlsFor(certificate, address).certFile;
    const listening = settings.encryptedDns && blocker === null && published && answers && current;
    return { enabled: settings.encryptedDns, hostname, blocker, listening };
}

/** Whether the engine as stored publishes port 853. */
async function enginePublishesTls(engine: EngineRow | null): Promise<boolean> {
    if (!engine?.applicationId) return false;
    const app = await prisma.application.findUnique({
        where: { id: engine.applicationId },
        select: { sourceConfig: true }
    });
    return app ? sourcePublishesTls(app.sourceConfig) : false;
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * The engine's query log on a volume of its own, so the history survives the
 * redeploy every saved setting is. An engine installed before this had none;
 * it gets one the next time it deploys. Idempotent.
 */
async function ensureLogVolume(engine: EngineRow): Promise<void> {
    if (!engine.applicationId) return;
    const held = await prisma.volume.findFirst({
        where: { applicationId: engine.applicationId, mountPath: QUERY_LOG_DIR },
        select: { id: true }
    });
    if (held) return;
    await createVolume(engine.ownerId, {
        applicationId: engine.applicationId,
        name: "query-log",
        mountPath: QUERY_LOG_DIR,
        kind: "volume"
    });
}

/** Put the rules' files in the DNS server, and the encrypted DNS certificate
 *  when it serves it - written again after every deploy and after a restart of
 *  Polaris, so a volume that lost it gets it back. Never the reason a save fails:
 *  the next save or pass writes them again. */
async function syncRules(settings: DnsSettings): Promise<void> {
    const files = new Map([...ruleFiles(settings), ...serviceFiles(settings)]);
    const certificate = settings.encryptedDns ? await servableCertificate() : null;
    const keep = new Set<string>();
    if (certificate)
        for (const [path, text] of dotFiles(certificate)) {
            files.set(path, text);
            keep.add(path);
        }
    await writeEngineFiles(files).catch((error: unknown) =>
        console.error("polaris: the network filter's rules were not written:", error)
    );
    // Never the pair the running configuration still names: a restart reads it.
    const served = servedTlsFiles(await storedConfig(await engineRow()).catch(() => null));
    if (served) for (const path of [served.certFile, served.keyFile]) keep.add(path);
    await pruneEngineCertificates(keep).catch((error: unknown) =>
        console.error("polaris: the network filter's old certificates were not removed:", error)
    );
}

/** Write the configuration onto the engine and deploy it again, its ports bound
 *  to this machine's current address when there is one. A failed deploy is
 *  logged and marked on the engine, where the status reads it as `portHeld`,
 *  and refused so the press that asked for it is not answered with success. */
async function apply(
    engine: EngineRow,
    actorId: string,
    address: string | null,
    settings: DnsSettings
): Promise<void> {
    if (!engine.applicationId) return;
    // Written into the running server first, so a configuration that moves the
    // rules out of itself finds them there the moment it starts: no gap.
    const running = engine.status === "running";
    if (running) await syncRules(settings);
    // Encrypted DNS names its certificate's files, and an engine that cannot
    // read them does not start: so it is served only by an engine that already
    // had them written, and one that had not is deployed once without it first.
    // And never on a port something else already holds: a deploy that cannot
    // bind it would take every device's names down with it.
    const wanted = await engineTls(settings, address);
    const taken =
        wanted !== null &&
        address !== null &&
        !(await enginePublishesTls(engine)) &&
        (await tcpListening(address, 1500, DOT_PORT));
    const tls = taken ? null : wanted;
    const served = running ? tls : null;
    await deploy(engine, actorId, address, settings, served);
    if (tls && !served)
        await deploy({ ...engine, status: "running" }, actorId, address, settings, tls);
}

/** One deploy of the engine with `tls` (or none), its ports to match. */
async function deploy(
    engine: EngineRow,
    actorId: string,
    address: string | null,
    settings: DnsSettings,
    tls: EngineTls | null
): Promise<void> {
    if (!engine.applicationId) return;
    const encoded = encodedConfig(settings, tls);
    if (address) await bindEngineTo(engine, address, tls !== null);
    await ensureLogVolume(engine).catch((error: unknown) =>
        // History is worth keeping, never worth a resolver that does not start.
        console.error("polaris: could not give the network filter's log a volume:", error)
    );
    await setEnvVar("application", engine.applicationId, engine.ownerId, {
        key: DNS_CONFIG_ENV,
        value: encoded,
        isSecret: false
    });
    try {
        await deployApplication(engine.applicationId, engine.ownerId, actorId);
        // The container may be new: every file again, and the lists loaded.
        forgetEngineFiles();
        await syncRules(settings);
        if (engine.status !== "running") {
            await prisma.installedApp.update({
                where: { id: engine.id },
                data: { status: "running" }
            });
        }
    } catch (error) {
        console.error("polaris: the network filter's DNS server did not deploy:", error);
        await prisma.installedApp.update({ where: { id: engine.id }, data: { status: "failed" } });
        throw new DnsBlockerRefusal(isPortTaken(messageOf(error)) ? "portBusy" : "notApplied");
    }
}

/** The services' names for the settings, or the refusal that says why not. */
async function serviceNamesOrRefuse(
    settings: DnsSettings,
    kept: ServiceNames
): Promise<ServiceNames> {
    const resolved = await resolveServiceNames(settings, kept);
    if ("refusal" in resolved) throw new DnsBlockerRefusal(resolved.refusal);
    return resolved;
}

/** The settings' writes, one after another: an edit reads what the previous
 *  one stored rather than what both read before either wrote. */
let settingsQueue: Promise<unknown> = Promise.resolve();

function serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = settingsQueue.then(task, task);
    settingsQueue = run.catch(() => undefined);
    return run;
}

/** Store new settings, and apply them at once when the blocker is on. Refused
 *  with `notApplied` when they were stored but the DNS server did not take them. */
export function saveSettings(input: unknown, actorId: string): Promise<DnsSettings> {
    return serialized(() => storeSettings(input, actorId));
}

/** Change the stored settings from what they are now, saved like
 *  `saveSettings`. A string from `change` is a refusal, returned and nothing
 *  saved. */
export function editSettings<R extends string = never>(
    change: (current: DnsSettings) => DnsSettings | R,
    actorId: string
): Promise<DnsSettings | R> {
    return serialized(async () => {
        const next = change(await readSettings());
        return typeof next === "string" ? next : storeSettings(next, actorId);
    });
}

async function storeSettings(input: unknown, actorId: string): Promise<DnsSettings> {
    const row = await requireApp();
    // The services' names are this path's to write, never the screen's.
    const parsed = readDnsSettings({
        ...dnsSettingsSchema
            .omit({ serviceDomains: true, serviceCategoryDomains: true })
            .parse(input),
        serviceDomains: {},
        serviceCategoryDomains: {}
    });
    const stored = readDnsSettings(readInstallConfig(row.config)[CONFIG_KEY]);
    if (addsRepeatedDevice(parsed.devices, stored.devices))
        throw new DnsBlockerRefusal("deviceTaken");
    const resolved = await serviceNamesOrRefuse(parsed, {
        names: stored.serviceDomains,
        categoryNames: stored.serviceCategoryDomains
    });
    const settings = {
        ...parsed,
        serviceDomains: resolved.names,
        serviceCategoryDomains: resolved.categoryNames
    };
    // Refused before anything is stored when it would not fit its one value.
    encodedConfig(settings);
    await patchInstallConfig(row.id, { [CONFIG_KEY]: settings });
    const engine = await engineRow();
    if (!engine) return settings;
    // A change that leaves the configuration as it is - a rule added or
    // removed - is a file written, never a redeploy, which would leave every
    // device without names while the server comes back.
    if (engine.status === "running" && (await engineConfigCurrent(engine, settings))) {
        await syncRules(settings);
        return settings;
    }
    await apply(engine, actorId, await getHostLanIp().catch(() => null), settings);
    return settings;
}

/**
 * Port 53 at `address`, asked on both transports before a deploy that would bind
 * it: `portTaken` when another DNS server answers there, `portBusy` when
 * something listens on TCP without being one. Nothing is refused when what
 * answers is the blocker itself.
 */
async function checkPort(address: string): Promise<void> {
    const [answer, listening] = await Promise.all([
        probeDns(address, DNS_CHECK_NAME),
        tcpListening(address)
    ]);
    if (answerBlocks(answer)) return;
    if (answer.kind === "answered") throw new DnsBlockerRefusal("portTaken");
    if (listening) throw new DnsBlockerRefusal("portBusy");
}

/** Bind an existing engine's ports to `address` before it deploys again, which is
 *  what lets an engine installed on every interface recover on Retry. */
async function bindEngineTo(engine: EngineRow, address: string, tls: boolean): Promise<void> {
    if (!engine.applicationId) return;
    const app = await prisma.application.findUnique({
        where: { id: engine.applicationId },
        select: { sourceConfig: true }
    });
    const next = app ? boundSource(app.sourceConfig, address, tls) : null;
    if (next === null) return;
    await prisma.application.update({
        where: { id: engine.applicationId },
        data: { sourceConfig: next }
    });
}

/**
 * Start the DNS server on this machine, or deploy it again when it exists - which
 * is also what Retry is. Only ever called from somebody's press.
 *
 * Port 53 is checked first, on both transports, every time the server is not
 * already up: the engine could not bind it, and the operator would be left with
 * a container that fails for a reason it cannot show.
 */
export async function turnOn(actorId: string): Promise<void> {
    const settings = await readSettings();
    const encoded = encodedConfig(settings);
    const address = await getHostLanIp().catch(() => null);
    if (!address) throw new DnsBlockerRefusal("noAddress");
    const engine = await engineRow();
    if (engine) {
        // A running engine holds port 53 itself; only a failed one is checked.
        if (await lastDeployFailed(engine)) await checkPort(address);
        await apply(engine, actorId, address, settings);
        return;
    }
    await checkPort(address);
    try {
        await installApp(
            actorId,
            actorId,
            {
                catalogId: DNS_ENGINE_APP,
                name: "Network filter DNS server", // i18n-ignore
                serverId: "local",
                storage: [],
                env: []
            },
            dnsPublishSpec(address),
            // Seeded rather than passed as a form value: the configuration is
            // longer than any value a form may send.
            {
                installedAppId: randomUUID(),
                env: [{ key: DNS_CONFIG_ENV, value: encoded, isSecret: false }]
            }
        );
    } catch (error) {
        if (isPortTaken(messageOf(error))) throw new DnsBlockerRefusal("portBusy");
        throw error;
    }
    // The rules are files the configuration only names: a new server has none.
    const installed = await engineRow();
    if (installed?.status !== "running") return;
    forgetEngineFiles();
    await syncRules(settings);
    // Installed without encrypted DNS, since its files were not there yet; now
    // they are, so once more with it.
    if (await engineTls(settings, address)) await apply(installed, actorId, address, settings);
}

/**
 * Move the DNS server to this machine's address when the machine has moved.
 *
 * Its port 53 is bound to one address (see `publish.ts`), and a server that comes
 * back on another lease has no such address any more: the container cannot even
 * start, and every device that asks this machine for names gets no answer. So a
 * scheduled pass (`lan-address-follow`) compares the address the engine is bound
 * to with the one the machine holds now, and deploys it again on the new one.
 * Nothing at all when the blocker is off, the machine's address is unknown, or the
 * engine listens on an address the machine still holds - a machine on cable and
 * WiFi whose preferred link changed has not moved - or everywhere, as one from
 * before the binding did. Returns where it moved from, for the notice.
 */
export function followHostAddress(): Promise<{ from: string; to: string } | null> {
    return serialized(async () => {
        const engine = await engineRow();
        if (!engine?.applicationId) return null;
        const held = await getHostLanIps().catch((): string[] => []);
        const address = held[0];
        if (!address) return null;
        const app = await prisma.application.findUnique({
            where: { id: engine.applicationId },
            select: { sourceConfig: true }
        });
        const from = app ? boundAddress(app.sourceConfig) : null;
        if (!from || held.includes(from)) return null;
        const row = await appRow();
        if (!row) return null;
        const settings = readDnsSettings(readInstallConfig(row.config)[CONFIG_KEY]);
        const encoded = encodeBlockyConfig(settings, undefined, await engineTls(settings, address));
        if (encoded.length > ENV_VALUE_MAX) return null;
        console.info(
            `polaris: this machine moved from ${from} to ${address}; moving the network filter's DNS server with it`
        );
        await apply(engine, engine.ownerId, address, settings);
        return { from, to: address };
    });
}

/** Stop and remove the DNS server. The settings stay on the app. */
export async function turnOff(): Promise<void> {
    const engine = await engineRow();
    if (!engine) return;
    await uninstallApp(engine.ownerId, engine.id, { deleteData: true });
}

/**
 * Give the DNS server its configuration again when the only thing that moved is
 * the clock: a daylight-saving change shifts every schedule's UTC hours, and the
 * engine would run an hour off until somebody pressed Apply now. Run on a
 * schedule (`dns-blocker-clock`); nothing at all when the blocker is not
 * installed, is off, is not up, or already runs what the settings render to.
 * Whether to is `clockChangeDecision`'s; every other cause of a stale
 * configuration is left to the screen.
 */
export async function reapplyAfterClockChange(
    now: Date = new Date()
): Promise<{ applied: boolean }> {
    const row = await appRow();
    if (!row) return { applied: false };
    const engine = await engineRow();
    const applicationId = engine?.applicationId;
    if (!engine || !applicationId) return { applied: false };
    const settings = readDnsSettings(readInstallConfig(row.config)[CONFIG_KEY]);
    // The files the configuration names, put back on the first pass after Polaris
    // starts (and never again while they stand): an engine whose volume lost its
    // certificate gets it back before it next restarts.
    if (engine.status === "running" && settings.encryptedDns) await syncRules(settings);
    const storedValue = () =>
        prisma.envVar.findFirst({
            where: { scopeType: "application", scopeId: applicationId, key: DNS_CONFIG_ENV },
            select: { value: true }
        });
    const address = await getHostLanIp().catch(() => null);
    const [stored, deployFailed, tls] = await Promise.all([
        storedValue(),
        lastDeployFailed(engine),
        engineTls(settings, address)
    ]);
    const input = {
        engine: { running: engine.status === "running" && !deployFailed },
        stored: stored?.value ?? null,
        settings,
        now,
        tls
    };
    const clock = clockChangeDecision(input);
    const decision = clock.apply ? clock : certificateRenewalDecision(input);
    if (!decision.apply || decision.encoded.length > ENV_VALUE_MAX) return { applied: false };
    // A save that landed while this was deciding applies itself; this one must
    // not then write the settings it read over the operator's.
    const [again, storedAgain] = await Promise.all([appRow(), storedValue()]);
    if (again?.config !== row.config || storedAgain?.value !== stored?.value)
        return { applied: false };
    console.info(
        clock.apply
            ? `polaris: the network filter's schedules moved with the clock in ${settings.timeZone}; applying them again`
            : "polaris: the network filter's encrypted DNS certificate was renewed; applying it again"
    );
    await apply(engine, engine.ownerId, address, settings);
    return { applied: true };
}

/**
 * Read the registry again for the groups blocked whole, so a service added to
 * one since the last save is blocked too. Only the groups' files are written:
 * nothing is deployed again. Run daily (`dns-blocker-services`); nothing at all
 * when no group is blocked.
 */
export async function refreshServiceCategories(
    fetch: typeof fetchRegistry = fetchRegistry
): Promise<{ updated: boolean }> {
    const row = await appRow();
    if (!row) return { updated: false };
    const before = readDnsSettings(readInstallConfig(row.config)[CONFIG_KEY]);
    if (dnsServiceCategoriesInUse(before).length === 0) return { updated: false };
    const registry = await fetch();
    if (!registry) return { updated: false };
    return serialized(async () => {
        const latest = await appRow();
        if (!latest) return { updated: false };
        const settings = readDnsSettings(readInstallConfig(latest.config)[CONFIG_KEY]);
        const categories = dnsServiceCategoriesInUse(settings);
        const found = namesFromRegistry(registry, [], categories).categories;
        const names = { ...settings.serviceCategoryDomains, ...found };
        const changed =
            JSON.stringify(names) !== JSON.stringify(settings.serviceCategoryDomains);
        const next = { ...settings, serviceCategoryDomains: names };
        if (changed) await patchInstallConfig(latest.id, { [CONFIG_KEY]: next });
        // Written on every pass: a file that did not change is not written again.
        const engine = await engineRow();
        if (engine?.status === "running" && (await engineConfigCurrent(engine, next)))
            await syncRules(next);
        return { updated: changed };
    });
}
