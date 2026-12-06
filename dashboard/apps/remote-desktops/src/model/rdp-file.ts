/**
 * Windows Remote Desktop connection files (`.rdp`, what mstsc saves) read into
 * computer drafts, so a person who already connects from Windows brings those
 * computers over instead of typing each one again.
 *
 * The format is one setting per line, `name:type:value`, type `s` (text), `i`
 * (number) or `b` (bytes as hex). mstsc writes it as UTF-16LE with a BOM; files
 * written by hand or by other tools are usually UTF-8. Only the address, port
 * and sign-in are carried. What else the file asked for and Polaris does not do
 * is reported, so the screen can say so instead of dropping it silently.
 *
 * `password 51:b:` is the password sealed with Windows DPAPI for one Windows
 * account on one machine: nothing else can open it, so it is never decoded or
 * kept, only noted.
 *
 * Pure and client-safe: the browser previews with it, and the server checks
 * every draft again through the same schema as a single add.
 */

import { computerProblems, normalizeComputer, type ComputerDraft } from "./computers";

/** The largest file read: a real one is under 3 KiB. */
export const RDP_FILE_MAX_BYTES = 64 * 1024;
/** The most files one import takes. */
export const RDP_IMPORT_MAX_FILES = 50;
/** The most lines read from one file; mstsc writes about 50. */
const MAX_LINES = 1000;
const MAX_NAME = 80;

/** Settings the file asked for that a computer here does not carry. */
export const RDP_NOT_CARRIED = ["gateway", "remoteApp", "startProgram", "drives", "devices"] as const;
export type RdpNotCarried = (typeof RDP_NOT_CARRIED)[number];

/** Why a file gives no computer: an `errors.*` message key. */
export const RDP_PROBLEMS = [
    "fileTooLarge",
    "notRdp",
    "addressMissing",
    "nameRequired",
    "hostRequired",
    "hostInvalid",
    "hostLocal",
    "portInvalid",
    "checkInput"
] as const;
export type RdpProblem = (typeof RDP_PROBLEMS)[number];

export interface RdpEntry {
    readonly fileName: string;
    /** Null when the file could not be read as a connection. */
    readonly draft: ComputerDraft | null;
    /** The `errors.*` key of what keeps it from being imported, or null. */
    readonly problem: RdpProblem | null;
    readonly notCarried: readonly RdpNotCarried[];
    /** The file held a saved password, which is never imported. */
    readonly hadPassword: boolean;
}

/** The key two computers are the same one by: address, port and user. */
export function computerKey(computer: { host: string; port: number | string; username: string }): string {
    return `${String(computer.host).toLowerCase()}|${Number(computer.port)}|${String(computer.username).toLowerCase()}`;
}

/** The file's text, or null when it is not text in an encoding mstsc writes. */
export function decodeRdpText(bytes: Uint8Array): string | null {
    let text: string;
    try {
        if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder("utf-16le", { fatal: true }).decode(bytes.subarray(2));
        else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder("utf-16le", { fatal: true }).decode(swapPairs(bytes.subarray(2)));
        else if (looksUtf16le(bytes)) text = new TextDecoder("utf-16le", { fatal: true }).decode(bytes);
        else text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        return null;
    }
    text = text.replace(/^﻿/, "");
    // A NUL or another control character is a binary file, not a settings file.
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) return null;
    return text;
}

/** UTF-16BE turned into UTF-16LE, so one decoder reads both. */
function swapPairs(bytes: Uint8Array): Uint8Array {
    const swapped = new Uint8Array(bytes.length - (bytes.length % 2));
    for (let index = 0; index + 1 < bytes.length; index += 2) {
        swapped[index] = bytes[index + 1]!;
        swapped[index + 1] = bytes[index]!;
    }
    return swapped;
}

/** UTF-16LE saved without its BOM: ASCII settings leave every odd byte zero. */
function looksUtf16le(bytes: Uint8Array): boolean {
    if (bytes.length < 4 || bytes.length % 2 !== 0) return false;
    const sample = Math.min(bytes.length, 200);
    let zeros = 0;
    for (let index = 1; index < sample; index += 2) if (bytes[index] === 0) zeros += 1;
    return zeros >= (sample / 2) * 0.9;
}

/** Every `name:type:value` line, names lowercased; anything else is skipped. */
export function rdpSettings(text: string): Map<string, string> {
    const settings = new Map<string, string>();
    const lines = text.split(/\r\n|\r|\n/, MAX_LINES);
    for (const line of lines) {
        const match = /^\s*([^:]{1,64}):([sib]):(.*)$/i.exec(line);
        if (!match) continue;
        settings.set(match[1]!.trim().toLowerCase(), match[3]!.trim());
    }
    return settings;
}

/**
 * `full address` as host and port: `pc.office.lan`, `10.0.0.5:3390`,
 * `[2001:db8::1]:3390`, or a bare IPv6 address with no port. An IPv6 host keeps
 * its brackets, the way the RDP client names it.
 */
export function splitAddress(value: string): { host: string; port: string } {
    const address = value.trim();
    const bracketed = /^(\[[^\]]+\])(?::(\d*))?$/.exec(address);
    if (bracketed) return { host: bracketed[1]!, port: bracketed[2] ?? "" };
    if ((address.match(/:/g) ?? []).length > 1) return { host: `[${address}]`, port: "" };
    const colon = address.lastIndexOf(":");
    if (colon > 0) return { host: address.slice(0, colon), port: address.slice(colon + 1) };
    return { host: address, port: "" };
}

/** `DOMAIN\user` as its two parts; `user@domain` stays one user name. `.` is this computer: no domain. */
export function splitUser(username: string, domain: string): { username: string; domain: string } {
    const slash = username.indexOf("\\");
    if (slash < 0) return { username, domain: domain === "." ? "" : domain };
    const prefix = username.slice(0, slash).trim();
    return { username: username.slice(slash + 1).trim(), domain: prefix === "." ? "" : prefix };
}

/** The computer name from the file name: `Office PC.rdp` is "Office PC". */
function nameFrom(fileName: string): string {
    const base = fileName.split(/[\\/]/).pop() ?? "";
    return base.replace(/\.rdp$/i, "").trim().replace(/\s+/g, " ").slice(0, MAX_NAME).trim();
}

function on(settings: Map<string, string>, key: string): boolean {
    const value = settings.get(key);
    return value !== undefined && value !== "" && value !== "0";
}

function filled(settings: Map<string, string>, key: string): boolean {
    return (settings.get(key) ?? "") !== "";
}

/** What the file asked for that this computer will not do. */
function notCarried(settings: Map<string, string>): RdpNotCarried[] {
    const found: RdpNotCarried[] = [];
    // `gatewayusagemethod:i:0` is "do not use one", even with a host left in the file.
    if (filled(settings, "gatewayhostname") && settings.get("gatewayusagemethod") !== "0") found.push("gateway");
    if (on(settings, "remoteapplicationmode") || filled(settings, "remoteapplicationprogram")) found.push("remoteApp");
    if (filled(settings, "alternate shell")) found.push("startProgram");
    if (on(settings, "redirectdrives") || filled(settings, "drivestoredirect")) found.push("drives");
    if (filled(settings, "usbdevicestoredirect") || filled(settings, "devicestoredirect") || filled(settings, "camerastoredirect")) found.push("devices");
    return found;
}

/** One `.rdp` file as a computer draft, or the reason it is not one. */
export function parseRdpFile(bytes: Uint8Array, fileName: string): RdpEntry {
    const refused = (problem: RdpProblem): RdpEntry => ({ fileName, draft: null, problem, notCarried: [], hadPassword: false });
    if (bytes.length > RDP_FILE_MAX_BYTES) return refused("fileTooLarge");
    const text = decodeRdpText(bytes);
    if (text === null) return refused("notRdp");
    const settings = rdpSettings(text);
    if (settings.size === 0) return refused("notRdp");
    const address = settings.get("full address") ?? "";
    if (address === "") return { ...refused("addressMissing"), notCarried: notCarried(settings), hadPassword: filled(settings, "password 51") };
    const { host, port } = splitAddress(address);
    const user = splitUser(settings.get("username") ?? "", settings.get("domain") ?? "");
    const draft = normalizeComputer({
        id: null,
        name: nameFrom(fileName) || host.replace(/^\[|\]$/g, "").slice(0, MAX_NAME),
        protocol: "rdp",
        host,
        port: port || settings.get("server port") || "",
        domain: user.domain,
        username: user.username,
        // Never the file's: `password 51` opens only for the Windows account that saved it.
        password: "",
        forgetPassword: false,
        serverId: null,
        description: ""
    });
    const first = Object.values(computerProblems(draft))[0];
    // A field over its length answers in the schema's own words, not a key: "check it".
    const problem = first === undefined ? null : (RDP_PROBLEMS as readonly string[]).includes(first) ? (first as RdpProblem) : "checkInput";
    return { fileName, draft, problem, notCarried: notCarried(settings), hadPassword: filled(settings, "password 51") };
}
