/**
 * What Polaris needs from a DNS host to keep its records there: list the domains an
 * account serves and read, add, change and remove their records.
 *
 * Every driver speaks in the same terms, whatever its API does: names are whole and
 * lower case with no trailing dot, a TXT value is the text itself, a target is a
 * hostname. Turning those into what each host expects is the driver's whole job.
 */

/** What a DNS host said when it refused a request, or that it could not be reached:
 *  sentences about the request, safe to show whoever made it. */
export class DnsHostError extends Error {
    /** The HTTP status it answered with, when it answered at all. */
    readonly status: number | null;

    constructor(message: string, status: number | null = null) {
        super(message);
        this.name = "DnsHostError";
        this.status = status;
    }
}

export interface SrvValue {
    readonly priority: number;
    readonly weight: number;
    readonly port: number;
    readonly target: string;
}

/** A record's fields, without the id the host keeps it under. */
export interface DnsFields {
    readonly type: string;
    readonly name: string;
    /** The value in one line; for SRV, `priority weight port target`. */
    readonly content: string;
    /** Seconds. */
    readonly ttl: number;
    /** MX only. */
    readonly priority: number | null;
    /** Free text beside the record, where the host keeps any. */
    readonly comment: string | null;
}

export interface DnsEntry extends DnsFields {
    readonly id: string;
}

/** A domain as its host knows it: `ref` is what the host's API calls it by. */
export interface HostZone {
    readonly ref: string;
    readonly name: string;
}

export interface DnsDriver {
    zones(): Promise<HostZone[]>;
    /** Records of the zone; a filter only saves reading, callers narrow again. */
    records(zone: HostZone, filter?: { name?: string; type?: string }): Promise<DnsEntry[]>;
    create(zone: HostZone, fields: DnsFields): Promise<DnsEntry>;
    update(zone: HostZone, current: DnsEntry, fields: DnsFields): Promise<DnsEntry>;
    remove(zone: HostZone, current: DnsEntry): Promise<void>;
}

/** The shortest time to live every host here accepts, and what "automatic" becomes. */
export const DEFAULT_TTL = 300;

export function plainHost(value: string): string {
    return value.trim().toLowerCase().replace(/\.$/, "");
}

/** `www` for `www.example.com`, and `apex` for the domain itself. */
export function relativeName(name: string, zone: string, apex: string): string {
    return name === zone ? apex : name.slice(0, -(zone.length + 1));
}

/** The whole name of what a host calls `www`, `@` or nothing at all. */
export function wholeName(name: string, zone: string): string {
    const plain = plainHost(name);
    if (plain === "" || plain === "@" || plain === zone) return zone;
    return plain.endsWith(`.${zone}`) ? plain : `${plain}.${zone}`;
}

export function parseSrv(content: string): SrvValue {
    const [priority, weight, port, target] = content.trim().split(/\s+/);
    return {
        priority: Number(priority) || 0,
        weight: Number(weight) || 0,
        port: Number(port) || 0,
        target: plainHost(target ?? "")
    };
}

export function srvContent(value: SrvValue): string {
    return `${value.priority} ${value.weight} ${value.port} ${plainHost(value.target)}`;
}

/** Text as a zone file holds it: quoted, in pieces of at most 255 bytes. */
export function quoteTxt(text: string): string {
    const bytes = Buffer.from(text, "utf8");
    const pieces: string[] = [];
    for (let at = 0; at < Math.max(bytes.length, 1); at += 255) {
        // Latin-1 keeps one character per byte, so a piece never splits an escape;
        // anything outside ASCII is written as the three digits a zone file takes.
        const piece = bytes
            .subarray(at, at + 255)
            .toString("latin1")
            .replace(/["\\]/g, "\\$&")
            .replace(/[^\x20-\x7e]/g, (one) => `\\${String(one.charCodeAt(0)).padStart(3, "0")}`);
        pieces.push(`"${piece}"`);
    }
    return pieces.join(" ");
}

/** The text of a TXT value, whether the host quoted it or not. */
export function unquoteTxt(value: string): string {
    const trimmed = value.trim();
    if (!trimmed.startsWith('"')) return trimmed;
    const pieces = [...trimmed.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1] ?? "");
    if (pieces.length === 0) return trimmed;
    const latin = pieces
        .join("")
        .replace(/\\(\d{3}|[^\d])/g, (_, code: string) =>
            code.length === 3 ? String.fromCharCode(Number(code)) : code
        );
    return [...latin].some((one) => one.charCodeAt(0) > 255)
        ? latin
        : Buffer.from(latin, "latin1").toString("utf8");
}

/** Types whose value is another hostname. */
export const NAMES_A_HOST: ReadonlySet<string> = new Set(["CNAME", "NS", "PTR", "ALIAS"]);

/** The value as a zone file writes it, which is what record-set APIs take. */
export function toWire(fields: Pick<DnsFields, "type" | "content" | "priority">): string {
    if (NAMES_A_HOST.has(fields.type)) return `${plainHost(fields.content)}.`;
    if (fields.type === "MX") return `${fields.priority ?? 10} ${plainHost(fields.content)}.`;
    if (fields.type === "SRV") return `${srvContent(parseSrv(fields.content))}.`;
    if (fields.type === "TXT") return quoteTxt(fields.content);
    return fields.content.trim();
}

export function fromWire(type: string, value: string): Pick<DnsFields, "content" | "priority"> {
    if (NAMES_A_HOST.has(type)) return { content: plainHost(value), priority: null };
    if (type === "MX") {
        const [priority, target] = value.trim().split(/\s+/);
        return { content: plainHost(target ?? ""), priority: Number(priority) || 0 };
    }
    if (type === "SRV") return { content: srvContent(parseSrv(value)), priority: null };
    if (type === "TXT") return { content: unquoteTxt(value), priority: null };
    return { content: value.trim(), priority: null };
}

const TIMEOUT_MS = 20_000;

/** One request to a host's API. `said` finds its own words in an error body. */
export async function askHost(
    host: string,
    url: string,
    init: { method?: string; headers: Record<string, string>; body?: string },
    said: (body: string) => string | null
): Promise<string> {
    let response: Response;
    try {
        response = await fetch(url, {
            ...init,
            cache: "no-store",
            // Every address here is the host's own API; a redirect would carry the key on.
            redirect: "error",
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
    } catch {
        throw new DnsHostError(`${host} could not be reached`);
    }
    const body = await response.text().catch(() => "");
    if (response.ok) return body;
    const reason = said(body)?.trim().slice(0, 300);
    throw new DnsHostError(
        reason ? `${host}: ${reason}` : `${host} refused the request (HTTP ${response.status})`,
        response.status
    );
}

/** A JSON answer, or the host's name on the error when it is not one. */
export function readJson(host: string, body: string): unknown {
    try {
        return body.trim() ? JSON.parse(body) : null;
    } catch {
        throw new DnsHostError(`${host} answered with something unexpected`);
    }
}
