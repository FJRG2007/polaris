/**
 * DLNA / UPnP media renderers: finding them and telling them what to play.
 *
 * A renderer announces itself over SSDP with the address of a device description;
 * the description names the control URLs of its AVTransport (play, pause, seek,
 * stop) and RenderingControl (volume, mute) services, and each is driven with
 * small SOAP posts. Everything in here that does not touch a socket is pure so
 * the parsing and the messages can be asserted.
 */

import { XMLParser } from "fast-xml-parser";

export const SSDP_ADDRESS = "239.255.255.250";
export const SSDP_PORT = 1900;
export const RENDERER_TYPE = "urn:schemas-upnp-org:device:MediaRenderer:1";
export const AV_TRANSPORT = "urn:schemas-upnp-org:service:AVTransport:1";
export const RENDERING_CONTROL = "urn:schemas-upnp-org:service:RenderingControl:1";

/** The search datagram: asked of the multicast group or of one address. */
export function searchMessage(target = RENDERER_TYPE, host = `${SSDP_ADDRESS}:${SSDP_PORT}`): string {
    return [
        "M-SEARCH * HTTP/1.1",
        `HOST: ${host}`,
        'MAN: "ssdp:discover"',
        "MX: 2",
        `ST: ${target}`,
        "USER-AGENT: Polaris/1.0 UPnP/1.1",
        "",
        ""
    ].join("\r\n");
}

/** Where an SSDP answer says the description is, or null for anything else. */
export function locationOfAnswer(datagram: string): string | null {
    const lines = datagram.split(/\r?\n/);
    if (!/^HTTP\/1\.1 200/i.test(lines[0] ?? "") && !/^NOTIFY /i.test(lines[0] ?? "")) return null;
    for (const line of lines) {
        const match = /^location:\s*(\S+)/i.exec(line);
        if (match?.[1] && /^https?:\/\//i.test(match[1])) return match[1];
    }
    return null;
}

export interface Renderer {
    readonly name: string;
    readonly model: string;
    readonly manufacturer: string;
    readonly udn: string;
    /** Absolute control URLs. Volume is null on a renderer without the service. */
    readonly transportUrl: string;
    readonly volumeUrl: string | null;
}

const parser = new XMLParser({ removeNSPrefix: true, ignoreAttributes: true });

function list<T>(value: T | readonly T[] | undefined): T[] {
    return value === undefined ? [] : Array.isArray(value) ? [...value] : [value as T];
}

function absolute(base: string, path: unknown): string | null {
    if (typeof path !== "string" || !path) return null;
    try {
        return new URL(path, base).toString();
    } catch {
        return null;
    }
}

type Node = Record<string, unknown>;

/** A renderer from its device description, or null when it has no AVTransport. */
export function rendererFromDescription(xml: string, location: string): Renderer | null {
    let doc: { root?: { device?: Node; URLBase?: string } };
    try {
        doc = parser.parse(xml) as typeof doc;
    } catch {
        return null;
    }
    const device = doc.root?.device;
    if (!device) return null;
    const base = typeof doc.root?.URLBase === "string" && doc.root.URLBase ? doc.root.URLBase : location;
    const services: Node[] = [];
    const walk = (node: Node): void => {
        const own = node.serviceList as { service?: Node | Node[] } | undefined;
        services.push(...list<Node>(own?.service));
        const children = node.deviceList as { device?: Node | Node[] } | undefined;
        for (const child of list<Node>(children?.device)) walk(child);
    };
    walk(device);
    const control = (type: string): string | null => {
        const found = services.find((service) => service.serviceType === type);
        return found ? absolute(base, found.controlURL) : null;
    };
    const transportUrl = control(AV_TRANSPORT);
    if (!transportUrl) return null;
    const text = (value: unknown): string =>
        typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
    return {
        name: text(device.friendlyName) || text(device.modelName) || "Renderer",
        model: text(device.modelName),
        manufacturer: text(device.manufacturer),
        udn: text(device.UDN),
        transportUrl,
        volumeUrl: control(RENDERING_CONTROL)
    };
}

const escapeXml = (value: string): string =>
    value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");

/** The DIDL-Lite description a renderer wants beside the address. */
export function didl(url: string, title: string, mime: string): string {
    const klass = mime.startsWith("audio/")
        ? "object.item.audioItem.musicTrack"
        : mime.startsWith("image/")
          ? "object.item.imageItem.photo"
          : "object.item.videoItem";
    return (
        '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">' +
        `<item id="0" parentID="-1" restricted="1"><dc:title>${escapeXml(title)}</dc:title><upnp:class>${klass}</upnp:class>` +
        `<res protocolInfo="http-get:*:${escapeXml(mime)}:*">${escapeXml(url)}</res></item></DIDL-Lite>`
    );
}

/** One SOAP call's body. Argument values are escaped here, once. */
export function soapBody(
    service: string,
    action: string,
    args: ReadonlyArray<readonly [string, string]>
): string {
    const inner = args.map(([name, value]) => `<${name}>${escapeXml(value)}</${name}>`).join("");
    return (
        '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
        `<s:Body><u:${action} xmlns:u="${service}">${inner}</u:${action}></s:Body></s:Envelope>`
    );
}

/** `H:MM:SS` as UPnP writes positions. */
export function clock(totalSeconds: number): string {
    const whole = Math.max(0, Math.round(totalSeconds));
    const pad = (n: number): string => String(n).padStart(2, "0");
    return `${Math.floor(whole / 3600)}:${pad(Math.floor(whole / 60) % 60)}:${pad(whole % 60)}`;
}

/** Seconds out of `H:MM:SS(.mmm)`, or null for NOT_IMPLEMENTED and the like. */
export function seconds(value: string | undefined): number | null {
    const match = /^(\d+):(\d{2}):(\d{2})/.exec(value ?? "");
    return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
}

/** The fields of a SOAP response, by name. */
export function soapFields(xml: string): Record<string, string> {
    try {
        const doc = parser.parse(xml) as { Envelope?: { Body?: Record<string, Node> } };
        const response = Object.values(doc.Envelope?.Body ?? {})[0] ?? {};
        return Object.fromEntries(Object.entries(response).map(([key, value]) => [key, String(value)]));
    } catch {
        return {};
    }
}

export type TransportState = "playing" | "paused" | "stopped" | "buffering" | "unknown";

export function transportState(value: string | undefined): TransportState {
    switch (value) {
        case "PLAYING":
            return "playing";
        case "PAUSED_PLAYBACK":
        case "PAUSED_RECORDING":
            return "paused";
        case "STOPPED":
        case "NO_MEDIA_PRESENT":
            return "stopped";
        case "TRANSITIONING":
            return "buffering";
        default:
            return "unknown";
    }
}

type Args = ReadonlyArray<readonly [string, string]>;

async function call(url: string, service: string, action: string, args: Args): Promise<Record<string, string>> {
    const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": 'text/xml; charset="utf-8"', soapaction: `"${service}#${action}"` },
        body: soapBody(service, action, args),
        signal: AbortSignal.timeout(8000)
    });
    const body = await response.text();
    if (!response.ok) throw new Error(`The renderer refused ${action} (HTTP ${response.status})`);
    return soapFields(body);
}

const INSTANCE: readonly [string, string] = ["InstanceID", "0"];
const NOTHING: Record<string, string> = {};

export interface RendererStatus {
    readonly state: TransportState;
    readonly position: number | null;
    readonly duration: number | null;
    readonly volume: number | null;
    readonly muted: boolean | null;
}

export const dlna = {
    async load(target: Renderer, url: string, title: string, mime: string): Promise<void> {
        await call(target.transportUrl, AV_TRANSPORT, "SetAVTransportURI", [
            INSTANCE,
            ["CurrentURI", url],
            ["CurrentURIMetaData", didl(url, title, mime)]
        ]);
        await call(target.transportUrl, AV_TRANSPORT, "Play", [INSTANCE, ["Speed", "1"]]);
    },
    play: (target: Renderer) => call(target.transportUrl, AV_TRANSPORT, "Play", [INSTANCE, ["Speed", "1"]]),
    pause: (target: Renderer) => call(target.transportUrl, AV_TRANSPORT, "Pause", [INSTANCE]),
    stop: (target: Renderer) => call(target.transportUrl, AV_TRANSPORT, "Stop", [INSTANCE]),
    seek: (target: Renderer, to: number) =>
        call(target.transportUrl, AV_TRANSPORT, "Seek", [INSTANCE, ["Unit", "REL_TIME"], ["Target", clock(to)]]),
    async status(target: Renderer): Promise<RendererStatus> {
        const [info, position] = await Promise.all([
            call(target.transportUrl, AV_TRANSPORT, "GetTransportInfo", [INSTANCE]),
            call(target.transportUrl, AV_TRANSPORT, "GetPositionInfo", [INSTANCE]).catch(() => NOTHING)
        ]);
        let volume: number | null = null;
        let muted: boolean | null = null;
        if (target.volumeUrl) {
            const [level, mute] = await Promise.all([
                call(target.volumeUrl, RENDERING_CONTROL, "GetVolume", [INSTANCE, ["Channel", "Master"]]).catch(() => NOTHING),
                call(target.volumeUrl, RENDERING_CONTROL, "GetMute", [INSTANCE, ["Channel", "Master"]]).catch(() => NOTHING)
            ]);
            volume = level.CurrentVolume !== undefined && Number.isFinite(Number(level.CurrentVolume)) ? Number(level.CurrentVolume) : null;
            muted = mute.CurrentMute === undefined ? null : mute.CurrentMute === "1" || mute.CurrentMute === "true";
        }
        return {
            state: transportState(info.CurrentTransportState),
            position: seconds(position.RelTime),
            duration: seconds(position.TrackDuration),
            volume,
            muted
        };
    },
    async volume(target: Renderer, level: number): Promise<void> {
        if (!target.volumeUrl) throw new Error("This renderer has no volume control");
        const value = String(Math.round(Math.min(100, Math.max(0, level))));
        await call(target.volumeUrl, RENDERING_CONTROL, "SetVolume", [INSTANCE, ["Channel", "Master"], ["DesiredVolume", value]]);
    },
    async mute(target: Renderer, muted: boolean): Promise<void> {
        if (!target.volumeUrl) throw new Error("This renderer has no volume control");
        await call(target.volumeUrl, RENDERING_CONTROL, "SetMute", [INSTANCE, ["Channel", "Master"], ["DesiredMute", muted ? "1" : "0"]]);
    }
};
