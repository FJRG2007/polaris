/**
 * What an inform says once decrypted, and what Polaris answers. Pure.
 *
 * A device's payload is never trusted: it goes through `informSchema`, which
 * keeps only the fields read here, caps every string and list, and drops the
 * rest. A field that is missing or of the wrong shape reads as unknown rather
 * than failing the whole inform, except `mac`, which must equal the header's.
 *
 * Replies carry a `_type`: `noop` with the next `interval`, `setparam` with a
 * `mgmt_cfg` (flat `key=value` lines), `cmd` with a `cmd`, or a bare `reboot` /
 * `setdefault`. `mgmt_cfg` hands an adopting device its own authkey and switches
 * it to AES-GCM; a device takes the authkey only while it still holds the
 * factory key, so the first one it receives is the one it keeps.
 */

import { z } from "zod";

const MAC = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const CFG_VERSION = /^[0-9a-f]{16}$/;

/** Text from a device, with control characters taken out and a length cap. */
const deviceText = (max: number) =>
    z
        .unknown()
        .transform((value) =>
            typeof value === "string"
                ? value
                      .replace(/\p{Cc}/gu, "")
                      .trim()
                      .slice(0, max)
                : ""
        )
        .catch("");

const count = z
    .unknown()
    .transform((value) =>
        typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null
    )
    .catch(null);

const vapSchema = z
    .object({
        essid: deviceText(32),
        radio: deviceText(8),
        sta_table: z.array(z.unknown()).max(4096).catch([])
    })
    .catch({ essid: "", radio: "", sta_table: [] });

/** One client on a Wi-Fi network, as the access point reports it; only what is read here. */
const stationSchema = z.object({
    mac: z
        .string()
        .transform((value) => value.trim().toLowerCase())
        .refine((value) => MAC.test(value)),
    hostname: deviceText(64),
    ip: z
        .unknown()
        .transform((value) => (typeof value === "string" && IPV4.test(value) ? value : null))
        .catch(null),
    signal: z
        .unknown()
        .transform((value) =>
            typeof value === "number" && Number.isFinite(value) && value < 0 && value >= -127
                ? Math.round(value)
                : null
        )
        .catch(null),
    tx_bytes: count,
    rx_bytes: count
});

export type BandName = "2.4" | "5" | "6";

/** A radio's name in a controller's words (`ng`, `na`, `6e`) as the band it sends on. */
export function bandOf(radio: string): BandName | null {
    if (radio === "ng") return "2.4";
    if (radio === "na") return "5";
    if (radio === "6e") return "6";
    return null;
}

/** A client of one access point, from its latest inform. */
export interface Station {
    readonly mac: string;
    readonly name: string;
    readonly ip: string | null;
    readonly ssid: string;
    readonly band: BandName | null;
    /** dBm, negative; null when the access point did not say. */
    readonly signal: number | null;
    /** Everything the client sent and received on this access point, null when not reported. */
    readonly bytes: number | null;
}

/** Most clients one access point reports: past it the rest are dropped. */
export const MAX_STATIONS = 1024;

export const informSchema = z.object({
    mac: z
        .string()
        .transform((value) => value.trim().toLowerCase())
        .refine((value) => MAC.test(value)),
    model: deviceText(32),
    model_display: deviceText(64),
    version: deviceText(64),
    hostname: deviceText(64),
    ip: z
        .unknown()
        .transform((value) => (typeof value === "string" && IPV4.test(value) ? value : null))
        .catch(null),
    uptime: count,
    cfgversion: deviceText(64),
    default: z.boolean().catch(false).default(false),
    vap_table: z.array(vapSchema).max(64).catch([]).default([])
});
export type Inform = z.infer<typeof informSchema>;

/** What the screen shows about a device, from its latest inform. */
export interface DeviceReading {
    readonly mac: string;
    readonly model: string;
    readonly name: string;
    readonly ip: string | null;
    readonly version: string;
    readonly uptime: number | null;
    readonly clients: number;
    readonly ssids: readonly string[];
    readonly stations: readonly Station[];
    /** Milliseconds since the epoch. */
    readonly seenAt: number;
}

export function readingOf(inform: Inform, seenAt: number): DeviceReading {
    const ssids = [
        ...new Set(inform.vap_table.map((vap) => vap.essid).filter((one) => one !== ""))
    ];
    const stations = inform.vap_table.flatMap((vap) =>
        vap.sta_table.flatMap((raw) => {
            const one = stationSchema.safeParse(raw);
            if (!one.success) return [];
            const sent = one.data.tx_bytes;
            const received = one.data.rx_bytes;
            return [
                {
                    mac: one.data.mac,
                    name: one.data.hostname,
                    ip: one.data.ip,
                    ssid: vap.essid,
                    band: bandOf(vap.radio),
                    signal: one.data.signal,
                    bytes: sent === null && received === null ? null : (sent ?? 0) + (received ?? 0)
                }
            ];
        })
    );
    return {
        mac: inform.mac,
        model: inform.model_display || inform.model,
        name: inform.hostname,
        ip: inform.ip,
        version: inform.version,
        uptime: inform.uptime,
        clients: inform.vap_table.reduce((sum, vap) => sum + vap.sta_table.length, 0),
        ssids,
        stations: stations.slice(0, MAX_STATIONS),
        seenAt
    };
}

/** A fresh configuration version, in the shape controllers hand out. */
export function isCfgVersion(value: string): boolean {
    return CFG_VERSION.test(value);
}

export interface ManagementConfig {
    readonly authKey: string;
    readonly cfgVersion: string;
    readonly informUrl: string;
}

/**
 * The management section an adopting device is handed. Every value is checked
 * here against its own shape: a line break in one would add a key.
 */
export function managementConfig(config: ManagementConfig): string {
    if (!/^[0-9a-f]{32}$/.test(config.authKey)) throw new Error("bad key");
    if (!CFG_VERSION.test(config.cfgVersion)) throw new Error("bad cfgversion");
    if (!/^http:\/\/[0-9.]+(:\d{1,5})?\/inform$/.test(config.informUrl))
        throw new Error("bad inform url");
    return [
        `cfgversion=${config.cfgVersion}`,
        `authkey=${config.authKey}`,
        "use_aes_gcm=true",
        `inform_url=${config.informUrl}`,
        "led_enabled=true",
        ""
    ].join("\n");
}

/** How often an adopted device informs, in seconds. */
export const INFORM_INTERVAL = 10;

export type DeviceCommand = "locate" | "unlocate" | "reboot" | "forget";

export type Reply =
    | { readonly _type: "noop"; readonly interval: number; readonly server_time_in_utc: string }
    | { readonly _type: "setparam"; readonly mgmt_cfg: string; readonly server_time_in_utc: string }
    | {
          readonly _type: "cmd";
          readonly cmd: "set-locate" | "unset-locate";
          readonly server_time_in_utc: string;
      }
    | { readonly _type: "reboot" | "setdefault"; readonly server_time_in_utc: string };

export function noop(now: number): Reply {
    return { _type: "noop", interval: INFORM_INTERVAL, server_time_in_utc: String(now) };
}

export function setManagement(config: ManagementConfig, now: number): Reply {
    return {
        _type: "setparam",
        mgmt_cfg: managementConfig(config),
        server_time_in_utc: String(now)
    };
}

export function commandReply(command: DeviceCommand, now: number): Reply {
    const server_time_in_utc = String(now);
    if (command === "locate") return { _type: "cmd", cmd: "set-locate", server_time_in_utc };
    if (command === "unlocate") return { _type: "cmd", cmd: "unset-locate", server_time_in_utc };
    if (command === "reboot") return { _type: "reboot", server_time_in_utc };
    return { _type: "setdefault", server_time_in_utc };
}

/** The address a device informs at: plain HTTP on port 80, which the edge already serves. */
export function informUrlFor(lanAddress: string): string {
    if (!IPV4.test(lanAddress)) throw new Error("bad address");
    return `http://${lanAddress}:80/inform`;
}
