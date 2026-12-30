/**
 * The devices at a place: reading them, acting on them, and what they have done.
 *
 * A camera is looked at; a device is used. That is the whole difference, and it
 * is why this is not part of `cameras`: what matters about a lock or a socket is
 * its state, the buttons that change it, and the record of every time it changed
 * - none of which a camera has.
 *
 * Make-agnostic on purpose, and account-driven. A device belongs to a connected
 * account, the account names a connection, and the connection names the driver
 * that is the only thing in the app knowing one make's numbering. Adding a make -
 * or a second way in to a make already here - is a driver and a registry entry:
 * no screen, no action and no table changes.
 *
 * Server-only.
 */

import { adoptSpeakers } from "./speaker-adopt";
import { Prisma, prisma } from "@polaris/db";
import { createHash } from "node:crypto";
import * as live from "./device-live";
import { afterTvPress } from "./tv-kinds";
import * as kinds from "./device-kinds";
import { filterKinds, matchesFilter, type DeviceFilter } from "./automation-device-filters";
import { HomeError } from "./home-error";
import { dropFavoritesOf } from "./favorites";
import * as rooms from "./rooms";
import * as labels from "./labels";
import * as names from "./device-names";
import * as accounts from "./device-accounts";
import * as handover from "./device-handover";
import * as litterAlerts from "./litter-alerts";
import { tellHazard } from "./hazard-alerts";
import * as absence from "./device-absence";
import { accountHolds } from "./account-holds";
import { DriverError, type DeviceHistoryEntry, type DeviceSnapshot } from "./drivers/contract";
import { parsePressWord } from "./matter-devices";
import { host } from "@polaris/app-host";

const { dropGrantsFor } = host.accessGrants;

/** What a sync was asked for. `probe` is somebody pressing the button rather than
 *  a timer coming round, and a driver may spend something on it - waking a lock
 *  over its radio, say - that a background read must never spend. */
export interface SyncOptions {
    readonly probe?: boolean;
    /** Only these accounts, where a caller is pacing them one by one. Every
     *  connected account when absent. */
    readonly only?: readonly string[];
}

/** Which of the actions count as somebody using the thing, for the chart. A door
 *  opening on its own sensor is the same event seen twice. */
const USED_ACTIONS = ["lock", "unlock", "unlatch", "lock-and-go", "turn-on", "turn-off"];

/** A ceiling on the rows one usage window reads. A door used more often than this
 *  in a month is a turnstile, and the chart of it would be a solid block either
 *  way. */
const USAGE_CEILING = 5000;

/** How much of an account's own log one sync reads. The entries already written
 *  are skipped rather than duplicated, so re-reading the overlap costs nothing
 *  and is what makes a missed sync heal itself. */
const HISTORY_PAGE = 200;

/** How old a press may be when it is first read and still start an automation:
 *  a press from before Polaris was last listening is history, not a request. */
const PRESS_FRESH_MS = 5 * 60 * 1000;

export const DEVICE_FIELDS = {
    id: true,
    accountId: true,
    externalId: true,
    vendor: true,
    kind: true,
    name: true,
    sourceName: true,
    zone: true,
    placeId: true,
    roomId: true,
    model: true,
    firmware: true,
    state: true,
    doorState: true,
    batteryPercent: true,
    batteryCritical: true,
    batteryLowPercent: true,
    online: true,
    controllable: true,
    value: true,
    unit: true,
    climate: true,
    air: true,
    light: true,
    appliance: true,
    litter: true,
    switchSettings: true,
    profile: true,
    reach: true,
    stateAt: true,
    goneAt: true,
    returnedAt: true,
    readingsOff: true,
    labels: { select: { labelId: true }, take: labels.LABEL_LIMITS.perDevice }
} as const;

type DeviceRow = {
    id: string;
    accountId: string | null;
    externalId?: string;
    vendor: string;
    kind: string;
    name: string;
    sourceName: string | null;
    zone: string | null;
    placeId: string | null;
    roomId: string | null;
    model: string | null;
    firmware: string | null;
    state: string;
    doorState: string;
    batteryPercent: number | null;
    batteryCritical: boolean;
    batteryLowPercent: number | null;
    online: boolean;
    controllable: boolean;
    value: string | null;
    unit: string | null;
    climate: Prisma.JsonValue | null;
    air: Prisma.JsonValue | null;
    light: Prisma.JsonValue | null;
    appliance: Prisma.JsonValue | null;
    litter: Prisma.JsonValue | null;
    switchSettings: Prisma.JsonValue | null;
    /** Absent on a row read by a query from before profiles. */
    profile?: Prisma.JsonValue | null;
    reach: string | null;
    stateAt: Date | null;
    goneAt?: Date | null;
    returnedAt?: Date | null;
    readingsOff?: string[];
    labels?: { labelId: string }[];
};

/** Settings to store, as the column takes them: SQL NULL for a device that has
 *  none rather than a JSON null nobody asked for. */
function climateColumn(
    settings: kinds.ClimateSettings | null | undefined
): Prisma.InputJsonValue | typeof Prisma.DbNull {
    return settings ? (settings as Prisma.InputJsonValue) : Prisma.DbNull;
}

/** A purifier's settings, as stored. Null for every other kind. */
function airOf(row: Pick<DeviceRow, "kind" | "air">): kinds.AirSettings | null {
    return kinds.isAirKind(row.kind) ? kinds.airSettings(row.air) : null;
}

/** A purifier's settings to store, as the column takes them. */
function airColumn(
    settings: kinds.AirSettings | null | undefined
): Prisma.InputJsonValue | typeof Prisma.DbNull {
    const storable = kinds.storableAir(settings);
    return storable ? (storable as Prisma.InputJsonValue) : Prisma.DbNull;
}

/** A light's settings, as stored. Null for every other kind. */
function lightOf(row: Pick<DeviceRow, "kind" | "light">): kinds.LightSettings | null {
    return kinds.deviceKind(row.kind) === "light" ? kinds.lightSettings(row.light) : null;
}

/** A light's settings to store, as the column takes them. */
function lightColumn(
    settings: kinds.LightSettings | null | undefined
): Prisma.InputJsonValue | typeof Prisma.DbNull {
    const storable = kinds.storableLight(settings);
    return storable ? (storable as Prisma.InputJsonValue) : Prisma.DbNull;
}

/** What a kitchen appliance is doing, as stored. Null for every other kind. */
function applianceOf(row: Pick<DeviceRow, "kind" | "appliance">): kinds.ApplianceView | null {
    return kinds.deviceKind(row.kind) === "appliance" ? kinds.applianceView(row.appliance) : null;
}

/** What an appliance reported, as the column takes it. */
function applianceColumn(
    view: kinds.ApplianceView | null | undefined
): Prisma.InputJsonValue | typeof Prisma.DbNull {
    const parsed = view ? kinds.applianceView(view) : null;
    return parsed ? (parsed as Prisma.InputJsonValue) : Prisma.DbNull;
}

/** An air conditioner's settings with its room temperature beside them. */
/** What a litter box last reported, as stored. Null for every other kind. */
function litterOf(row: Pick<DeviceRow, "kind" | "litter">): kinds.LitterView | null {
    return kinds.deviceKind(row.kind) === "litter" ? kinds.litterView(row.litter) : null;
}

function litterColumn(
    view: kinds.LitterView | null | undefined
): Prisma.InputJsonValue | typeof Prisma.DbNull {
    const parsed = view ? kinds.litterView(view) : null;
    return parsed ? (parsed as Prisma.InputJsonValue) : Prisma.DbNull;
}

/** A switch's or a socket's settings, as stored. Null for every other kind. */
function switchSettingsOf(
    row: Pick<DeviceRow, "kind" | "switchSettings">
): kinds.SwitchSettings | null {
    return kinds.isSwitchSettingsKind(kinds.deviceKind(row.kind))
        ? kinds.switchSettingsView(row.switchSettings)
        : null;
}

function switchSettingsColumn(
    view: kinds.SwitchSettings | null | undefined
): Prisma.InputJsonValue | typeof Prisma.DbNull {
    const parsed = view ? kinds.switchSettingsView(view) : null;
    return parsed ? (parsed as Prisma.InputJsonValue) : Prisma.DbNull;
}

/** What a profiled appliance reports and accepts, as stored. Null for every
 *  other kind. */
function profileOf(row: Pick<DeviceRow, "kind" | "profile">): kinds.ProfileView | null {
    return kinds.isProfileKind(kinds.deviceKind(row.kind)) ? kinds.profileView(row.profile) : null;
}

function profileColumn(
    view: kinds.ProfileView | null | undefined
): Prisma.InputJsonValue | typeof Prisma.DbNull {
    const parsed = view ? kinds.profileView(view) : null;
    return parsed ? (parsed as Prisma.InputJsonValue) : Prisma.DbNull;
}

function climateOf(row: DeviceRow): kinds.ClimateView | null {
    if (kinds.deviceKind(row.kind) !== "climate") return null;
    const settings = kinds.climateSettings(row.climate);
    return settings ? { ...settings, current: kinds.readingNumber(row.value) } : null;
}

/** The unit a `<unit>#<part>` row belongs to, hashed so the vendor's id stays
 *  here. */
function unitKey(row: { accountId: string | null; externalId?: string }): string | null {
    const hash = row.externalId?.lastIndexOf("#") ?? -1;
    if (hash <= 0 || !row.accountId) return null;
    return createHash("sha256")
        .update(`${row.accountId}:${row.externalId?.slice(0, hash)}`)
        .digest("hex")
        .slice(0, 16);
}

export function toView(row: DeviceRow): kinds.DeviceView {
    return {
        id: row.id,
        vendor: row.vendor,
        kind: row.kind,
        name: row.name,
        sourceName: row.sourceName && row.sourceName !== row.name ? row.sourceName : null,
        zone: row.zone ?? "",
        placeId: row.placeId,
        roomId: row.roomId,
        labelIds: (row.labels ?? []).map((label) => label.labelId),
        model: row.model ?? "",
        firmware: row.firmware ?? "",
        state: kinds.deviceState(row.state),
        doorState: kinds.doorState(row.doorState),
        batteryPercent: row.batteryPercent,
        batteryCritical: row.batteryCritical,
        batteryLowPercent: row.batteryLowPercent,
        online: row.online,
        controllable: row.controllable,
        // Both or neither: a unit with nothing to put it after is not a reading,
        // and a screen that drew one would print a bare "C".
        reading: row.value ? { value: row.value, unit: row.unit ?? "" } : null,
        stateAt: row.stateAt?.toISOString() ?? null,
        climate: climateOf(row),
        air: airOf(row),
        light: lightOf(row),
        appliance: applianceOf(row),
        litter: litterOf(row),
        switchSettings: switchSettingsOf(row),
        profile: profileOf(row),
        reach: kinds.deviceReach(row.reach),
        accountId: row.accountId,
        unit: unitKey(row),
        gone: row.goneAt ? (row.returnedAt ? "back" : "away") : null,
        readingsOff: row.readingsOff ?? []
    };
}

/**
 * Every device at a place, or at all of them.
 *
 * Ordered by where they are and then by name, which is how somebody standing in a
 * building reads a list of its doors: the front ones together, the back ones
 * together.
 *
 * A device that has not been put anywhere yet is in every place's list, not none
 * of them. An account arrives knowing what it holds and not where any of it is,
 * so everything lands here unplaced - and a list that filtered those out showed
 * an empty screen telling the reader to open one and say where it was, with
 * nothing on it to open. They are listed and marked instead, and putting one
 * somewhere is what takes it off the other places' lists.
 */
export async function listDevices(
    installedAppId: string,
    placeId?: string | null
): Promise<kinds.DeviceView[]> {
    const rows = await prisma.placeDevice.findMany({
        where: { installedAppId, ...(placeId ? { OR: [{ placeId }, { placeId: null }] } : {}) },
        orderBy: [{ zone: "asc" }, { name: "asc" }],
        select: DEVICE_FIELDS
    });
    return rows.map(toView);
}

export const DEVICE_PAGE = 50;

/** What a picker asks of the devices at a place. */
export interface DeviceSearch {
    readonly placeId: string;
    readonly query: string;
    readonly cursor: string | null;
    readonly filter: DeviceFilter;
    /** Only this kind, as a set of devices is of one. */
    readonly kind?: string;
    /** Only these kinds, as a heading of kinds lists them. */
    readonly kindsIn?: readonly string[];
    /** Only this room; "" is the devices in none of the place's rooms. */
    readonly roomId?: string;
    readonly exclude?: readonly string[];
}

/** A set of kinds as the database is asked for it. A stored kind nobody knows
 *  reads as a lock, so it goes wherever locks do. */
function kindWhere(wanted: readonly kinds.DeviceKind[]): Prisma.PlaceDeviceWhereInput {
    const named = { kind: { in: [...wanted] } };
    return wanted.includes("lock")
        ? { OR: [named, { kind: { notIn: [...kinds.DEVICE_KINDS] } }] }
        : named;
}

function searchWhere(
    ask: Omit<DeviceSearch, "cursor">
): Prisma.PlaceDeviceWhereInput[] {
    const asked = filterKinds(ask.filter);
    let wanted = asked.kinds;
    for (const only of [ask.kind ? [ask.kind] : undefined, ask.kindsIn]) {
        if (!only) continue;
        const set = new Set(only.map(kinds.deviceKind));
        wanted = wanted.filter((kind) => set.has(kind));
    }
    const and: Prisma.PlaceDeviceWhereInput[] = [
        { OR: [{ placeId: ask.placeId }, { placeId: null }] },
        kindWhere(wanted)
    ];
    if (asked.controllable) and.push({ controllable: true });
    if (ask.roomId) and.push({ roomId: ask.roomId });
    if (ask.query) {
        const contains = { contains: ask.query, mode: "insensitive" as const };
        and.push({ OR: [{ name: contains }, { zone: contains }] });
    }
    if (ask.exclude?.length) and.push({ id: { notIn: [...ask.exclude] } });
    return and;
}

/** One page of the devices a picker offers, by name. */
export async function searchDevices(
    installedAppId: string,
    ask: DeviceSearch
): Promise<{ items: kinds.DeviceView[]; next: string | null }> {
    const and = searchWhere(ask);
    if (ask.roomId === "") {
        const known = await rooms.listRooms(installedAppId, ask.placeId);
        and.push({ OR: [{ roomId: null }, { roomId: { notIn: known.map((room) => room.id) } }] });
    }
    let cursor = ask.cursor;
    // Temperature is read off the reading, so a page can come up empty: read on
    // a bounded way rather than answer nothing with more to come.
    for (let round = 0; ; round += 1) {
        const rows = await prisma.placeDevice.findMany({
            where: { installedAppId, AND: and },
            orderBy: [{ name: "asc" }, { id: "asc" }],
            select: DEVICE_FIELDS,
            take: DEVICE_PAGE + 1,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {})
        });
        const next = rows.length > DEVICE_PAGE ? rows[DEVICE_PAGE - 1]!.id : null;
        const items = rows
            .slice(0, DEVICE_PAGE)
            .map(toView)
            .filter((device) => ask.filter !== "temperature" || matchesFilter(device, ask.filter));
        if (items.length > 0 || !next || round >= 9) return { items, next };
        cursor = next;
    }
}

/** The devices `deviceId` may take the place of: the same kind at its place,
 *  departed first, then silent, then the rest, a page at a time. */
export async function searchReplaceable(
    installedAppId: string,
    ask: { deviceId: string; query: string; cursor: string | null }
): Promise<{ items: kinds.DeviceView[]; next: string | null }> {
    const next = await requireDevice(installedAppId, ask.deviceId);
    const and: Prisma.PlaceDeviceWhereInput[] = [
        { id: { not: next.id } },
        kindWhere([kinds.deviceKind(next.kind)])
    ];
    if (next.placeId) and.push({ OR: [{ placeId: next.placeId }, { placeId: null }] });
    if (ask.query) and.push({ name: { contains: ask.query, mode: "insensitive" } });
    const rows = await prisma.placeDevice.findMany({
        where: { installedAppId, AND: and },
        orderBy: [
            { goneAt: { sort: "asc", nulls: "last" } },
            { online: "asc" },
            { name: "asc" },
            { id: "asc" }
        ],
        select: DEVICE_FIELDS,
        take: DEVICE_PAGE + 1,
        ...(ask.cursor ? { cursor: { id: ask.cursor }, skip: 1 } : {})
    });
    return {
        items: rows.slice(0, DEVICE_PAGE).map(toView),
        next: rows.length > DEVICE_PAGE ? rows[DEVICE_PAGE - 1]!.id : null
    };
}

/** How many devices a filter comes to, up to `enough`. */
export async function countDevices(
    installedAppId: string,
    placeId: string,
    filter: DeviceFilter,
    enough: number
): Promise<number> {
    const rows = await prisma.placeDevice.findMany({
        where: {
            installedAppId,
            AND: searchWhere({ placeId, filter, query: "" })
        },
        select: { id: true },
        take: enough
    });
    return rows.length;
}

/** The rooms and kinds the devices of a filter are in, each pair once. */
export async function deviceGroups(
    installedAppId: string,
    placeId: string,
    filter: DeviceFilter
): Promise<{ roomId: string; kind: string }[]> {
    const rows = await prisma.placeDevice.groupBy({
        by: ["roomId", "kind"],
        where: {
            installedAppId,
            AND: searchWhere({ placeId, filter, query: "" })
        },
        orderBy: [{ roomId: "asc" }, { kind: "asc" }]
    });
    return rows.map((row) => ({ roomId: row.roomId ?? "", kind: row.kind }));
}

/** The first device, by name, that answers each test. Stops as soon as every
 *  test is answered, and after a bounded number of pages regardless. */
export async function firstDevicesFor(
    installedAppId: string,
    placeId: string,
    filter: DeviceFilter,
    tests: readonly ((device: kinds.DeviceView) => boolean)[]
): Promise<kinds.DeviceView[]> {
    const open = new Set(tests);
    const found = new Map<string, kinds.DeviceView>();
    let cursor: string | null = null;
    for (let round = 0; round < 40 && open.size > 0; round += 1) {
        const page: { items: kinds.DeviceView[]; next: string | null } = await searchDevices(
            installedAppId,
            { placeId, filter, query: "", cursor }
        );
        for (const device of page.items) {
            for (const test of open) {
                if (!test(device)) continue;
                open.delete(test);
                found.set(device.id, device);
            }
        }
        cursor = page.next;
        if (!cursor) break;
    }
    return [...found.values()];
}

/** One device, refusing rather than answering when it is not this install's. */
export async function requireDevice(
    installedAppId: string,
    id: string
): Promise<DeviceRow & { externalId: string }> {
    const row = await prisma.placeDevice.findFirst({
        where: { id, installedAppId },
        select: { ...DEVICE_FIELDS, externalId: true }
    });
    if (!row) throw new HomeError("That device is not here");
    return row;
}

export async function getDevice(installedAppId: string, id: string): Promise<kinds.DeviceView> {
    return toView(await requireDevice(installedAppId, id));
}

/** Several devices of this install at once, as they read now. Ids that are not
 *  this install's are left out rather than refused, so a group whose light was
 *  removed still reads. */
export async function getDevices(
    installedAppId: string,
    ids: readonly string[]
): Promise<kinds.DeviceView[]> {
    if (ids.length === 0) return [];
    const rows = await prisma.placeDevice.findMany({
        where: { installedAppId, id: { in: [...ids] } },
        orderBy: { name: "asc" },
        select: DEVICE_FIELDS
    });
    return rows.map(toView);
}

/** What somebody can change about a device from here. Everything else about it
 *  belongs to the account it came from and is read back by every sync. */
export interface DeviceEdit {
    readonly name: string;
    readonly zone: string;
    readonly placeId: string | null;
    readonly controllable: boolean;
    /** Its room at that place, or null for none; absent leaves it as it is. */
    readonly roomId?: string | null;
    /** Where its battery reads as low, or null for its kind's line; absent
     *  leaves it as it is. */
    readonly batteryLowPercent?: number | null;
    /** The labels it carries, each one of its place's; absent leaves them as
     *  they are. */
    readonly labelIds?: readonly string[];
}

export async function updateDevice(
    installedAppId: string,
    id: string,
    edit: DeviceEdit
): Promise<kinds.DeviceView> {
    const current = await requireDevice(installedAppId, id);
    // A room is one of its place's: one at another is refused, and a device
    // moved to another place without saying a room leaves the one it was in.
    let roomId: string | null | undefined = edit.roomId;
    if (roomId) {
        const room = await rooms.requireRoom(installedAppId, roomId);
        if (room.placeId !== edit.placeId) throw new HomeError("That room is at another place");
    } else if (roomId === undefined && current.placeId !== edit.placeId) {
        roomId = null;
    }
    const row = await prisma.$transaction(async (tx) => {
        // Labels are a place's: moved to another, it drops the old place's.
        if (current.placeId !== edit.placeId) await labels.dropForeignLabels(tx, id, edit.placeId);
        if (edit.labelIds !== undefined)
            await labels.setDeviceLabels(tx, installedAppId, id, edit.placeId, edit.labelIds);
        return tx.placeDevice.update({
            where: { id },
            data: {
                ...names.renamedHere(current, edit.name),
                zone: edit.zone || null,
                placeId: edit.placeId,
                controllable: edit.controllable,
                ...(roomId !== undefined ? { roomId } : {}),
                ...(edit.batteryLowPercent !== undefined
                    ? { batteryLowPercent: edit.batteryLowPercent }
                    : {})
            },
            select: DEVICE_FIELDS
        });
    });
    const view = toView(row);
    // Renamed or moved to another place: every open screen hears it, and the
    // ones looking at the place it left take it off.
    live.announceDevices(installedAppId, [view]);
    return view;
}

/**
 * A gone device that is online and answers on this network is back: it returns
 * on its own when it was marked within the week, so a press after an outage
 * works without a visit to the Restore button. A device that is still gone is
 * refused by `checkAction`, in words.
 */
async function returnIfSeen<T extends DeviceRow & { externalId: string }>(
    installedAppId: string,
    device: T
): Promise<T> {
    if (
        !device.goneAt ||
        !device.online ||
        device.reach !== "local" ||
        !absence.returnsAlone(device.goneAt)
    )
        return device;
    const { count } = await prisma.placeDevice.updateMany({
        where: { id: device.id, installedAppId, goneAt: { not: null } },
        data: { goneAt: null, returnedAt: null }
    });
    if (count === 0) return device;
    const back = { ...device, goneAt: null, returnedAt: null };
    live.announceDevices(installedAppId, [toView(back)], []);
    return back;
}

/** What a device that left or came back is told, in words for the person. */
function goneSentence(device: DeviceRow): string {
    return device.returnedAt
        ? `${device.name} is back - restore it in Places > Devices to use it again`
        : `${device.name} has not been seen on any of this house's connections for days`;
}

/**
 * Every reason a command is refused before anything is sent, in a sentence, and
 * the device's kind-checked command target when it is not.
 */
function checkAction(
    device: DeviceRow & { externalId: string },
    action: kinds.DeviceAction,
    command: kinds.DeviceCommand | undefined
): { target: kinds.CommandTarget; accountId: string } {
    if (!kinds.acceptsAction(device.kind, action)) {
        const what = kinds.DEVICE_KIND_LABELS[kinds.deviceKind(device.kind)].toLowerCase();
        throw new HomeError(`A ${what} cannot be told to ${kinds.DEVICE_ACTION_VERBS[action]}`);
    }
    if (device.goneAt) throw new HomeError(goneSentence(device));
    if (!device.controllable)
        throw new HomeError(`${device.name} is set to be watched, not operated`);
    if (!device.accountId) throw new HomeError(`${device.name} is not connected to anything`);
    if (!device.online)
        throw new HomeError(`${device.name} was not answering when it was last checked`);
    // An appliance that cannot be stopped from here is refused before anything
    // is sent, rather than sent something it would ignore.
    if (action === "stop" && !applianceOf(device)?.stoppable)
        throw new HomeError("That device cannot be told to do that");
    // A setting is checked against the unit before anything is sent: a
    // temperature its own remote would not offer is refused here, in a sentence,
    // rather than sent and answered with silence or a beep. It is checked as the
    // device's own kind's, so a purifier's preset never reaches an air
    // conditioner because the two happen to share a word.
    const target: kinds.CommandTarget = {
        kind: device.kind,
        climate: kinds.climateSettings(device.climate),
        air: airOf(device),
        light: lightOf(device),
        litter: litterOf(device),
        switchSettings: switchSettingsOf(device),
        profile: profileOf(device)
    };
    if (kinds.needsCommand(action)) {
        if (!command || command.action !== action) throw new HomeError("Say what to set it to");
        const issue = kinds.commandIssue(target, command);
        if (issue) throw new HomeError(issue);
    } else if (command) {
        throw new HomeError("Say what to set it to");
    }
    return { target, accountId: device.accountId };
}

/**
 * Do something to a device.
 *
 * Four refusals before anything leaves the building, and each of them is a
 * different mistake: an action this kind of device does not have, a device
 * somebody has deliberately taken off the controls, a device whose account is no
 * longer here, and a device that was not answering when it was last asked. The
 * last one is a refusal rather than an attempt because a command sent into
 * silence looks exactly like one that worked, and the door being open is the
 * wrong thing to be unsure about.
 *
 * A lock told to lock is set to moving rather than to locked: it is a lock that
 * is turning, and whether it got there comes back from the account, in the log,
 * which is also where the history entry comes from - so the record says what the
 * door did rather than what Polaris wanted. A socket has no such gap, so it is
 * written as what it was told to be.
 */
/** How an act is carried out beyond what was asked of the device. */
export interface ActOptions {
    /** Whether lights kept in sync with this one are told to follow. Off for a
     *  command that is itself a copy, or that already went to the whole group. */
    readonly mirror?: boolean;
}

export async function actOnDevice(
    installedAppId: string,
    id: string,
    action: kinds.DeviceAction,
    actor: string = "",
    command?: kinds.DeviceCommand,
    options: ActOptions = {}
): Promise<kinds.DeviceView> {
    const device = await returnIfSeen(installedAppId, await requireDevice(installedAppId, id));
    let checked: { target: kinds.CommandTarget; accountId: string };
    try {
        checked = checkAction(device, action, command);
    } catch (caught) {
        // Written down like a press the device refused: a key that did
        // nothing is what somebody comes to this history to understand.
        await prisma.placeDeviceEvent.create({
            data: {
                deviceId: device.id,
                action,
                via: "polaris",
                outcome: "failed",
                note: caught instanceof Error ? caught.message : null,
                at: new Date()
            }
        });
        throw caught;
    }
    const { target, accountId } = checked;

    const { view, credentials } = await accounts.accountWithCredentials(installedAppId, accountId);
    const driver = accounts.driverFor(view.connection);
    try {
        await driver.act(
            credentials,
            { externalId: device.externalId, kind: device.kind },
            action,
            kinds.needsCommand(action) ? command : undefined
        );
    } catch (caught) {
        // Written down even though it never happened. A door that refused to move
        // is exactly what somebody comes to this history for, and the account's
        // own log has nothing to say about a command it declined.
        await prisma.placeDeviceEvent.create({
            data: {
                deviceId: device.id,
                action,
                via: "polaris",
                outcome: "failed",
                note: caught instanceof Error ? caught.message : null,
                at: new Date()
            }
        });
        if (!(caught instanceof DriverError)) throw caught;
        // A revoked key or a lapsed plan is the account's, not this press's: the
        // banner and the bell have to say so now, not at the next read.
        await accounts.accountFailed(accountId, caught, true);
        throw new HomeError(caught.message);
    }

    // A remote's key changes nothing that is stored, and a history row per
    // arrow would bury everything that did happen to the TV.
    if (action === "press") {
        // Volume keys are the exception: the next turn of a knob counts from
        // the volume stored, so it moves with them until the TV is read again.
        const pressed = command ? afterTvPress(profileOf(device), command) : null;
        if (!pressed) return toView(device);
        return toView(
            await prisma.placeDevice.update({
                where: { id: device.id },
                data: { profile: profileColumn(pressed) },
                select: DEVICE_FIELDS
            })
        );
    }

    // Where the make keeps a log of its own, the entry comes from there on the
    // next sync - which is better, because it says what the device did rather
    // than what it was told. Where it does not, this is the only record there
    // will ever be, and a history that only ever showed the presses that failed
    // would be a history nobody could read.
    if (!driver.history) {
        await prisma.placeDeviceEvent.create({
            data: {
                deviceId: device.id,
                action,
                actor: actor.trim() || null,
                via: "polaris",
                outcome: "ok",
                at: new Date()
            }
        });
    }

    // A setting lands where it was told, like a switch; the power stays as it
    // was. A lock is turning, and where it gets to is the account's to report.
    // One device at a time, over what it holds now: writes sent together must
    // not each put back the settings the others changed.
    const { row, applied } = await settling(device.id, async () => {
        const fresh = command ? await requireDevice(installedAppId, id) : null;
        const held: kinds.CommandTarget = fresh
            ? {
                  ...target,
                  climate: kinds.climateSettings(fresh.climate),
                  air: airOf(fresh),
                  light: lightOf(fresh),
                  litter: litterOf(fresh),
                  switchSettings: switchSettingsOf(fresh),
                  profile: profileOf(fresh)
              }
            : target;
        const applied =
            command && kinds.needsCommand(action) ? kinds.applyCommand(held, command) : null;
        const settled = applied
            ? "climate" in applied
                ? { climate: climateColumn(applied.climate) }
                : "light" in applied
                  ? { light: lightColumn(applied.light) }
                  : "litter" in applied
                    ? { litter: litterColumn(applied.litter) }
                    : "switchSettings" in applied
                      ? { switchSettings: switchSettingsColumn(applied.switchSettings) }
                      : "profile" in applied
                        ? { profile: profileColumn(applied.profile) }
                        : { air: airColumn(applied.air) }
            : kinds.needsCommand(action) ||
                action === "stop" ||
                kinds.deviceKind(device.kind) === "litter"
              ? // A stopped appliance, or a litter box told to run a cycle, says
                // where it ended up at the next read.
                {}
              : { state: kinds.settledState(action) ?? "moving" };
        const row = await prisma.placeDevice.update({
            where: { id: device.id },
            data: { ...settled, stateAt: new Date() },
            select: DEVICE_FIELDS
        });
        return { row, applied };
    });
    const unit =
        applied && "switchSettings" in applied && command
            ? await settleUnitSwitches(installedAppId, device, command)
            : [];
    // A socket told to go on is on now, and whatever is watching it hears so
    // now rather than at the next sync.
    await tellAutomations(installedAppId, [row, ...unit]);
    const acted = toView(row);
    live.announceDevices(installedAppId, [acted, ...unit.map(toView)]);
    await followUp(
        installedAppId,
        accountId,
        device.id,
        action === "unlatch" || action === "unlock"
    );
    if (options.mirror !== false) await mirrorLight(installedAppId, toView(device), acted);
    return acted;
}

const settlingByDevice = new Map<string, Promise<unknown>>();

/** Run `work` after whatever is already settling this device. */
async function settling<T>(deviceId: string, work: () => Promise<T>): Promise<T> {
    const running = (settlingByDevice.get(deviceId) ?? Promise.resolve()).then(work, work);
    settlingByDevice.set(deviceId, running);
    try {
        return await running;
    } finally {
        if (settlingByDevice.get(deviceId) === running) settlingByDevice.delete(deviceId);
    }
}

/** The most gangs one unit is read as having. */
const UNIT_PARTS_LIMIT = 16;

/**
 * A setting the whole unit shares - child lock, power-on, indicator - written
 * to its other gangs as well: rows of the same account named `<unit>#<part>`,
 * which is how a driver splits one device into several rows.
 */
async function settleUnitSwitches(
    installedAppId: string,
    device: DeviceRow & { externalId: string },
    command: kinds.DeviceCommand
): Promise<DeviceRow[]> {
    const parsed = kinds.switchCommandSchema.safeParse(command);
    if (!parsed.success || !kinds.isUnitSwitchSetting(parsed.data)) return [];
    const hash = device.externalId.lastIndexOf("#");
    if (hash <= 0 || !device.accountId) return [];
    const siblings = await prisma.placeDevice.findMany({
        where: {
            installedAppId,
            accountId: device.accountId,
            id: { not: device.id },
            externalId: { startsWith: device.externalId.slice(0, hash + 1) }
        },
        select: DEVICE_FIELDS,
        take: UNIT_PARTS_LIMIT
    });
    const settled: DeviceRow[] = [];
    for (const sibling of siblings) {
        const settings = switchSettingsOf(sibling);
        if (!settings || kinds.switchCommandIssue(settings, parsed.data)) continue;
        settled.push(
            await prisma.placeDevice.update({
                where: { id: sibling.id },
                data: {
                    switchSettings: switchSettingsColumn(kinds.applySwitch(settings, parsed.data)),
                    stateAt: new Date()
                },
                select: DEVICE_FIELDS
            })
        );
    }
    return settled;
}

/**
 * Tell the lights kept in sync with this one what it just did. Loaded when it is
 * needed, as the automations are, and never a reason for a press or a sync to
 * fail: the light moved whether or not another one was told to follow.
 */
async function mirrorLight(
    installedAppId: string,
    before: kinds.DeviceView,
    after: kinds.DeviceView
): Promise<void> {
    if (kinds.deviceKind(after.kind) !== "light") return;
    try {
        await (await import("./light-sync")).mirrorChange(installedAppId, before, after);
    } catch (error) {
        console.error("places: a light could not be mirrored:", error);
    }
}

/**
 * The lights a read found changed since the last one - somebody at the wall, in
 * the maker's own app - passed on to the ones kept in sync with them. Detached,
 * so a slow bulb never holds up the read of its account.
 */
function mirrorSynced(
    installedAppId: string,
    before: ReadonlyMap<string, Pick<DeviceRow, "state" | "light">>,
    read: readonly DeviceRow[]
): void {
    const changed = read.filter(
        (row) => before.has(row.id) && kinds.deviceKind(row.kind) === "light"
    );
    if (changed.length === 0) return;
    void (async () => {
        for (const row of changed) {
            const was = before.get(row.id)!;
            await mirrorLight(
                installedAppId,
                toView({ ...row, state: was.state, light: was.light }),
                toView(row)
            );
        }
    })();
}

/**
 * Read the account again shortly, so what the device got to is known within
 * seconds rather than at the next turn of the timer - whoever pressed: the
 * panel, an automation, an assistant. Never a reason for a press to fail: the
 * door moved whether or not the follow-up could be planned.
 */
async function followUp(
    installedAppId: string,
    accountId: string,
    deviceId: string,
    untilLocked = false
): Promise<void> {
    try {
        (await import("./device-watch")).requestFollowUps(installedAppId, accountId, deviceId, {
            untilLocked
        });
    } catch (error) {
        console.error("places: a device could not be read again after a command:", error);
    }
}

/**
 * Tell the automations what devices were just read as.
 *
 * Loaded when it is needed, since the automations act through this module and
 * a cycle between the two at load time would leave one of them half-built.
 * Never a reason for a sync or a press to fail: the door moved whether or not an
 * automation heard about it.
 */
async function tellAutomations(
    installedAppId: string,
    rows: readonly DeviceRow[],
    presses: readonly NewPress[] = []
): Promise<void> {
    if (rows.length === 0 && presses.length === 0) return;
    // The history hears every read too, from the same rows; it never throws.
    if (rows.length > 0) await (await import("./readings")).recordReadings(rows);
    try {
        const runtime = await import("./automation-runtime");
        // Before the read, so each press is a change from what came before it.
        await runtime.observePresses(installedAppId, presses);
        await runtime.observeDevices(installedAppId, rows);
    } catch (error) {
        console.error("places: the automations could not be told about a device:", error);
    }
}

/**
 * Go and ask every connected account what it has, or only `options.only` of
 * them - how `device-watch` reads one account at its own pace without the
 * rest waiting on it.
 *
 * One after the other, and one of them failing does not stop the rest: an account
 * that is refusing its token must not leave a second make's devices unread. What
 * went wrong is remembered on the account it went wrong on, so a screen can say
 * which of them is the problem rather than putting one line above everything;
 * `failed` names those accounts for a caller pacing them, such as the backoff
 * in `device-watch`.
 */
export async function syncDevices(
    installedAppId: string,
    options: SyncOptions = {}
): Promise<{ devices: number; error: string | null; failed: string[] }> {
    const connected = await accounts.listAccounts(installedAppId);
    let devices = 0;
    let error: string | null = null;
    const failed: string[] = [];
    let read = false;
    for (const account of connected) {
        if (!accounts.isConnectable(account.connection)) continue;
        if (options.only && !options.only.includes(account.id)) continue;
        // Replaced by another connection that holds its devices now: asking it
        // again would only put back the refusal that was cleared.
        if (account.status === handover.REPLACED) continue;
        read = true;
        try {
            devices += await syncAccount(installedAppId, account.id, options);
        } catch (caught) {
            failed.push(account.id);
            error =
                caught instanceof Error ? caught.message : `${account.label} could not be reached`;
        }
    }
    // When each account was last read is what an open screen shows beside it,
    // and whether it is refusing is the line above the list.
    if (read && live.hasListeners()) {
        live.announceAccounts(installedAppId, await accounts.listAccounts(installedAppId));
    }
    // Not awaited: looking through the network takes seconds, and no screen
    // waits on it. It looks at most every half hour.
    void adoptSpeakers(installedAppId, connected)
        .then(async (added) => {
            if (added.length > 0)
                await syncDevices(installedAppId, { probe: false, only: added });
        })
        .catch((caught) => console.warn("places: the LG speakers could not be added", caught));
    return { devices, error, failed };
}

/** One account: what it holds now, and what has happened on it. */
/** Whether a device's state was written (by a command) after a list began:
 *  the list then holds an older state than the one stored. */
export function overtaken(stateAt: Date | null, listedFrom: Date): boolean {
    return stateAt !== null && stateAt.getTime() > listedFrom.getTime();
}

/** A reading with what a command sets left out, so the newer state stands. */
export function withoutState<T extends Record<string, unknown>>(
    reading: T
): Omit<T, "state" | "light" | "climate" | "air" | "appliance" | "doorState" | "stateAt"> {
    const {
        state: _state,
        light: _light,
        climate: _climate,
        air: _air,
        appliance: _appliance,
        doorState: _door,
        stateAt: _at,
        ...rest
    } = reading;
    return rest;
}

/** A reading from a device nothing has been heard from, with everything it
 *  would have to have said left out, so what was last stored stands. */
export function withoutReading<T extends Record<string, unknown>>(reading: T): Partial<T> {
    const {
        state: _state,
        value: _value,
        unit: _unit,
        batteryPercent: _percent,
        batteryCritical: _critical,
        profile: _profile,
        stateAt: _at,
        ...rest
    } = reading;
    return rest as Partial<T>;
}

/** How long a device has to have been silent before it is written as off. */
const SILENT_FOR_MS = 15_000;

/**
 * The devices of an account that stop answering when they are switched off,
 * written as off. Called from the second missed read in a row, which the
 * account's stored status tells, so one dropped read runs no automation and a
 * restart forgets nothing. A device read or commanded moments ago is left alone.
 */
async function writeSilentAsOff(installedAppId: string, accountId: string): Promise<void> {
    const silent = {
        accountId,
        goneAt: null,
        state: { not: "off" },
        OR: [{ stateAt: null }, { stateAt: { lt: new Date(Date.now() - SILENT_FOR_MS) } }]
    };
    const held = await prisma.placeDevice.findMany({ where: silent, select: { id: true } });
    if (held.length === 0) return;
    const ids = held.map((row) => row.id);
    const stateAt = new Date();
    await prisma.placeDevice.updateMany({
        where: { ...silent, id: { in: ids } },
        data: { state: "off", stateAt }
    });
    const rows = await prisma.placeDevice.findMany({
        where: { id: { in: ids }, state: "off", stateAt },
        select: DEVICE_FIELDS
    });
    live.announceDevices(installedAppId, rows.map(toView), []);
    await tellAutomations(installedAppId, rows);
}

async function syncAccount(
    installedAppId: string,
    accountId: string,
    options: SyncOptions
): Promise<number> {
    const { view, credentials } = await accounts.accountWithCredentials(installedAppId, accountId);
    const driver = accounts.driverFor(view.connection);
    try {
        if (options.probe === true && driver.probe) {
            const known = await prisma.placeDevice.findMany({
                where: { accountId },
                select: { externalId: true }
            });
            await driver.probe(
                credentials,
                known.map((device) => device.externalId)
            );
        }

        // An account its maker refused whose devices still answered another way
        // (on this network): those are written as read, and the account is
        // still marked with the refusal below.
        let snapshots: readonly DeviceSnapshot[];
        let refused: DriverError | null = null;
        // A list takes seconds, and a command sent meanwhile writes the state
        // it set: what the list read before that is older, and must not be
        // written back over it (BUG-0440).
        const listedFrom = new Date();
        try {
            snapshots = await driver.list(credentials);
        } catch (caught) {
            if (!(caught instanceof DriverError) || !caught.reached) throw caught;
            refused = caught;
            // Only what it already holds is refreshed: a failing account
            // neither adds devices nor takes one from another connection, or
            // one that came back through it.
            const own = await prisma.placeDevice.findMany({
                where: {
                    installedAppId,
                    accountId,
                    externalId: { in: caught.reached.map((each) => each.externalId) }
                },
                select: { externalId: true }
            });
            const ids = new Set(own.map((row) => row.externalId));
            snapshots = caught.reached.filter((snapshot) => ids.has(snapshot.externalId));
        }
        const listed = snapshots.map((snapshot) => snapshot.externalId);
        // The same devices another of this house's connections holds: moved onto
        // this one, or left with the other while it still works.
        const held = await handover.claimTwins(installedAppId, accountId, listed);
        await markReturned(
            installedAppId,
            accountId,
            view.connection,
            listed,
            snapshots.filter((snapshot) => snapshot.online).map((snapshot) => snapshot.externalId),
            refused !== null
        );
        const vendor = view.brand.toLowerCase();
        // What each litter box said last time, so what has just started needing
        // somebody (a full bin, a fault) is told once rather than every minute.
        const litterBefore = await litterAlerts.previousLitter(accountId, snapshots);
        const read: DeviceRow[] = [];
        const shown: DeviceRow[] = [];
        const named = new Map(
            (
                await prisma.placeDevice.findMany({
                    where: { accountId, externalId: { in: listed } },
                    select: {
                        externalId: true,
                        name: true,
                        sourceName: true,
                        stateAt: true,
                        value: true
                    }
                })
            ).map((row) => [row.externalId, row])
        );
        // What each light read as before this pass, for the ones kept in sync.
        const lightsBefore = new Map<string, Pick<DeviceRow, "state" | "light">>();
        for (const row of await prisma.placeDevice.findMany({
            where: { accountId, kind: "light", externalId: { in: listed } },
            select: { id: true, state: true, light: true }
        }))
            lightsBefore.set(row.id, { state: row.state, light: row.light });
        for (const snapshot of snapshots) {
            if (held.has(snapshot.externalId)) continue;
            const reading = {
                kind: snapshot.kind,
                model: snapshot.model,
                firmware: snapshot.firmware,
                state: snapshot.state,
                doorState: snapshot.doorState,
                batteryPercent: snapshot.batteryPercent,
                batteryCritical: snapshot.batteryCritical,
                online: snapshot.online,
                value: snapshot.value ?? null,
                unit: snapshot.unit ?? null,
                climate: climateColumn(snapshot.climate),
                air: airColumn(snapshot.air),
                light: lightColumn(snapshot.light),
                appliance: applianceColumn(snapshot.appliance),
                litter: litterColumn(snapshot.litter),
                switchSettings: switchSettingsColumn(snapshot.switchSettings),
                profile: profileColumn(snapshot.profile),
                reach: snapshot.reach ?? null,
                stateAt: new Date()
            };
            const existing = named.get(snapshot.externalId);
            const current = overtaken(existing?.stateAt ?? null, listedFrom)
                ? withoutState(reading)
                : reading;
            const update = snapshot.unheard ? withoutReading(current) : current;
            const next = existing ? names.followSourceName(existing, snapshot.name) : null;
            if (existing && next && !names.sameNames(existing, next))
                await prisma.placeDevice.updateMany({
                    where: {
                        accountId,
                        externalId: snapshot.externalId,
                        name: existing.name,
                        sourceName: existing.sourceName
                    },
                    data: next
                });
            const saved = await prisma.placeDevice.upsert({
                where: { accountId_externalId: { accountId, externalId: snapshot.externalId } },
                // The place and the zone are not overwritten on the way in. The
                // name follows its maker's unless it was renamed here (see
                // `device-names`): a sync that put "Smart Lock 4" back over
                // "Warehouse side door" every minute would make the field
                // pointless, and one that never took a rename made at the source
                // would leave the device under a name nobody uses any more.
                update,
                create: {
                    ...reading,
                    installedAppId,
                    accountId,
                    vendor,
                    externalId: snapshot.externalId,
                    name: snapshot.name,
                    sourceName: snapshot.name
                },
                select: DEVICE_FIELDS
            });
            shown.push(saved);
            // A gone device waiting to be restored is shown, and nothing more:
            // no alert, no automation, until somebody says it is theirs again.
            if (saved.goneAt) continue;
            read.push(saved);
            await tellHazard(installedAppId, saved, existing?.value ?? null);
            await litterAlerts.tellLitter(
                installedAppId,
                saved,
                litterBefore.get(snapshot.externalId) ?? null,
                litterOf(saved)
            );
        }

        // Anything on our side the account no longer has: sold, given away, or
        // left behind in a house somebody moved out of. Marked gone and kept, off
        // limits, rather than deleted - removing it is its owner's call, and its
        // history, automations and shares are still theirs if it comes back. A
        // new owner who connects it gets a device of their own, on their install.
        // Only from a listing that is whole, and only for a device unseen for
        // days (`device-absence`): a refused or partial list, a power cut or a
        // maker's outage lacks devices that are still here.
        const now = new Date();
        if (refused === null && listed.length > 0) {
            const held = await prisma.placeDevice.findMany({
                where: { accountId, goneAt: null },
                select: { id: true, externalId: true, stateAt: true }
            });
            const leaving = absence.goneIds(held, new Set(listed), now.getTime());
            if (leaving.length > 0)
                await prisma.placeDevice.updateMany({
                    where: { id: { in: leaving }, goneAt: null },
                    data: { goneAt: now, returnedAt: null, online: false }
                });
            await prisma.placeDevice.updateMany({
                where: { accountId, returnedAt: { not: null }, externalId: { notIn: listed } },
                data: { returnedAt: null }
            });
        }
        const gone = await prisma.placeDevice.findMany({
            where: { accountId, goneAt: { gte: now } },
            select: DEVICE_FIELDS
        });
        live.announceDevices(installedAppId, [...shown, ...gone].map(toView), []);

        mirrorSynced(installedAppId, lightsBefore, read);
        if (refused) {
            await tellAutomations(installedAppId, read);
            throw refused;
        }
        const presses = driver.history
            ? await ingestHistory(accountId, await driver.history(credentials, HISTORY_PAGE))
            : [];
        await accounts.markSynced(accountId);
        accountHolds().delete(accountId);
        await tellAutomations(installedAppId, read, presses);
        return snapshots.length;
    } catch (caught) {
        if (caught instanceof DriverError) {
            if (
                driver.silentWhenOff &&
                caught.kind === "unreachable" &&
                view.status === "unreachable"
            )
                await writeSilentAsOff(installedAppId, accountId);
            if (caught.retryAt !== null) accountHolds().set(accountId, caught.retryAt);
            await accounts.accountFailed(accountId, caught);
            throw new HomeError(caught.message);
        }
        throw caught;
    }
}

/**
 * A gone device listed again by one of this install's connections: it came back
 * to the house it left. One of this account's own that answers within a week of
 * being marked (`device-absence`) returns by itself - it was an outage, not a
 * sale. Any other is marked, so the screen offers to restore its settings and
 * history or to start it afresh: it could have spent the time with somebody
 * else. One that came back through another connection with the same ids is
 * moved onto that one as it is marked.
 *
 * `seen` is what answered, which a listing of last-known devices (a refused
 * account's) is not: only a device that answered comes back by itself.
 */
async function markReturned(
    installedAppId: string,
    accountId: string,
    connection: string,
    listed: readonly string[],
    seen: readonly string[],
    refused: boolean
): Promise<void> {
    if (listed.length === 0) return;
    const sharing = refused ? [] : handover.connectionsSharingIds(connection);
    const back = await prisma.placeDevice.findMany({
        where: {
            installedAppId,
            externalId: { in: [...listed] },
            goneAt: { not: null },
            OR: [
                { accountId },
                ...(sharing.length > 0 ? [{ account: { connection: { in: sharing } } }] : [])
            ]
        },
        orderBy: { goneAt: "desc" },
        select: { id: true, accountId: true, externalId: true, goneAt: true, returnedAt: true }
    });
    const taken = new Set(
        (
            await prisma.placeDevice.findMany({
                where: {
                    accountId,
                    goneAt: null,
                    externalId: { in: back.map((row) => row.externalId) }
                },
                select: { externalId: true }
            })
        ).map((row) => row.externalId)
    );
    const now = new Date();
    const answered = new Set(seen);
    const restored: string[] = [];
    for (const row of back) {
        // Already here as a device of its own (started afresh): nothing to offer.
        if (taken.has(row.externalId)) continue;
        if (
            row.accountId === accountId &&
            row.goneAt &&
            answered.has(row.externalId) &&
            absence.returnsAlone(row.goneAt, now.getTime())
        ) {
            const returned = await prisma.placeDevice
                .updateMany({
                    where: { id: row.id, goneAt: { not: null } },
                    data: { goneAt: null, returnedAt: null }
                })
                .catch(() => ({ count: 0 }));
            if (returned.count > 0) {
                taken.add(row.externalId);
                restored.push(row.id);
            }
            continue;
        }
        if (row.returnedAt) continue;
        const marked = await prisma.placeDevice
            .updateMany({
                where: { id: row.id, returnedAt: null },
                data: { returnedAt: now, accountId }
            })
            .catch(() => ({ count: 0 }));
        if (marked.count > 0) taken.add(row.externalId);
    }
    if (restored.length > 0)
        live.announceDevices(installedAppId, await getDevices(installedAppId, restored), []);
}

/** `restore` or `forget` a gone device, as a screen asked; anything else is
 *  refused before either runs. */
export async function settleGoneDevice(
    installedAppId: string,
    id: string,
    choice: string
): Promise<void> {
    if (choice === "restore") await restoreDevice(installedAppId, id);
    else if (choice === "forget") await forgetDevice(installedAppId, id);
    else throw new HomeError("That device is not here");
}

/** A device that came back, made this house's again: everything it had - name,
 *  room, automations, shares, history - is in force once more. */
export async function restoreDevice(installedAppId: string, id: string): Promise<kinds.DeviceView> {
    const { count } = await prisma.placeDevice.updateMany({
        where: { id, installedAppId, goneAt: { not: null }, returnedAt: { not: null } },
        data: { goneAt: null, returnedAt: null }
    });
    if (count === 0) throw new HomeError("That device is not here");
    const device = await getDevice(installedAppId, id);
    live.announceDevices(installedAppId, [device], []);
    return device;
}

/**
 * A gone device removed for good, with its history and whatever was lent of it.
 * If it had come back, the next read lists it as a new device with nothing of
 * the old one's. Only a gone device: one that is here goes with its connection.
 */
export async function forgetDevice(installedAppId: string, id: string): Promise<void> {
    const row = await prisma.placeDevice.findFirst({
        where: { id, installedAppId, goneAt: { not: null } },
        select: { id: true }
    });
    if (!row) throw new HomeError("That device is not here");
    // The shares are addressed by kind and id rather than by foreign key, so
    // nothing drops them on the device's behalf.
    await dropGrantsFor("place.device", row.id);
    await dropFavoritesOf("device", row.id);
    await prisma.placeDevice.deleteMany({ where: { id: row.id, goneAt: { not: null } } });
    live.announceDevices(installedAppId, [], [row.id]);
}

/**
 * An account's own log, written down as ours.
 *
 * `createMany` with `skipDuplicates` rather than a read-then-write: the unique key
 * on (device, their id) is what decides, so two syncs racing each other write the
 * same history once and neither has to hold a lock to be sure.
 */
async function ingestHistory(
    accountId: string,
    entries: readonly DeviceHistoryEntry[]
): Promise<NewPress[]> {
    if (entries.length === 0) return [];
    const devices = await prisma.placeDevice.findMany({
        where: { accountId },
        select: { id: true, externalId: true, kind: true, goneAt: true }
    });
    const byExternal = new Map(devices.map((device) => [device.externalId, device.id]));
    // A gone device starts nothing until somebody says it is theirs again.
    const remotes = new Set(
        devices
            .filter((device) => device.kind === "remote" && !device.goneAt)
            .map((device) => device.id)
    );

    const rows = entries.flatMap((entry) => {
        const deviceId = byExternal.get(entry.deviceExternalId);
        if (!deviceId) return [];
        return [
            {
                deviceId,
                externalId: entry.externalId,
                action: entry.action,
                actor: entry.actor,
                via: entry.via,
                outcome: entry.outcome,
                note: entry.note,
                at: entry.at
            }
        ];
    });
    if (rows.length === 0) return [];
    const fresh = Date.now() - PRESS_FRESH_MS;
    const asked = rows.filter(
        (row) =>
            remotes.has(row.deviceId) &&
            parsePressWord(row.action) !== null &&
            row.at.getTime() >= fresh
    );
    const known = asked.length
        ? await prisma.placeDeviceEvent.findMany({
              where: {
                  OR: asked.map((row) => ({ deviceId: row.deviceId, externalId: row.externalId }))
              },
              select: { deviceId: true, externalId: true }
          })
        : [];
    await prisma.placeDeviceEvent.createMany({ data: rows, skipDuplicates: true });
    const had = new Set(known.map((row) => `${row.deviceId}|${row.externalId}`));
    return asked
        .filter((row) => !had.has(`${row.deviceId}|${row.externalId}`))
        .sort((a, b) => a.at.getTime() - b.at.getTime())
        .map((row) => ({
            deviceId: row.deviceId,
            key: row.externalId,
            word: row.action,
            at: row.at
        }));
}

/** A press written to the history for the first time, for the automations. */
export interface NewPress {
    readonly deviceId: string;
    /** The entry's own id: the same press read again carries the same one. */
    readonly key: string;
    readonly word: string;
    readonly at: Date;
}

/**
 * What has happened, newest first.
 *
 * One device or all of them, because both are questions people ask: "what has
 * this door done today" and "what has happened at this place while I was away".
 */
export async function listDeviceEvents(
    installedAppId: string,
    query: {
        deviceId?: string | null;
        /** The only doors the reader may be told about, when that is narrower
         *  than the place. Narrowed in the query rather than after it: a limit
         *  applied first would answer a visitor with somebody else's rows
         *  filtered away and nothing of their own left. */
        deviceIds?: readonly string[] | null;
        placeId?: string | null;
        limit?: number;
    }
): Promise<kinds.DeviceEventView[]> {
    const rows = await prisma.placeDeviceEvent.findMany({
        where: {
            device: {
                installedAppId,
                ...(query.deviceId ? { id: query.deviceId } : {}),
                ...(query.deviceIds ? { id: { in: [...query.deviceIds] } } : {}),
                // Unplaced devices belong to this list for the same reason they
                // belong to the one above: they are on the screen, so what they
                // did has to be readable from it.
                ...(query.placeId ? { OR: [{ placeId: query.placeId }, { placeId: null }] } : {})
            }
        },
        orderBy: { at: "desc" },
        take: Math.max(1, Math.min(500, query.limit ?? 100)),
        select: {
            id: true,
            deviceId: true,
            action: true,
            actor: true,
            via: true,
            outcome: true,
            note: true,
            at: true,
            device: { select: { name: true } }
        }
    });
    return rows.map((row) => ({
        id: row.id,
        deviceId: row.deviceId,
        deviceName: row.device.name,
        action: row.action,
        actor: row.actor ?? "",
        via: row.via,
        outcome: row.outcome,
        note: row.note ?? "",
        at: row.at.toISOString()
    }));
}

/**
 * When a device was used over the last month, as bare timestamps.
 *
 * Bucketed into days by the screen rather than here, and that is deliberate: a
 * day starts at midnight where the reader is, the window spans a daylight-saving
 * change twice a year, and the server is the one party to this that does not know
 * which zone to ask about. The list is bounded and small - a month of a busy
 * office door is a few hundred entries - so sending the times costs less than
 * plumbing a timezone down to a query.
 */
export async function deviceUsage(
    installedAppId: string,
    deviceId: string,
    days = kinds.USAGE_DAYS
): Promise<number[]> {
    await requireDevice(installedAppId, deviceId);
    const from = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const rows = await prisma.placeDeviceEvent.findMany({
        where: { deviceId, outcome: "ok", action: { in: USED_ACTIONS }, at: { gte: from } },
        orderBy: { at: "asc" },
        take: USAGE_CEILING,
        select: { at: true }
    });
    return rows.map((row) => row.at.getTime());
}
