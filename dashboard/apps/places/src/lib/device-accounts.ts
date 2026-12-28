/**
 * The accounts, hubs and boxes a place's devices are reached through.
 *
 * One row is one way in to one make. Which fields it holds is the connection's
 * own business - a token, or an address and a password - and this file never
 * looks inside them: it stores what the registry asked for, hands it to the
 * driver by name, and is the only place that decrypts anything.
 *
 * Everything about the credential is deliberately one-way. It is proved before it
 * is stored, so a token that is refused never becomes the connection. It is
 * encrypted at rest. And there is no screen, action or route anywhere that reads
 * one back: what a connection is pointed at can be shown, what it is opened with
 * cannot.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { forgetDismissals } from "./account-dismissals";
import { HomeError } from "./home-error";
import { ATTENTION_STATUSES, tellConnectionFailed } from "./account-alerts";
import * as registry from "./device-connections";
import * as handover from "./device-handover";
import { accountName } from "./account-names";
import { announceMoves, withAddresses } from "./driver-addresses";
import { batched } from "./drivers/write-batch";
import { legNetworkLookup } from "./integrations/lan-unit";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import { NUKI_WEB, nukiWebDriver } from "./drivers/nuki-web";
import { NUKI_LOCAL, nukiLocalDriver } from "./drivers/nuki-local";
import { TUYA_APP, tuyaAppDriver } from "./drivers/tuya-app";
import { TUYA_CLOUD, tuyaCloudDriver } from "./drivers/tuya-cloud";
import { MQTT_DISCOVERY, mqttDiscoveryDriver } from "./drivers/mqtt-discovery";
import { SWITCHBOT_CLOUD, switchBotCloudDriver } from "./drivers/switchbot-cloud";
import { LG_THINQ, lgThinqDriver } from "./drivers/lg-thinq";
import { LG_SPEAKER, lgSpeakerDriver } from "./drivers/lg-speaker";
import { PETKIT_CLOUD, petkitCloudDriver } from "./drivers/petkit-cloud";
import { HOME_ASSISTANT, homeAssistantDriver } from "./drivers/home-assistant";
import { DIRIGERA_HUB, dirigeraHubDriver } from "./drivers/dirigera-hub";
import { HUE_BRIDGE, hueBridgeDriver } from "./drivers/hue-bridge";
import { MATTER, matterDriver } from "./drivers/matter";
import { PHILIPS_DYNALITE, philipsDynaliteDriver } from "./drivers/philips-dynalite";
import { SHELLY_LOCAL, shellyLocalDriver } from "./drivers/shelly-local";
import { GREE_LOCAL, greeLocalDriver } from "./drivers/gree-local";
import { ANDROID_TV, ROKU_TV, androidTvDriver, rokuDriver } from "./drivers/tv";
import { MIDEA_LAN, mideaLanDriver } from "./drivers/midea-lan";
import { PHILIPS_COAP, philipsCoapDriver } from "./drivers/philips-coap";
import { PHILIPS_CLOUD, philipsCloudDriver } from "./drivers/philips-cloud";
import { KASA_LOCAL, TAPO_LOCAL, kasaLocalDriver, tapoLocalDriver } from "./drivers/tplink-local";
import {
    DriverError,
    type Credentials,
    type DeviceDriver,
    type DevicePairing,
    type DiscoveredUnit,
    type PairingPoll,
    type PairingStart
} from "./drivers/contract";

/**
 * Every driver Polaris has, by the connection it implements.
 *
 * Adding a make is an entry here and an entry in the registry. Nothing else in
 * the app names one, which is the whole point of the shape.
 */
const BUILT: Readonly<Record<string, DeviceDriver>> = {
    [NUKI_WEB]: nukiWebDriver,
    [NUKI_LOCAL]: nukiLocalDriver,
    [TUYA_APP]: tuyaAppDriver,
    [TUYA_CLOUD]: tuyaCloudDriver,
    [MQTT_DISCOVERY]: mqttDiscoveryDriver,
    [TAPO_LOCAL]: tapoLocalDriver,
    [KASA_LOCAL]: kasaLocalDriver,
    [PETKIT_CLOUD]: petkitCloudDriver,
    [SHELLY_LOCAL]: shellyLocalDriver,
    [HUE_BRIDGE]: hueBridgeDriver,
    [MATTER]: matterDriver,
    [DIRIGERA_HUB]: dirigeraHubDriver,
    [HOME_ASSISTANT]: homeAssistantDriver,
    [SWITCHBOT_CLOUD]: switchBotCloudDriver,
    [LG_THINQ]: lgThinqDriver,
    [LG_SPEAKER]: lgSpeakerDriver,
    [GREE_LOCAL]: greeLocalDriver,
    [MIDEA_LAN]: mideaLanDriver,
    [PHILIPS_COAP]: philipsCoapDriver,
    [PHILIPS_CLOUD]: philipsCloudDriver,
    [PHILIPS_DYNALITE]: philipsDynaliteDriver,
    [ANDROID_TV]: androidTvDriver,
    [ROKU_TV]: rokuDriver
};

/** The drivers as everything here uses them: an address field may hold a MAC,
 *  which each call is handed as the IP it answers on now (`driver-addresses.ts`). */
const DRIVERS: Readonly<Record<string, DeviceDriver>> = Object.fromEntries(
    Object.entries(BUILT).map(([connection, driver]) => [
        connection,
        batched(withAddresses(driver))
    ])
);

export function driverFor(connection: string): DeviceDriver {
    const driver = DRIVERS[connection];
    if (!driver) {
        throw new HomeError(
            "That connection was made by a version of Polaris that is no longer here"
        );
    }
    return driver;
}

/** Whether Polaris can actually use a connection. The picker only offers what is
 *  built, and this is that rule where a request arrives rather than a click. */
export function isConnectable(connection: string): boolean {
    return connection in DRIVERS && registry.deviceConnection(connection) !== null;
}

// ---------------------------------------------------------------------------
// What a screen sees
// ---------------------------------------------------------------------------

/** An account as a screen sees it. No credential, and no fragment of one. */
export interface DeviceAccountView {
    readonly id: string;
    readonly brand: string;
    readonly connection: string;
    /** What this way in is called, from the registry - so a screen never has to
     *  turn a stored id into words of its own. */
    readonly connectionLabel: string;
    readonly label: string;
    /** ok | unauthorized | lapsed | unreachable. */
    readonly status: string;
    readonly statusNote: string;
    readonly lastSyncedAt: string | null;
    /** The fields the registry does not mark as secret, as they were set. An
     *  address is not a credential, and "which bridge is this pointed at" has to
     *  be answerable without disconnecting it. */
    readonly settings: Readonly<Record<string, string>>;
    /** Each of the connection's options (`ConnectionOption`), on or off. */
    readonly options: Readonly<Record<string, boolean>>;
    readonly deviceCount: number;
    /** Devices moved onto this connection from another of this house's in the
     *  last two weeks, kept whole (`device-handover`), by where they came from. */
    readonly movedIn?: readonly { readonly from: string; readonly count: number }[];
    /** Set when this connection has nothing left because its devices moved to
     *  another: removing it then takes nothing with it. */
    readonly movedOut?: { readonly to: string; readonly count: number } | null;
    /** Its devices go silent when switched off, so not answering is no fault. */
    readonly quietWhenOff?: boolean;
}

type AccountRow = {
    id: string;
    brand: string;
    connection: string;
    label: string;
    secret: string;
    status: string;
    statusNote: string | null;
    lastSyncedAt: Date | null;
    _count?: { devices: number };
};

function toView(row: AccountRow): DeviceAccountView {
    const connection = registry.deviceConnection(row.connection);
    let settings: Record<string, string> = {};
    const options: Record<string, boolean> = {};
    if (connection) {
        // A credential that cannot be read is not a reason for the row to vanish
        // off the screen: it is exactly the case somebody has to be told about,
        // and the status line is where they are told.
        const fields = readCredentials(row.secret);
        for (const field of registry.shownFields(connection)) {
            const value = fields?.[field.key];
            if (value !== undefined) settings[field.key] = value;
        }
        for (const option of connection.options ?? [])
            options[option.key] = registry.optionOn(option, fields);
    } else {
        settings = {};
    }
    return {
        id: row.id,
        brand: row.brand,
        connection: row.connection,
        connectionLabel: connection?.label ?? row.connection,
        label: row.label,
        status: row.status,
        statusNote: row.statusNote ?? "",
        lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
        settings,
        options,
        deviceCount: row._count?.devices ?? 0,
        ...(silentWhenOff(row.connection) ? { quietWhenOff: true } : {})
    };
}

// ---------------------------------------------------------------------------
// The credential
// ---------------------------------------------------------------------------

function sealCredentials(fields: Readonly<Record<string, string>>): string {
    const blob = encryptSecret(JSON.stringify(fields), loadEnv().POLARIS_MASTER_KEY);
    return JSON.stringify({
        c: blob.ciphertext.toString("base64"),
        n: blob.nonce.toString("base64"),
        k: blob.keyId
    });
}

/** The fields back, or null when the master key has changed under them. Nothing
 *  here can recover that, and a connection that cannot be read is a connection
 *  that has to be made again - which is a sentence for a screen, not a throw from
 *  the middle of a list. */
function readCredentials(sealed: string): Record<string, string> | null {
    try {
        const { c, n, k } = JSON.parse(sealed) as { c: string; n: string; k: string };
        const plain = decryptSecret(
            { ciphertext: Buffer.from(c, "base64"), nonce: Buffer.from(n, "base64"), keyId: k },
            loadEnv().POLARIS_MASTER_KEY
        );
        const parsed = JSON.parse(plain) as unknown;
        if (!parsed || typeof parsed !== "object") return null;
        const fields: Record<string, string> = {};
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (typeof value === "string") fields[key] = value;
        }
        return fields;
    } catch {
        return null;
    }
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const ACCOUNT_FIELDS = {
    id: true,
    brand: true,
    connection: true,
    label: true,
    secret: true,
    status: true,
    statusNote: true,
    lastSyncedAt: true
} as const;

/** The installs that have at least one device account: what the background
 *  reads (`device-watch`) keep fresh. A handful of rows on any instance. */
export async function installsWithAccounts(): Promise<string[]> {
    const rows = await prisma.placeDeviceAccount.findMany({
        distinct: ["installedAppId"],
        select: { installedAppId: true },
        take: 100
    });
    return rows.map((row) => row.installedAppId);
}

export async function listAccounts(installedAppId: string): Promise<DeviceAccountView[]> {
    await adoptLegacyAccount(installedAppId);
    await settleTwins(installedAppId);
    const rows = await prisma.placeDeviceAccount.findMany({
        where: { installedAppId },
        orderBy: [{ createdAt: "asc" }],
        select: { ...ACCOUNT_FIELDS, _count: { select: { devices: true } } }
    });
    const views = rows.map(toView);
    const moves = views.length > 1 ? await handover.recentHandovers(installedAppId) : [];
    if (moves.length === 0) return views;
    const named = new Map(views.map((view) => [view.id, accountName(view, views)]));
    return views.map((view) => {
        const movedIn = moves.flatMap((move) => {
            const from = named.get(move.from);
            return move.to === view.id && from ? [{ from, count: move.count }] : [];
        });
        const out =
            view.deviceCount === 0 ? moves.find((move) => move.from === view.id) : undefined;
        const to = out ? named.get(out.to) : undefined;
        return {
            ...view,
            ...(movedIn.length > 0 ? { movedIn } : {}),
            ...(out && to ? { movedOut: { to, count: out.count } } : {})
        };
    });
}

/** One account with what it is opened with, for the service that is about to use
 *  it. The only function here that returns a credential, and it is never called
 *  by anything a request reaches directly.
 *
 *  A credential that ages (a sign-in whose token lapses) is renewed here, before
 *  it is handed out, and the replacement stored - so every caller gets one that
 *  works and none of them has to know that some connections expire. */
export async function accountWithCredentials(
    installedAppId: string,
    id: string
): Promise<{ view: DeviceAccountView; credentials: Credentials }> {
    const row = await prisma.placeDeviceAccount.findFirst({
        where: { id, installedAppId },
        select: ACCOUNT_FIELDS
    });
    if (!row) throw new HomeError("That connection is not here");
    const credentials = readCredentials(row.secret);
    if (!credentials) throw new HomeError(`${row.label} has to be connected again`);
    return { view: toView(row), credentials: await renewed(row.id, row.connection, credentials) };
}

/**
 * The credentials as they should be used now: the stored ones, or the driver's
 * replacement for them, written back before anything uses it.
 *
 * A renewal that is refused marks the account the way a refused sync would, so
 * the screen offers the one button that fixes it; one that could not get through
 * leaves the old credential stored, since it may still be good for a minute and
 * the next use will try again.
 */
async function renewed(
    id: string,
    connection: string,
    credentials: Credentials
): Promise<Credentials> {
    const driver = DRIVERS[connection];
    if (!driver?.renew) return credentials;
    let next: Credentials | null;
    try {
        next = await driver.renew(credentials);
    } catch (caught) {
        if (caught instanceof DriverError) {
            await accountFailed(id, caught);
            throw new HomeError(caught.message);
        }
        throw caught;
    }
    if (!next) return credentials;
    const renewal = next;
    const written = await rewriteSecret({ id }, (current) => ({
        ...optionsOf(connection, current),
        ...mergeRenewal(credentials, renewal, current)
    }));
    if (written) void announceMoves(id, connection, credentials, written);
    return written ?? { ...optionsOf(connection, credentials), ...renewal };
}

/**
 * A renewal worked out from `read`, laid over what is stored now: a field the
 * renewal changed takes the renewal's value, and a field it left as it was read
 * keeps whatever was written since, so a switch flipped or a link added during
 * the renewal is not put back.
 */
export function mergeRenewal(
    read: Credentials,
    renewal: Credentials,
    current: Credentials
): Record<string, string> {
    const merged: Record<string, string> = {};
    const keys = new Set([...Object.keys(read), ...Object.keys(renewal), ...Object.keys(current)]);
    for (const key of keys) {
        const value = renewal[key] === read[key] ? current[key] : renewal[key];
        if (value !== undefined) merged[key] = value;
    }
    return merged;
}

/** Where each connected account of an install is reached on the network: the value
 *  of each address field, and the hardware address it was learned to answer as.
 *  Given `accountIds`, only those accounts are read and opened. */
export async function listAccountAddresses(
    installedAppId: string,
    accountIds?: readonly string[]
): Promise<{ id: string; label: string; addresses: { value: string; mac: string | null }[] }[]> {
    const rows = await prisma.placeDeviceAccount.findMany({
        where: { installedAppId, ...(accountIds ? { id: { in: [...accountIds] } } : {}) },
        select: { id: true, label: true, connection: true, secret: true }
    });
    return rows.flatMap((row) => {
        const fields = registry.deviceConnection(row.connection)?.fields ?? [];
        const addressed = fields.filter((field) => field.address === true);
        if (addressed.length === 0) return [];
        const stored = readCredentials(row.secret);
        const addresses = addressed.flatMap((field) => {
            const value = stored?.[field.key]?.trim();
            return value ? [{ value, mac: stored?.[`${field.key}@mac`] ?? null }] : [];
        });
        return addresses.length ? [{ id: row.id, label: row.label, addresses }] : [];
    });
}

/**
 * Change an account's sealed fields from what is stored at the moment of the
 * write, not from a copy read earlier: a renewal and a switch flipped during
 * it would otherwise each put back what the other wrote.
 *
 * The write only lands on the secret it was worked out from, and is worked
 * out again when something else wrote first. Null when the account is gone
 * or its fields cannot be read.
 */
async function rewriteSecret(
    where: { id: string; installedAppId?: string },
    change: (fields: Record<string, string>) => Record<string, string>,
    data: { status?: string; statusNote?: string | null } = {}
): Promise<Record<string, string> | null> {
    for (let attempt = 0; attempt < 5; attempt++) {
        const row = await prisma.placeDeviceAccount.findFirst({
            where,
            select: { secret: true }
        });
        const fields = row ? readCredentials(row.secret) : null;
        if (!row || !fields) return null;
        const next = change(fields);
        const { count } = await prisma.placeDeviceAccount.updateMany({
            where: { ...where, secret: row.secret },
            data: { ...data, secret: sealCredentials(next) }
        });
        if (count === 1) return next;
    }
    throw new Error("places: an account kept changing while its fields were written");
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export interface ConnectInput {
    readonly connection: string;
    readonly label: string;
    readonly fields: Readonly<Record<string, string>>;
}

/**
 * Connect an account, having proved the credentials work first.
 *
 * Verified before it is stored rather than after: a token that is refused must
 * never become the connection, or the next screen shows a house with no doors and
 * no reason given.
 */
export async function connectAccount(
    installedAppId: string,
    input: ConnectInput
): Promise<DeviceAccountView> {
    const connection = registry.deviceConnection(input.connection);
    if (!connection || !isConnectable(input.connection)) {
        throw new HomeError("Polaris cannot connect that yet");
    }
    const paired = await speaking(() => driverFor(connection.id).verify(input.fields));
    const fields = paired ?? input.fields;
    const identityKey = identityOf(connection.id, fields);
    if (identityKey) {
        // The same account at the maker is the connection already here: a code
        // scanned twice, or a poll asked again while the first answer was being
        // written, gives it the new sign-in instead of adding a second.
        await settleTwins(installedAppId, true);
        const same = await joinSameAccount(installedAppId, connection.id, identityKey, fields);
        if (same) return same;
    }
    try {
        const row = await prisma.placeDeviceAccount.create({
            data: {
                installedAppId,
                brand: connection.brand,
                connection: connection.id,
                label: input.label.trim() || connection.brand,
                secret: sealCredentials(fields),
                status: "ok",
                identityKey
            },
            select: ACCOUNT_FIELDS
        });
        return toView(row);
    } catch (caught) {
        // Two answers for the same sign-in raced here: the other one is the row.
        if (identityKey && isUniqueViolation(caught)) {
            const same = await joinSameAccount(installedAppId, connection.id, identityKey, fields);
            if (same) return same;
        }
        throw caught;
    }
}

function isUniqueViolation(caught: unknown): boolean {
    return (caught as { code?: string } | null)?.code === "P2002";
}

/**
 * Put a fresh sign-in on the connection that already is this account at the
 * maker, keeping its name, options and local link, and clearing any refusal it
 * was showing - the sign-in that just worked is the answer to it. Null when
 * there is no such connection.
 */
async function joinSameAccount(
    installedAppId: string,
    connection: string,
    identityKey: string,
    fields: Readonly<Record<string, string>>
): Promise<DeviceAccountView | null> {
    const existing = await prisma.placeDeviceAccount.findFirst({
        where: { installedAppId, connection, identityKey },
        select: { id: true, secret: true }
    });
    if (!existing) return null;
    const previous = readCredentials(existing.secret);
    const row = await prisma.placeDeviceAccount.update({
        where: { id: existing.id },
        data: {
            secret: sealCredentials({
                ...localLinkOf(previous),
                ...speakerMemoryOf(previous),
                ...optionsOf(connection, previous),
                ...fields
            }),
            status: "ok",
            statusNote: null
        },
        select: { ...ACCOUNT_FIELDS, _count: { select: { devices: true } } }
    });
    await forgetDismissals(existing.id);
    if (previous && !(previous.terminalId && previous.terminalId === fields.terminalId)) {
        await signOut(connection, existing.secret);
    }
    return toView(row);
}

/**
 * Put a new credential on an account that already exists.
 *
 * A replacement rather than an addition: a token that was revoked is a token
 * nothing should still be trying. The devices stay where they are, with their
 * names, their places and their history, because it is the same house.
 */
export async function reconnectAccount(
    installedAppId: string,
    id: string,
    input: {
        readonly connection: string;
        readonly label: string;
        readonly fields: Readonly<Record<string, string>>;
    }
): Promise<DeviceAccountView> {
    const existing = await prisma.placeDeviceAccount.findFirst({
        where: { id, installedAppId },
        select: { id: true, connection: true, label: true, secret: true }
    });
    if (!existing || existing.connection !== input.connection)
        throw new HomeError("That connection is not here");
    const connection = registry.deviceConnection(existing.connection);
    if (!connection) throw new HomeError("Polaris cannot connect that yet");
    const paired = await speaking(() => driverFor(connection.id).verify(input.fields));
    const identityKey = identityOf(connection.id, paired ?? input.fields);
    if (identityKey) {
        const other = await prisma.placeDeviceAccount.findFirst({
            where: { installedAppId, connection: connection.id, identityKey, id: { not: id } },
            select: { id: true, label: true }
        });
        if (other) {
            // A connection holding nothing is only the duplicate of the other:
            // the sign-in goes to that one and this row goes away.
            const holds = await prisma.placeDevice.count({ where: { accountId: id } });
            const kept =
                holds === 0
                    ? await joinSameAccount(
                          installedAppId,
                          connection.id,
                          identityKey,
                          paired ?? input.fields
                      )
                    : null;
            if (!kept) {
                throw new HomeError(
                    `That sign-in is already connected here as ${other.label}. Remove one of the two first.`
                );
            }
            await repointMoves(installedAppId, id, other.id);
            await prisma.placeDeviceAccount.deleteMany({ where: { id, installedAppId } });
            await forgetDismissals(id);
            return kept;
        }
    }
    const previous = readCredentials(existing.secret);
    const next = paired ?? input.fields;
    const carried = await carriedDevices(existing.id, connection.id, previous, next);
    const [row] = await prisma.$transaction([
        prisma.placeDeviceAccount.update({
            where: { id: existing.id },
            data: {
                ...(identityKey ? { identityKey } : {}),
                label: input.label.trim() || existing.label,
                secret: sealCredentials({
                    ...localLinkOf(previous),
                    ...speakerMemoryOf(previous),
                    ...optionsOf(existing.connection, previous),
                    ...next
                }),
                status: "ok",
                statusNote: null
            },
            select: ACCOUNT_FIELDS
        }),
        ...carried.map((move) =>
            prisma.placeDevice.update({
                where: { id: move.id },
                data: { externalId: move.externalId }
            })
        )
    ]);
    await forgetDismissals(existing.id);
    if (previous && !(previous.terminalId && previous.terminalId === next.terminalId)) {
        await signOut(existing.connection, existing.secret);
    }
    return toView(row);
}

/**
 * The account's devices under the ids a reconnect moves them to, for a driver
 * whose devices change id when they are paired again. A device whose new id is
 * already taken on the account stays as it is.
 */
async function carriedDevices(
    accountId: string,
    connection: string,
    previous: Credentials | null,
    next: Credentials
): Promise<{ id: string; externalId: string }[]> {
    const carry = previous ? driverFor(connection).carryIds?.(previous, next) : null;
    if (!carry) return [];
    const rows = await prisma.placeDevice.findMany({
        where: { accountId },
        select: { id: true, externalId: true }
    });
    const taken = new Set(rows.map((row) => row.externalId));
    return rows.flatMap((row) => {
        const externalId = carry(row.externalId);
        if (!externalId || externalId === row.externalId || taken.has(externalId)) return [];
        taken.add(externalId);
        return [{ id: row.id, externalId }];
    });
}

/** The connection's options as they are set on these fields, which a
 *  renewal or a sign-in typed again must not put back to their defaults. */
function optionsOf(
    connection: string,
    fields: Readonly<Record<string, string>> | null
): Record<string, string> {
    const kept: Record<string, string> = {};
    for (const option of registry.deviceConnection(connection)?.options ?? []) {
        const value = fields?.[option.key];
        if (value === "1" || value === "0") kept[option.key] = value;
    }
    return kept;
}

/**
 * Turn one of an account's options on or off.
 *
 * Only the option is changed: the credential stays as it is, so nothing signs
 * in for it. A key the connection does not declare is refused rather than
 * stored, since the driver would never read it.
 */
export async function setAccountOption(
    installedAppId: string,
    id: string,
    key: string,
    on: boolean
): Promise<DeviceAccountView> {
    const row = await prisma.placeDeviceAccount.findFirst({
        where: { id, installedAppId },
        select: ACCOUNT_FIELDS
    });
    if (!row) throw new HomeError("That connection is not here");
    const connection = registry.deviceConnection(row.connection);
    if (!connection?.options?.some((option) => option.key === key))
        throw new HomeError("That connection has no such setting");
    // Turning a switch on is what an account refused for having it off was
    // asked to do; the next use says whether anything else is still wrong.
    const cleared = on && row.status === "unauthorized" ? { status: "ok", statusNote: null } : {};
    const written = await rewriteSecret(
        { id: row.id, installedAppId },
        (fields) => ({ ...fields, [key]: on ? "1" : "0" }),
        cleared
    );
    if (!written) throw new HomeError(`${row.label} has to be connected again`);
    if ("status" in cleared) await forgetDismissals(row.id);
    const updated = await prisma.placeDeviceAccount.findFirst({
        where: { id: row.id, installedAppId },
        select: { ...ACCOUNT_FIELDS, _count: { select: { devices: true } } }
    });
    if (!updated) throw new HomeError("That connection is not here");
    return toView(updated);
}

/** The fields Polaris writes itself for a local link (`local*`), which a
 *  new token typed over the account must not take away. */
function localLinkOf(fields: Readonly<Record<string, string>> | null): Record<string, string> {
    const link: Record<string, string> = {};
    for (const [key, value] of Object.entries(fields ?? {}))
        if (key.startsWith("local")) link[key] = value;
    return link;
}

/**
 * Link an account to a broker on this network, or unlink it with null. Only
 * Polaris calls this, with the broker it runs: nothing here is typed.
 */
export async function linkLocal(
    installedAppId: string,
    id: string,
    broker: Readonly<Record<string, string>> | null
): Promise<void> {
    const row = await prisma.placeDeviceAccount.findFirst({
        where: { id, installedAppId },
        select: { id: true }
    });
    if (!row) throw new HomeError("That connection is not here");
    const written = await rewriteSecret({ id, installedAppId }, (fields) => ({
        ...Object.fromEntries(Object.entries(fields).filter(([key]) => !key.startsWith("local"))),
        ...(broker ?? {})
    }));
    if (!written) throw new HomeError("That connection has to be connected again");
}

/**
 * Take an account away.
 *
 * Its devices go with it, and their history with them - the ones it still holds:
 * a device moved to another connection (`device-handover`) is that one's row now
 * and stays. That is the honest
 * behavior rather than the convenient one: a row nothing can reach is a lock
 * somebody would still press, and keeping months of who-opened-what for an
 * account that has been disconnected is keeping a record of a building Polaris
 * has just been told it has no business with.
 */
export async function disconnectAccount(installedAppId: string, id: string): Promise<void> {
    const row = await prisma.placeDeviceAccount.findFirst({
        where: { id, installedAppId },
        select: { connection: true, secret: true }
    });
    const { count } = await prisma.placeDeviceAccount.deleteMany({ where: { id, installedAppId } });
    if (count === 0 || !row) throw new HomeError("That connection is not here");
    await signOut(row.connection, row.secret);
}

/**
 * Tell the other side, where it keeps a sign-in of its own, that this one is
 * over - so the tokens stop working there rather than only being forgotten here.
 *
 * After the row is gone and never in its way: an account somebody asked to
 * remove is removed whether or not a server elsewhere answers, and what went
 * wrong is for the log.
 */
async function signOut(connection: string, sealed: string): Promise<void> {
    const driver = DRIVERS[connection];
    const credentials = driver?.forget ? readCredentials(sealed) : null;
    if (!driver?.forget || !credentials) return;
    try {
        await driver.forget((await driver.renew?.(credentials)) ?? credentials);
    } catch (caught) {
        console.warn("places: a connection could not be signed out at its end", caught);
    }
}

/** How the last call went, remembered rather than acted on. A refused credential
 *  stays stored so the screen can say so and offer the one button that fixes it,
 *  instead of a house quietly losing its doors to one bad answer. Never touches
 *  a row already `replaced` - its devices moved on, so a sync against its old
 *  credentials must not undo the retirement. */
export async function markAccount(
    id: string,
    status: string,
    note: string | null = null
): Promise<boolean> {
    // The status only where it is new, so the answer says whether this call is
    // the one that changed it - which is what rings the bell once rather than on
    // every failed press. Two racing callers cannot both see a change.
    const changed = await prisma.placeDeviceAccount.updateMany({
        where: { id, status: { notIn: [status, handover.REPLACED] } },
        data: { status, statusNote: note }
    });
    if (changed.count > 0) return true;
    await prisma.placeDeviceAccount.updateMany({
        where: { id, status: { not: handover.REPLACED } },
        data: { statusNote: note }
    });
    return false;
}

/** The speakers already added for an account, by MAC or address. Kept with the
 *  credentials so one that was removed is not added again. */
const SPEAKERS_ADDED = "speakersAdded";

function speakerMemoryOf(credentials: Credentials | null): Record<string, string> {
    const held = credentials?.[SPEAKERS_ADDED];
    return held ? { [SPEAKERS_ADDED]: held } : {};
}

export function speakersAddedOf(credentials: Credentials): string[] {
    return (credentials[SPEAKERS_ADDED] ?? "").split(",").filter(Boolean);
}

export async function rememberSpeakers(
    installedAppId: string,
    id: string,
    keys: readonly string[]
): Promise<void> {
    const row = await prisma.placeDeviceAccount.findFirst({
        where: { id, installedAppId },
        select: { secret: true }
    });
    const held = row ? readCredentials(row.secret) : null;
    if (!held) return;
    const all = [...new Set([...speakersAddedOf(held), ...keys])];
    await prisma.placeDeviceAccount.update({
        where: { id },
        data: { secret: sealCredentials({ ...held, [SPEAKERS_ADDED]: all.join(",") }) }
    });
}

/** The status a driver's failure leaves its account in. */
export function statusForFailure(kind: DriverError["kind"]): string {
    return kind === "unauthorized" || kind === "lapsed" ? kind : "unreachable";
}

/**
 * A driver failure, written on its account - and, where it is the account's to
 * fix and this is the moment it started, said to the house's owner once.
 *
 * `onlyAccountLevel` is for a command: a plug that did not answer one press says
 * nothing about the account, but a revoked key or a lapsed plan does.
 */
export async function accountFailed(
    id: string,
    caught: DriverError,
    onlyAccountLevel = false
): Promise<void> {
    const status = statusForFailure(caught.kind);
    if (onlyAccountLevel && !ATTENTION_STATUSES.has(status)) return;
    if (await markAccount(id, status, caught.message)) await tellConnectionFailed(id, status);
}

export async function markSynced(id: string): Promise<void> {
    const recovered = await prisma.placeDeviceAccount.updateMany({
        where: { id, status: { notIn: ["ok", handover.REPLACED] } },
        data: { status: "ok", statusNote: null }
    });
    if (recovered.count > 0) await forgetDismissals(id);
    await prisma.placeDeviceAccount.updateMany({
        where: { id },
        data: { status: "ok", statusNote: null, lastSyncedAt: new Date() }
    });
}

// ---------------------------------------------------------------------------
// One account at the maker, one connection
// ---------------------------------------------------------------------------

/** Which account at the maker these fields sign in to, per the driver. */
function identityOf(
    connection: string,
    fields: Readonly<Record<string, string>> | null
): string | null {
    const identity = fields ? DRIVERS[connection]?.identity?.(fields) : null;
    return identity ? identity.slice(0, 300) : null;
}

/** The connections whose driver can say which account it signed in to. */
const IDENTIFIED: readonly string[] = Object.entries(DRIVERS)
    .filter(([, driver]) => driver.identity)
    .map(([connection]) => connection);

/** Per install: the pass in flight, and whether one finished in this process. */
const twinPasses = new Map<string, Promise<void>>();
const twinsSettled = new Set<string>();

/**
 * Fold connections that are the same account at the maker into one.
 *
 * Before `identityKey` existed every sign-in was a new row, so a QR code
 * answered while the previous answer was still being written left two or three
 * Smart Life connections for one app account, the devices passed from one to
 * the next. Each such group becomes the one holding devices: the others'
 * devices are moved onto it, ids kept, so names, rooms, automations and history
 * stay with them, their move notes are re-pointed, and the emptied rows are
 * removed. The freshest working sign-in among them is the one kept.
 *
 * Runs once per install per process from `listAccounts` - which the background
 * reads call from boot - and again whenever an account is connected. Idempotent:
 * a row is keyed once it is looked at, and keyed rows cannot repeat.
 */
export function settleTwins(installedAppId: string, again = false): Promise<void> {
    if (IDENTIFIED.length === 0 || (!again && twinsSettled.has(installedAppId))) {
        return Promise.resolve();
    }
    const running = twinPasses.get(installedAppId);
    if (running) return running;
    const pass = foldTwins(installedAppId)
        .then(() => {
            twinsSettled.add(installedAppId);
        })
        .catch((caught: unknown) => {
            // Never in the way of the list it runs before: the next pass tries again.
            console.error("places: duplicate connections could not be merged", caught);
        })
        .finally(() => twinPasses.delete(installedAppId));
    twinPasses.set(installedAppId, pass);
    return pass;
}

type TwinRow = {
    id: string;
    connection: string;
    secret: string;
    status: string;
    identityKey: string | null;
    createdAt: Date;
    updatedAt: Date;
    _count: { devices: number };
};

async function foldTwins(installedAppId: string): Promise<void> {
    const unkeyed = await prisma.placeDeviceAccount.count({
        where: { installedAppId, connection: { in: [...IDENTIFIED] }, identityKey: null }
    });
    if (unkeyed === 0) return;
    const rows: TwinRow[] = await prisma.placeDeviceAccount.findMany({
        where: { installedAppId, connection: { in: [...IDENTIFIED] } },
        orderBy: { createdAt: "asc" },
        take: 200,
        select: {
            id: true,
            connection: true,
            secret: true,
            status: true,
            identityKey: true,
            createdAt: true,
            updatedAt: true,
            _count: { select: { devices: { where: { goneAt: null } } } }
        }
    });
    const groups = new Map<string, { identityKey: string; members: TwinRow[] }>();
    for (const row of rows) {
        const identityKey =
            row.identityKey ?? identityOf(row.connection, readCredentials(row.secret));
        if (!identityKey) continue;
        const key = `${row.connection}\n${identityKey}`;
        const group = groups.get(key) ?? { identityKey, members: [] };
        group.members.push(row);
        groups.set(key, group);
    }
    for (const { identityKey, members } of groups.values()) {
        if (members.length === 1 && members[0]!.identityKey === identityKey) continue;
        await foldGroup(installedAppId, members, identityKey);
    }
}

/** The row a group of twins becomes: the one holding devices, then one that
 *  works, then the newest. */
export function keeperOf<T extends Pick<TwinRow, "status" | "createdAt" | "_count">>(
    members: readonly T[]
): T {
    return [...members].sort(
        (a, b) =>
            b._count.devices - a._count.devices ||
            Number(b.status === "ok") - Number(a.status === "ok") ||
            b.createdAt.getTime() - a.createdAt.getTime()
    )[0]!;
}

async function foldGroup(
    installedAppId: string,
    members: readonly TwinRow[],
    identityKey: string
): Promise<void> {
    const keeper = keeperOf(members);
    for (const other of members) {
        if (other.id === keeper.id) continue;
        const devices = await prisma.placeDevice.findMany({
            where: { accountId: other.id },
            select: { id: true }
        });
        for (const device of devices) {
            // Conditional on where it still is; the keeper already holding a row
            // of the same id makes the unique key refuse it, and then this twin
            // is kept with that device rather than anything being lost.
            await prisma.placeDevice
                .updateMany({
                    where: { id: device.id, accountId: other.id },
                    data: { accountId: keeper.id }
                })
                .catch(() => ({ count: 0 }));
        }
        await repointMoves(installedAppId, other.id, keeper.id);
        const left = await prisma.placeDevice.count({ where: { accountId: other.id } });
        if (left > 0) {
            console.warn("places: a duplicate connection still holds devices and was kept");
            continue;
        }
        await prisma.placeDeviceAccount.deleteMany({ where: { id: other.id } });
    }
    // The freshest working sign-in of the group: twins made from one answer
    // share a refresh token, and whichever renewed last holds the live one.
    const donor = members
        .filter((member) => member.status === "ok")
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
    const fresh = donor && donor.id !== keeper.id ? readCredentials(donor.secret) : null;
    const kept = readCredentials(keeper.secret);
    await prisma.placeDeviceAccount
        .updateMany({
            where: { id: keeper.id },
            data: {
                identityKey,
                ...(fresh
                    ? {
                          secret: sealCredentials({
                              ...localLinkOf(kept),
                              ...optionsOf(keeper.connection, kept),
                              ...fresh
                          }),
                          status: "ok",
                          statusNote: null
                      }
                    : {})
            }
        })
        // Another process keyed the same account first: its pass wins, and the
        // next pass here finds the rest.
        .catch((caught: unknown) => {
            if (!isUniqueViolation(caught)) throw caught;
        });
}

/** Move notes that name a folded twin name the row it was folded into, so the
 *  note above the list still says where the devices came from. */
async function repointMoves(installedAppId: string, from: string, to: string): Promise<void> {
    let cursor: string | undefined;
    for (;;) {
        const entries = await prisma.placeDeviceEvent.findMany({
            where: {
                action: handover.MOVED_ACTION,
                externalId: { startsWith: handover.MOVED_PREFIX, contains: from },
                device: { installedAppId }
            },
            orderBy: { id: "asc" },
            take: REPOINT_PAGE,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
            select: { id: true, externalId: true }
        });
        for (const entry of entries) {
            const next = entry.externalId?.split(from).join(to);
            if (!next || next === entry.externalId) continue;
            await prisma.placeDeviceEvent
                .updateMany({ where: { id: entry.id }, data: { externalId: next } })
                .catch(() => undefined);
        }
        if (entries.length < REPOINT_PAGE) return;
        cursor = entries[entries.length - 1]!.id;
    }
}

const REPOINT_PAGE = 500;

// ---------------------------------------------------------------------------
// Finding units
// ---------------------------------------------------------------------------

/** Scans in flight and what the last one found, per connection: a dialog opened
 *  twice, or by two people, asks the network once. */
const scans = new Map<string, { at: number; running: boolean; value: Promise<DiscoveredUnit[]> }>();
/** A scan answers for this long before the network is asked again. */
const SCAN_TTL_MS = 15_000;

/** Each unit tagged with the leg network it is on, where it is not on Polaris's own. */
async function withNetworks(units: DiscoveredUnit[]): Promise<DiscoveredUnit[]> {
    if (units.length === 0) return units;
    const networkOf = await legNetworkLookup();
    return units.map((unit) => {
        const network = networkOf(unit.address);
        return network ? { ...unit, network } : unit;
    });
}

/** The units a connection finds on the network by itself, for the connect
 *  dialog to offer. `fresh` is somebody pressing "look again"; a scan that is
 *  still running is joined either way. */
export async function discoverUnits(connection: string, fresh = false): Promise<DiscoveredUnit[]> {
    const driver = isConnectable(connection) ? DRIVERS[connection] : undefined;
    if (!driver?.discover || registry.deviceConnection(connection)?.discovery !== true) {
        throw new HomeError("Polaris cannot connect that yet");
    }
    const held = scans.get(connection);
    if (held && (held.running || (!fresh && Date.now() - held.at < SCAN_TTL_MS))) {
        return held.value;
    }
    const entry = {
        at: Date.now(),
        running: true,
        value: speaking(async () => withNetworks(await driver.discover!()))
    };
    scans.set(connection, entry);
    entry.value.then(
        () => {
            entry.running = false;
        },
        () => {
            if (scans.get(connection) === entry) scans.delete(connection);
        }
    );
    return entry.value;
}

// ---------------------------------------------------------------------------
// Pairing
// ---------------------------------------------------------------------------

/** The pairing of a connection that is made by one, or a refusal: a request for
 *  a connection that is typed, or one this build does not have, is not one to
 *  start anything for. */
function pairingOf(connection: string): DevicePairing {
    const pairing = isConnectable(connection) ? DRIVERS[connection]?.pair : undefined;
    if (!pairing || !registry.deviceConnection(connection)?.pairing) {
        throw new HomeError("Polaris cannot connect that yet");
    }
    return pairing;
}

/** Begin one attempt at pairing: what to show, and what to hand back to `poll`. */
export async function startPairing(connection: string, fields: Credentials): Promise<PairingStart> {
    const pairing = pairingOf(connection);
    return speaking(() => pairing.start(fields));
}

/** Whether the other side has agreed yet, and the credentials once it has. They
 *  are not stored here: `connectAccount` proves them first, as it does a typed
 *  credential. */
export async function pollPairing(
    connection: string,
    fields: Credentials,
    state: Readonly<Record<string, string>>
): Promise<PairingPoll> {
    const pairing = pairingOf(connection);
    return speaking(() => pairing.poll(fields, state));
}

/** Read a file uploaded at a pairing's file step: what to add to its state. The
 *  file is the caller's to delete. */
export async function readPairingFile(
    connection: string,
    path: string
): Promise<Readonly<Record<string, string>>> {
    const pairing = pairingOf(connection);
    if (!pairing.file) throw new HomeError("Polaris cannot connect that yet");
    const read = pairing.file.bind(pairing);
    return speaking(() => read(path));
}

/** A driver's refusal, as one this app is willing to show. `DriverError` is
 *  already written for a person and names no host, path or credential, so the
 *  sentence passes through; anything else is a fault and is left alone to be
 *  logged as one. */
async function speaking<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (caught) {
        if (caught instanceof DriverError) throw new HomeError(caught.message);
        throw caught;
    }
}

// ---------------------------------------------------------------------------
// The one that was here before
// ---------------------------------------------------------------------------

/** Where the single Nuki connection used to live. */
const LEGACY_KEYS = {
    token: "places.nuki.token",
    label: "places.nuki.label",
    syncedAt: "places.nuki.syncedAt",
    status: "places.nuki.status"
} as const;

/**
 * Move the connection that predates this table into it.
 *
 * An installed Polaris is updated from a button, not from a terminal, so nothing
 * can be asked of whoever runs it - and a house that had its locks working before
 * the update has to have them working after it, with the same token, the same
 * names and the same history. So the first read adopts what is there: the
 * credential is re-sealed in the new shape, the devices are pointed at the new
 * row, and the old settings are cleared so this never runs twice.
 *
 * Idempotent and silent. A deployment that never connected anything has nothing
 * to adopt and pays one indexed lookup for the privilege.
 */
async function adoptLegacyAccount(installedAppId: string): Promise<void> {
    const legacy = await prisma.setting.findUnique({
        where: { key: LEGACY_KEYS.token },
        select: { value: true }
    });
    if (!legacy?.value) return;

    const token = readLegacyToken(legacy.value);
    const [label, status] = await Promise.all([
        prisma.setting.findUnique({ where: { key: LEGACY_KEYS.label }, select: { value: true } }),
        prisma.setting.findUnique({ where: { key: LEGACY_KEYS.status }, select: { value: true } })
    ]);

    if (token) {
        const account = await prisma.placeDeviceAccount.create({
            data: {
                installedAppId,
                brand: "Nuki",
                connection: NUKI_WEB,
                // i18n-ignore: the maker's own name
                label: label?.value?.trim() || "Nuki",
                secret: sealCredentials({ token }),
                status: status?.value === "unauthorized" ? "unauthorized" : "ok"
            },
            select: { id: true }
        });
        await prisma.placeDevice.updateMany({
            where: { installedAppId, accountId: null, vendor: "nuki" },
            data: { accountId: account.id }
        });
    }

    // Cleared whether or not the token could be read. One that cannot be
    // decrypted is one the master key has changed under, and leaving it in place
    // would mean trying to adopt it again on every single read.
    await prisma.setting.deleteMany({ where: { key: { in: Object.values(LEGACY_KEYS) } } });
}

function readLegacyToken(raw: string): string | null {
    try {
        const { c, n, k } = JSON.parse(raw) as { c: string; n: string; k: string };
        return decryptSecret(
            { ciphertext: Buffer.from(c, "base64"), nonce: Buffer.from(n, "base64"), keyId: k },
            loadEnv().POLARIS_MASTER_KEY
        );
    } catch {
        return null;
    }
}

/** Whether a connection's devices stop answering when they are switched off. */
export function silentWhenOff(connection: string): boolean {
    return isConnectable(connection) && driverFor(connection).silentWhenOff === true;
}
