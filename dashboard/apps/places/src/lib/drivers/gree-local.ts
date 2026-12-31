/**
 * Gree air conditioners on the same network, as devices - the units the Gree+
 * app drives, and the many sold under other names with the same Wi-Fi module.
 *
 * Local, like Home Assistant's `gree` integration and from the same library's
 * protocol (`integrations/gree-api.ts`): no account needed, nothing that stops
 * working when Gree's servers do. A Gree+ account may be added as a fallback
 * (`integrations/gree-cloud.ts`): used only for a unit that does not answer on
 * the network, and for the key of one that was paired again in the Gree+ app.
 *
 * One connection is the units it found. Left without an address it looks for
 * them: a broadcast, and a datagram to every address on this server's own
 * subnet, which is the half that works from inside a container (see
 * `gree-udp.ts`). Given an address it asks that one. Every unit found is bound
 * there and then, and its key - which is what lets anything on the network
 * drive it - is stored with the connection, encrypted like every other
 * credential.
 *
 * A unit that moves to a new address (its lease ran out) is looked for again by
 * its MAC, at most every few minutes, and the new address is kept through
 * `renew` so the key is never asked for twice.
 *
 * Server-only.
 */

import { z } from "zod";
import { HomeError } from "../home-error";
import * as gree from "../integrations/gree-api";
import * as cloud from "../integrations/gree-cloud";
import { GREE_BROADCAST } from "../integrations/gree-udp";
import { forbiddenAddress } from "../integrations/lan-address";
import { subnetTargets, unitAddressOf } from "../integrations/lan-unit";
import {
    CLIMATE_FANS,
    CLIMATE_HORIZONTAL,
    CLIMATE_RANGES,
    CLIMATE_VERTICAL,
    type ClimateCommand,
    type ClimateFan,
    type ClimateMode,
    climateCommandOf,
    type ClimateOption,
    type ClimateSettings,
    type DeviceAction
} from "../device-kinds";
import {
    DriverError,
    type Credentials,
    type DeviceDriver,
    type DeviceSnapshot,
    type DeviceWrite
} from "./contract";
import { asOne, byGroup, positionsBy } from "./write-batch";

export const GREE_LOCAL = "gree-local";

// --- what the columns mean (greeclimate `device.py`) ----------------------------

/** `Mode`: Auto 0, Cool 1, Dry 2, Fan 3, Heat 4. */
const MODES: readonly ClimateMode[] = ["auto", "cool", "dry", "fan", "heat"];
/** `FanSpeed`: Auto 0 to High 5, in our order already. */
const FANS: readonly ClimateFan[] = CLIMATE_FANS;

/** `TEMP_MIN`/`TEMP_MAX` and their Fahrenheit twins.
 *
 *  Louvre positions are numbered as gree-remote documents them and as Home
 *  Assistant's GreeClimate component names them: `SwUpDn` 7 sweeps the lowest
 *  part and 11 the highest (greeclimate's enum names run the other way). A
 *  word's index in its list is the number, on both axes. */
const RANGE = CLIMATE_RANGES;
/** What `TemSen` is offset by on firmware before 4. */
const SENSOR_OFFSET = 40;

/** `generate_temperature_record`: a Fahrenheit value as the Celsius the unit
 *  stores and the bit that says which of two Fahrenheit values it was. */
export function fahrenheitRecord(f: number): { temSet: number; temRec: number } {
    const celsius = ((f - 32) * 5) / 9;
    const temSet = Math.round(celsius);
    return { temSet, temRec: celsius - temSet > 0 ? 1 : 0 };
}

/** `_convert_to_units` for Fahrenheit: the value in the table whose record is
 *  this one, preferring the one whose bit matches. */
export function fahrenheitOf(temSet: number, temRec: number): number | null {
    const candidates: number[] = [];
    for (let f = -76; f <= 140; f += 1) {
        const record = fahrenheitRecord(f);
        if (record.temSet === temSet) {
            if (record.temRec === temRec) return f;
            candidates.push(f);
        }
    }
    return candidates[0] ?? null;
}

/** The extras that are one column read as on or off. `Quiet` is on at 2, and
 *  sleep is written to `SlpMod` as well, both as greeclimate does. */
const OPTION_COLUMNS: Readonly<Record<Exclude<ClimateOption, "swing">, string>> = {
    turbo: "Tur",
    quiet: "Quiet",
    eco: "SvSt",
    light: "Lig",
    xfan: "Blo",
    health: "Health",
    sleep: "SwhSlp",
    frost: "StHt",
    air: "Air",
    fahrenheit: "TemUn"
};

function numberOf(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The firmware's major version from `hid` (`...V3.31.bin`). */
function firmwareOf(status: gree.GreeStatus): string | null {
    const hid = typeof status.hid === "string" ? status.hid : "";
    return /V([\d.]+)\.bin$/.exec(hid)?.[1] ?? null;
}

/**
 * The room's temperature, or null when the unit has no sensor reading.
 *
 * `current_temperature`: firmware 4 reports it as is, earlier firmware with 40
 * added, and 0 means no reading. A reading under 40 can only be the plain kind,
 * which is how the library tells firmware 4 apart when `hid` does not say.
 * The library falls back to the target when there is no reading; that would be
 * a room drawn at exactly the temperature asked for, so here it is left out.
 */
export function greeCurrent(status: gree.GreeStatus, unit: "C" | "F"): number | null {
    const sensor = numberOf(status.TemSen);
    if (sensor === null) return null;
    const major = Number((firmwareOf(status) ?? "").split(".")[0]);
    const plain = major === 4 || (sensor > 0 && sensor < SENSOR_OFFSET);
    if (!plain && sensor === 0) return null;
    const celsius = plain ? sensor : sensor - SENSOR_OFFSET;
    return unit === "F" ? fahrenheitOf(celsius, numberOf(status.TemRec) ?? 0) : celsius;
}

/** Vertical swing: 1 and 7-11 are the swinging positions, 2-6 fixed ones. */
function swinging(value: number): boolean {
    return value === 1 || (value >= 7 && value <= 11);
}

/** A unit's columns, as Places' settings. */
export function greeSettings(status: gree.GreeStatus): ClimateSettings {
    const unit = numberOf(status.TemUn) === 1 ? "F" : "C";
    const set = numberOf(status.SetTem);
    const target =
        set === null ? null : unit === "F" ? fahrenheitOf(set, numberOf(status.TemRec) ?? 0) : set;
    const mode = numberOf(status.Mod);
    const fan = numberOf(status.WdSpd);
    // Only what the unit answered with a number: a column it does not have
    // comes back empty or not at all, and is not offered.
    const options: ClimateSettings["options"] = {};
    const vertical = numberOf(status.SwUpDn);
    if (vertical !== null) options.swing = swinging(vertical);
    for (const [option, column] of Object.entries(OPTION_COLUMNS)) {
        const value = numberOf(status[column]);
        if (value !== null) options[option as ClimateOption] = value !== 0;
    }
    const horizontal = numberOf(status.SwingLfRig);
    const swings: NonNullable<ClimateSettings["swings"]> = {};
    if (vertical !== null) swings.vertical = CLIMATE_VERTICAL[vertical] ?? null;
    if (horizontal !== null) swings.horizontal = CLIMATE_HORIZONTAL[horizontal] ?? null;
    return {
        mode: mode === null ? null : (MODES[mode] ?? null),
        modes: ["cool", "heat", "dry", "fan", "auto"],
        target,
        min: RANGE[unit].min,
        max: RANGE[unit].max,
        step: 1,
        unit,
        fan: fan === null ? null : (FANS[fan] ?? null),
        fans: [...FANS],
        options,
        swings,
        batch: true
    };
}

/** A speed, with turbo and quiet dropped: either would override it. */
function fanValues(fan: ClimateFan): Record<string, number> {
    return { WdSpd: FANS.indexOf(fan), Tur: 0, Quiet: 0 };
}

/** A target with its unit and record bit. */
function targetValues(value: number, unit: "C" | "F"): Record<string, number> {
    const range = RANGE[unit];
    const target = Math.round(value);
    if (target < range.min || target > range.max)
        throw new HomeError("That temperature is not one this device accepts");
    if (unit === "C") return { SetTem: target, TemUn: 0, TemRec: 0 };
    const record = fahrenheitRecord(target);
    return { SetTem: record.temSet, TemUn: 1, TemRec: record.temRec };
}

/**
 * What to send for one action, in the unit's own columns.
 *
 * A target goes with the unit and the record bit, as `push_state_update` sends
 * it, so a unit set to Fahrenheit lands on the value that was asked for rather
 * than its Celsius neighbor.
 */
export function greeValues(
    action: DeviceAction,
    command: ClimateCommand | undefined,
    unit: "C" | "F"
): Record<string, number> {
    if (action === "turn-on") return { Pow: 1 };
    if (action === "turn-off") return { Pow: 0 };
    if (!command || command.action !== action) throw new HomeError("Say what to set it to");
    switch (command.action) {
        case "set-mode":
            return {
                Mod: MODES.indexOf(command.mode),
                ...(command.target === undefined ? {} : targetValues(command.target, unit)),
                ...(command.fan === undefined ? {} : fanValues(command.fan))
            };
        case "set-fan":
            return fanValues(command.fan);
        case "set-temperature":
            return targetValues(command.target, unit);
        case "set-swing": {
            const words: readonly string[] =
                command.axis === "vertical" ? CLIMATE_VERTICAL : CLIMATE_HORIZONTAL;
            const value = words.indexOf(command.position);
            if (value < 0)
                throw new HomeError("That wind direction is not one this device has");
            return { [command.axis === "vertical" ? "SwUpDn" : "SwingLfRig"]: value };
        }
        case "set-option": {
            const on = command.on ? 1 : 0;
            switch (command.option) {
                case "swing":
                    return { SwUpDn: on };
                // Turbo and quiet are each a fan speed of their own: one
                // replaces the other.
                case "turbo":
                    return command.on ? { Tur: 1, Quiet: 0 } : { Tur: 0 };
                // `quiet.setter`: 2 is on.
                case "quiet":
                    return command.on ? { Quiet: 2, Tur: 0 } : { Quiet: 0 };
                case "sleep":
                    return { SwhSlp: on, SlpMod: on };
                default:
                    return { [OPTION_COLUMNS[command.option]]: on };
            }
        }
    }
    throw new HomeError("That device cannot be told to do that");
}

/** One unit, as a row. */
export function greeSnapshot(unit: gree.GreeUnit, status: gree.GreeStatus | null): DeviceSnapshot {
    const name = unit.name || `Gree ${unit.mac.slice(-4)}`;
    if (!status) {
        return {
            externalId: unit.mac,
            kind: "climate",
            name,
            model: unit.model || null,
            firmware: null,
            state: "unknown",
            doorState: "none",
            batteryPercent: null,
            batteryCritical: false,
            online: false
        };
    }
    const settings = greeSettings(status);
    const current = greeCurrent(status, settings.unit);
    return {
        externalId: unit.mac,
        kind: "climate",
        name,
        model: unit.model || null,
        firmware: firmwareOf(status),
        state: numberOf(status.Pow) === 1 ? "on" : "off",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online: true,
        value: current === null ? null : String(current),
        unit: current === null ? null : `°${settings.unit}`,
        climate: settings
    };
}

// --- where the units are ------------------------------------------------------

const unitsSchema = z.array(gree.greeUnitSchema).max(64);

/** The units a connection is bound to. */
function unitsOf(credentials: Credentials): gree.GreeUnit[] {
    let raw: unknown;
    try {
        raw = JSON.parse(credentials.units ?? "");
    } catch {
        raw = null;
    }
    const parsed = unitsSchema.safeParse(raw);
    if (!parsed.success || parsed.data.length === 0) {
        throw new DriverError(
            "Polaris is not paired with these air conditioners any more. Connect them again.",
            "unauthorized"
        );
    }
    return parsed.data;
}

/** Where a scan for units is sent when nobody typed an address: the broadcast,
 *  and every address on this server's own network and on every network it
 *  holds a leg on. */
async function scanTargets(): Promise<string[]> {
    return [GREE_BROADCAST, ...(await subnetTargets())];
}

/** Units that stopped answering at their address, found again by MAC. Kept per
 *  process and handed to the account through `renew`. */
const moved = new Map<string, string>();
/** When each connection last went looking, so a unit that is simply off is not
 *  looked for on every sync. */
const looked = new Map<string, number>();
const LOOK_AGAIN_MS = 5 * 60 * 1000;

/** Units that answered the scan but not their stored key - reset, or paired
 *  again in the Gree+ app - bound again and kept with the new key, so the
 *  connection does not have to be removed and added once more. */
const rekeyed = new Map<string, Pick<gree.GreeUnit, "key" | "cipher">>();

function located(unit: gree.GreeUnit): gree.GreeUnit {
    const address = moved.get(unit.mac);
    const key = rekeyed.get(unit.mac);
    return { ...unit, ...(address ? { address } : {}), ...(key ?? {}) };
}

/** Look for units that are not where they were, at most every few minutes. */
async function relocate(units: readonly gree.GreeUnit[]): Promise<gree.GreeFound[]> {
    const key = units
        .map((unit) => unit.mac)
        .sort()
        .join(",");
    const now = Date.now();
    if (now - (looked.get(key) ?? 0) < LOOK_AGAIN_MS) return [];
    looked.set(key, now);
    const found = await gree.scanGree(await scanTargets());
    for (const unit of units) {
        const seen = found.find((entry) => entry.mac === unit.mac);
        if (seen && seen.address !== unit.address && !forbiddenAddress(seen.address)) {
            moved.set(unit.mac, seen.address);
        }
    }
    return found;
}

/** Bind again a unit the scan found that still would not answer with its key. */
async function rebind(unit: gree.GreeUnit, found: readonly gree.GreeFound[]): Promise<boolean> {
    const seen = found.find((entry) => entry.mac === unit.mac);
    if (!seen || forbiddenAddress(seen.address)) return false;
    const bound = await gree.bindGree(seen).catch(() => null);
    if (!bound || bound.key === located(unit).key) return false;
    rekeyed.set(unit.mac, { key: bound.key, cipher: bound.cipher });
    return true;
}

// --- the Gree+ account, as the fallback ---------------------------------------

/** The account typed on the connection, or null when there is none. */
function accountOf(credentials: Credentials): cloud.GreeAccount | null {
    const email = credentials.cloudEmail?.trim() ?? "";
    const password = credentials.cloudPassword ?? "";
    if (!email || !password) return null;
    const region = credentials.cloudRegion ?? "";
    return {
        email,
        password,
        region: Object.hasOwn(cloud.GREE_REGIONS, region) ? (region as cloud.GreeRegion) : "europe"
    };
}

/** One unit through the account: the session and the unit as it lists it. */
async function cloudUnit(account: cloud.GreeAccount, mac: string) {
    const session = await cloud.greeSession(account);
    const listed = session.units.find((one) => one.mac.toLowerCase() === mac.toLowerCase());
    if (!listed) throw new DriverError("The air conditioner did not answer.", "unreachable");
    return { session, listed };
}

/** Read a silent unit through the cloud, keeping the key the account lists:
 *  it is the one the unit answers to on the network as well. */
async function cloudRead(
    account: cloud.GreeAccount,
    unit: gree.GreeUnit
): Promise<gree.GreeStatus | null> {
    try {
        const { session, listed } = await cloudUnit(account, unit.mac);
        if (listed.key !== located(unit).key)
            rekeyed.set(unit.mac, { key: listed.key, cipher: located(unit).cipher });
        const answer = await cloud.greeCloudRequest(
            account,
            session,
            listed,
            { t: "status", mac: listed.mac, cols: [...gree.STATUS_COLUMNS] },
            "dat"
        );
        return gree.greeStatusOf(answer);
    } catch (caught) {
        if (caught instanceof DriverError) return null;
        throw caught;
    }
}

/** Run one request on the network, and through the account when the unit does
 *  not answer there. */
async function withFallback<T>(
    credentials: Credentials,
    unit: gree.GreeUnit,
    local: () => Promise<T>,
    viaCloud: (request: (inner: Record<string, unknown>, expect: string) => Promise<Record<string, unknown>>) => Promise<T>
): Promise<T> {
    const account = accountOf(credentials);
    try {
        if (!unit.address) throw new DriverError("The air conditioner did not answer.", "unreachable");
        return await local();
    } catch (caught) {
        if (!account || !(caught instanceof DriverError) || caught.kind !== "unreachable")
            throw caught;
        const { session, listed } = await cloudUnit(account, unit.mac);
        return viaCloud((inner, expect) =>
            cloud.greeCloudRequest(account, session, listed, { ...inner, mac: listed.mac }, expect)
        );
    }
}

async function unitOf(credentials: Credentials, mac: string): Promise<gree.GreeUnit> {
    const unit = unitsOf(credentials).find((entry) => entry.mac === mac);
    if (!unit) throw new HomeError("That device is not here");
    return located(unit);
}

/** A unit's MAC as Gree spells it (`aabbcc112233`) in everybody else's way. */
function macWords(mac: string): string {
    return mac.toUpperCase().match(/../g)!.join(":");
}

/** The units a scan finds, with nothing bound and no key asked for. */
async function scanned(): Promise<gree.GreeFound[]> {
    return (await gree.scanGree(await scanTargets())).filter(
        (unit) => !forbiddenAddress(unit.address)
    );
}

/** One unit's writes as one status write: columns merged, the last value of
 *  each winning. A write that says nothing the unit takes fails alone. */
async function greeSend(
    credentials: Credentials,
    mac: string,
    writes: readonly DeviceWrite[]
): Promise<PromiseSettledResult<void>[]> {
    const unit = await unitOf(credentials, mac);
    // The unit the target is in is the unit's own, read now: a remote switched
    // to Fahrenheit since the last sync changes what 24 means.
    const needsUnit = writes.some((write) => {
        const asked = climateCommandOf(write.command);
        return (
            write.action === "set-temperature" ||
            (asked?.action === "set-mode" && asked.target !== undefined)
        );
    });
    const unitOfMeasure = needsUnit
        ? await withFallback(
              credentials,
              unit,
              async () => (await gree.readGree(unit, ["TemUn"])).TemUn,
              async (request) =>
                  gree.greeStatusOf(await request({ t: "status", cols: ["TemUn"] }, "dat"))?.TemUn
          )
        : 0;
    const results = new Array<PromiseSettledResult<void>>(writes.length);
    const carried: number[] = [];
    let values: Record<string, number> = {};
    writes.forEach((write, index) => {
        try {
            const made = greeValues(
                write.action,
                climateCommandOf(write.command),
                numberOf(unitOfMeasure) === 1 ? "F" : "C"
            );
            values = { ...values, ...made };
            carried.push(index);
        } catch (reason) {
            results[index] = { status: "rejected", reason };
        }
    });
    if (carried.length === 0) return results;
    const answered = await asOne(carried.length, () =>
        withFallback(
            credentials,
            unit,
            () => gree.commandGree(unit, values),
            async (request) => {
                const opt = Object.keys(values);
                const p = opt.map((column) => values[column]);
                const answer = await request({ t: "cmd", opt, p }, "res");
                if (answer.r !== undefined && answer.r !== 200)
                    throw new DriverError("The air conditioner refused that.", "refused");
            }
        )
    );
    carried.forEach((index, at) => (results[index] = answered[at]!));
    return results;
}

export const greeLocalDriver: DeviceDriver = {
    connection: GREE_LOCAL,
    polledBecause:
        "Gree's LAN protocol only answers requests; it has no notification.",

    /** The units on the network, as the scan Home Assistant's integration
     *  sends finds them: each answers with its MAC and its name. */
    async discover() {
        return (await scanned()).map((unit) => ({
            name: unit.name || `Gree ${unit.mac.slice(-4).toUpperCase()}`,
            // Most units answer "gree" here, which says nothing the make does not.
            model: unit.model.toLowerCase() === "gree" ? "" : unit.model,
            mac: macWords(unit.mac),
            address: unit.address
        }));
    },

    /** Where a unit is, by its MAC: the scan answer says so. */
    async locate(mac) {
        const wanted = mac.toLowerCase().replace(/[^0-9a-f]/g, "");
        return (await scanned()).find((unit) => unit.mac === wanted)?.address ?? null;
    },

    /**
     * Find the units - at the address typed, or on the network - and bind to
     * each. What is stored is the units and their keys, not what was typed.
     */
    async verify(credentials) {
        const typed = credentials.host?.trim() ?? "";
        const account = accountOf(credentials);
        // Signed in first, so a wrong password is said before anything else.
        const listed = account ? (await cloud.greeSession(account)).units : [];
        const targets = typed ? [await unitAddressOf(typed)] : await scanTargets();
        const found = (await gree.scanGree(targets)).filter(
            (unit) => !forbiddenAddress(unit.address)
        );
        if (found.length === 0 && listed.length === 0) {
            throw new DriverError(
                typed
                    ? "No Gree air conditioner answered at that address. Check it is switched on at the wall and on the same network as Polaris."
                    : "No Gree air conditioner answered on this network. Type the unit's IP or MAC address instead: the Gree+ app shows its MAC.",
                "unreachable"
            );
        }
        const units: gree.GreeUnit[] = [];
        for (const unit of found) {
            const bound = await gree.bindGree(unit);
            if (!bound) continue;
            units.push({
                mac: unit.mac,
                address: unit.address,
                key: bound.key,
                cipher: bound.cipher,
                name: unit.name.slice(0, 120),
                model: unit.model.slice(0, 120)
            });
        }
        // Units the account lists and the network did not show: paired with the
        // account's key, and followed here once they answer.
        for (const one of typed ? [] : listed) {
            const mac = one.mac.toLowerCase();
            if (!/^[0-9a-f]{12}$/.test(mac) || units.some((unit) => unit.mac === mac)) continue;
            units.push({
                mac,
                address: found.find((unit) => unit.mac === mac)?.address ?? "",
                key: one.key,
                cipher: "v1",
                name: one.name.slice(0, 120),
                model: ""
            });
        }
        if (units.length === 0) {
            throw new DriverError(
                "The air conditioner answered but would not pair. Switch it off at the wall for a minute and try again.",
                "refused"
            );
        }
        return {
            host: typed,
            units: JSON.stringify(units),
            ...(account
                ? {
                      cloudEmail: account.email,
                      cloudPassword: account.password,
                      cloudRegion: account.region
                  }
                : {})
        };
    },

    async list(credentials) {
        const units = unitsOf(credentials);
        const read = async (unit: gree.GreeUnit) => {
            if (!located(unit).address) return null;
            try {
                return await gree.readGree(located(unit));
            } catch (caught) {
                if (caught instanceof DriverError) return null;
                throw caught;
            }
        };
        let statuses = await Promise.all(units.map(read));
        const lost = units.filter((_, index) => statuses[index] === null);
        if (lost.length > 0) {
            const before = lost.map((unit) => located(unit).address);
            const found = await relocate(units);
            if (lost.some((unit, index) => located(unit).address !== before[index])) {
                statuses = await Promise.all(
                    units.map((unit, index) => statuses[index] ?? read(unit))
                );
            }
            // Found where it is and still silent: its key changed (a reset).
            const silent = units.filter((_, index) => statuses[index] === null);
            const again = await Promise.all(silent.map((unit) => rebind(unit, found)));
            if (again.some(Boolean)) {
                statuses = await Promise.all(
                    units.map((unit, index) => statuses[index] ?? read(unit))
                );
            }
            const account = accountOf(credentials);
            if (account) {
                statuses = await Promise.all(
                    units.map(async (unit, index) => statuses[index] ?? cloudRead(account, unit))
                );
            }
        }
        return units.map((unit, index) => greeSnapshot(unit, statuses[index] ?? null));
    },

    batching: {
        async send(credentials, writes) {
            return byGroup(
                writes,
                positionsBy(writes, (write) => write.device.externalId),
                (members) => greeSend(credentials, members[0]!.device.externalId, members)
            );
        }
    },

    async act(credentials, device, action, command) {
        const [result] = await greeSend(credentials, device.externalId, [
            { device, action, command }
        ]);
        if (result!.status === "rejected") throw result!.reason;
    },

    /** Keep a unit's new address once it has been found there. */
    async renew(credentials) {
        let units: gree.GreeUnit[];
        try {
            units = unitsOf(credentials);
        } catch {
            return null;
        }
        if (
            !units.some((unit) => {
                const now = located(unit);
                return now.address !== unit.address || now.key !== unit.key;
            })
        )
            return null;
        return { ...credentials, units: JSON.stringify(units.map(located)) };
    }
};
