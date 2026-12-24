/**
 * The way back to this Polaris when its domain stops answering. While the domain
 * works a tab remembers who the instance is and where else it answers, the same
 * record the apps keep; when it stops, each other address is challenged and only a
 * proven one, or a local one that could not be asked, is offered.
 *
 * Nothing is sent to an unproven address but a nonce. A proven one is gone to by
 * itself under the rules in `lib/address-failover` (and back again once the domain
 * answers); anything else is the reader's click. Chrome asks the reader before a
 * page on the public domain may reach their network at all (Local Network Access),
 * so while that question is open the LAN name is asked only from a click.
 * An address served with the local CA's certificate is never asked at all:
 * once a reader has clicked through that certificate, Chrome lets a fetch to it run
 * and then marks the page that made it "Not secure" for mixed content with
 * certificate errors - every page of the public domain, for the rest of the visit
 * (Chromium tracks such subresources per page, crbug.com/634171,
 * https://codereview.chromium.org/2226523002). Such an address is
 * offered unproven instead, and the one this Polaris names under its own domain with
 * a public certificate (`lib/lan-hostname.ts`) is the one asked.
 *
 * Sign-in carries over to a proven address only: while the domain answers, the tab
 * holds one single-use ticket per other address (`lib/instance-handoff`), and moving
 * posts it there, where it is exchanged for a session of that address. With no
 * ticket (a phone that restored the tab, say) a proven address is still gone to by
 * itself, as a plain visit to the same page; an unproven one is the front door.
 * The tickets stay in `sessionStorage`: they are bearer credentials, and only the
 * tab that was given them may hold them. Whatever a screen hands over (`window.polarisCarry`)
 * rides in the URL fragment, which never reaches a server.
 * `public/offline.html` makes the same offer by the same rules, in a script of its
 * own, since no bundle can be counted on while the domain is down;
 * `test/app/offline-page.test.ts` holds the two together.
 */

import {
    learnInstance,
    readInstance,
    readOrigin,
    RELEARN_MS,
    verifyAlternate,
    type InstanceRecord
} from "@polaris/core/instance-fallback";

/** Also read by `public/offline.html`, which has no access to anything else. */
export const INSTANCE_KEY = "polaris.instance";

const LOCAL_CHALLENGE_MS = 3_000;
const LOCAL_HOST =
    /(\.local|^10\.\d+\.\d+\.\d+|^192\.168\.\d+\.\d+|^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/;
/** The name `lib/lan-hostname.ts` gives the LAN address under the operator's own
 *  domain: local to the reader, but on a public certificate. */
const LAN_NAME = /^lan-\d{1,3}(-\d{1,3}){3}\./;

/** An address to offer, and whether it proved it is this Polaris. */
export interface LocalOffer {
    readonly origin: string;
    readonly proven: boolean;
}

interface Stored {
    readonly record: unknown;
    readonly at: number;
}

function read(): { record: InstanceRecord; at: number } | null {
    try {
        const raw = window.localStorage.getItem(INSTANCE_KEY) ?? "null";
        const stored = JSON.parse(raw) as Stored | null;
        const record = readInstance(stored?.record);
        return record && typeof stored?.at === "number" ? { record, at: stored.at } : null;
    } catch {
        return null;
    }
}

/** Learns the instance over this address, which is the one the reader trusts. */
export async function rememberInstance(): Promise<void> {
    const held = read();
    if (held && Date.now() - held.at < RELEARN_MS) return;
    const record = await learnInstance(window.location.origin);
    if (!record) return;
    try {
        window.localStorage.setItem(INSTANCE_KEY, JSON.stringify({ record, at: Date.now() }));
    } catch {
        // Without room to remember it, there is simply no offer later.
    }
}

/** An address on the reader's own network, by either kind of name. */
export function isLocalOrigin(origin: string): boolean {
    const host = new URL(origin).hostname;
    return LOCAL_HOST.test(host) || LAN_NAME.test(host);
}

/** An address whose certificate only the local CA vouches for: never fetched from a
 *  page, since a click-through on it taints the page that asks. */
export function onLocalCertificate(origin: string): boolean {
    return LOCAL_HOST.test(new URL(origin).hostname);
}

/**
 * Where the offer leads. The address the reader is on can itself be a credential,
 * so it goes only to a proven address; any other gets its front door.
 */
export function offerHref({ origin, proven }: LocalOffer): string {
    return proven ? `${origin}${window.location.pathname}${window.location.search}` : origin;
}

/**
 * The address to offer, or null. Only an address on a public certificate is asked;
 * a local-certificate one is offered as it stands, its front door only, for the
 * reader to open and decide. An address that answered with another key never is.
 * A LAN name the reader's resolver refuses (a router's DNS rebinding protection drops
 * public names that resolve to private addresses) simply does not answer, and the
 * local-certificate address is offered in its place.
 */
export async function findLocalAddress(
    options: { readonly ask?: boolean; readonly timeoutMs?: number } = {}
): Promise<LocalOffer | null> {
    const held = read();
    if (!held) return null;
    const others = held.record.addresses.filter((origin) => origin !== window.location.origin);
    // `ask: false` while the browser would put a permission prompt in front of the
    // reader for it (`localNetworkAccess`): that is asked from a click, never on its own.
    const asked = options.ask === false ? [] : others.filter((origin) => !onLocalCertificate(origin));
    const verdicts = await Promise.all(
        asked.map(async (origin) => ({
            origin,
            verdict: await verifyAlternate(origin, held.record, undefined, options.timeoutMs ?? LOCAL_CHALLENGE_MS)
        }))
    );
    const proven =
        verdicts.find(({ origin, verdict }) => verdict.kind === "same" && isLocalOrigin(origin)) ??
        verdicts.find(({ verdict }) => verdict.kind === "same");
    if (proven) return { origin: proven.origin, proven: true };
    const unasked = others.find(onLocalCertificate);
    return unasked ? { origin: unasked, proven: false } : null;
}

/** Whether this Polaris names its LAN address on a public certificate - the one
 *  address a page on the domain can prove, and so move to by itself. */
export function hasLanName(): boolean {
    const held = read();
    return !!held?.record.addresses.some(
        (origin) => origin !== window.location.origin && isLocalOrigin(origin) && !onLocalCertificate(origin)
    );
}

/**
 * Whether this device can use the instance's LAN name (`lan-<ip>.<base>`), asked
 * from the device itself while the domain answers: the name resolves only through
 * public DNS, and a router's DNS rebinding protection drops public names that
 * resolve to private addresses, which is the one thing that keeps a plain browser
 * from moving on its own when the domain drops.
 *
 * - `none`: this Polaris publishes no LAN name (no deploy domain or wildcard yet).
 * - `works`: the name answered as this same Polaris, proven by its key.
 * - `blocked`: it did not; `host`, `ip` and `base` are what the reader types into
 *   the router (a rebinding exception for `base`, or a local record `host` -> `ip`).
 */
export type LanNameCheck =
    | { readonly kind: "none" }
    | { readonly kind: "works"; readonly host: string }
    | { readonly kind: "blocked"; readonly host: string; readonly ip: string; readonly base: string };

/** `lan-192-168-1-2.example.com` -> its address and the domain under it, or null. */
export function lanNameParts(host: string): { readonly ip: string; readonly base: string } | null {
    const match = /^lan-(\d{1,3})-(\d{1,3})-(\d{1,3})-(\d{1,3})\.(.+)$/.exec(host.toLowerCase());
    if (!match) return null;
    const octets = match.slice(1, 5).map(Number);
    if (octets.some((octet) => octet > 255)) return null;
    return { ip: octets.join("."), base: match[5]! };
}

export async function checkLanName(): Promise<LanNameCheck> {
    await rememberInstance();
    const held = read();
    const origin = held?.record.addresses.find((address) => {
        try {
            const url = new URL(address);
            return url.protocol === "https:" && lanNameParts(url.hostname) !== null;
        } catch {
            return false;
        }
    });
    if (!held || !origin) return { kind: "none" };
    const host = new URL(origin).hostname;
    const verdict = await verifyAlternate(origin, held.record, undefined, LOCAL_CHALLENGE_MS).catch(() => null);
    if (verdict?.kind === "same") return { kind: "works", host };
    return { kind: "blocked", host, ...lanNameParts(host)! };
}

/**
 * Whether `origin` answers as this same Polaris, proven by its key. Asked by a tab
 * a move brought to the local address, of the address it came from, to know when
 * to go back. Never throws.
 */
export async function answersAsThisPolaris(origin: string): Promise<boolean> {
    const held = read();
    if (!held) return false;
    const verdict = await verifyAlternate(origin, held.record, undefined, LOCAL_CHALLENGE_MS).catch(() => null);
    return verdict?.kind === "same";
}

/** Where a tab a move brought here keeps the address it came from. Per tab. */
export const MOVED_KEY = "polaris.movedFrom";
/** The fragment part naming that address: never sent to any server. */
const MOVED_PART = "polaris-moved=";

function toBase64Url(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(encoded: string): string {
    const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

/** The fragment a move ends with: where it came from, then what the screen hands
 *  over (`takeCarry`, already `#polaris-carry=...`). */
export function moveFragment(from: string, carry: string): string {
    const moved = `#${MOVED_PART}${toBase64Url(from)}`;
    return carry ? `${moved}&${carry.slice(1)}` : moved;
}

/**
 * The address a move brought this tab from, while it is one of this Polaris's own
 * addresses and not this one; otherwise null. Read by the banner to say where the
 * reader is and to take them back once that address answers again.
 */
export function movedFrom(): string | null {
    try {
        const from = readOrigin(window.sessionStorage.getItem(MOVED_KEY));
        const record = read()?.record;
        if (!from || from === window.location.origin) return null;
        // Before the record is learned on this address, the arrival is believed:
        // nothing is sent anywhere until `answersAsThisPolaris` proves it.
        return !record || record.addresses.includes(from) ? from : null;
    } catch {
        return null;
    }
}

/** The reader chose to stay: this tab no longer goes back by itself. */
export function stayHere(): void {
    try {
        window.sessionStorage.removeItem(MOVED_KEY);
    } catch {
        // Nothing kept, nothing to forget.
    }
}

/** Where the tab keeps the tickets it was given. Per tab, never `localStorage`. */
export const HANDOFF_KEY = "polaris.handoff";
/** Where a carried hand-over waits on the new address until its screen takes it. */
export const CARRY_KEY = "polaris.carry";
/** The fragment that carries it: never sent to any server. */
export const CARRY_FRAGMENT = "#polaris-carry=";
const HANDOFF_PATH = "/api/instance/handoff";
const REDEEM_PATH = "/api/instance/handoff/redeem";
/** Fresh tickets this often while the domain answers (`HANDOFF_REFRESH_MS`). */
const HANDOFF_REFRESH_MS = 20 * 60_000;

/** What a screen may hand to the same screen on the new address. */
export interface PolarisCarry {
    take(): unknown;
    give(data: unknown): unknown;
}

/**
 * What the desktop app asks the page before it moves an open window to the
 * proven local address: whether nothing would be lost, and what the screen hands
 * over (already encoded as `CARRY_FRAGMENT...`). The app owns the move and the
 * ticket; the page only answers.
 */
export interface PolarisMoveCheck {
    safe(): boolean;
    carry(): Promise<string>;
}

declare global {
    interface Window {
        polarisCarry?: PolarisCarry;
        polarisMoveCheck?: PolarisMoveCheck;
    }
}

interface HeldTickets {
    readonly at: number;
    readonly tickets: Record<string, { ticket: string; expiresAt: number }>;
}

function heldTickets(): HeldTickets | null {
    try {
        const held = JSON.parse(window.sessionStorage.getItem(HANDOFF_KEY) ?? "null") as HeldTickets | null;
        return held && typeof held.at === "number" && held.tickets ? held : null;
    } catch {
        return null;
    }
}

/** The ticket this tab holds for `origin`, while still in date. */
export function heldTicket(origin: string, now: number = Date.now()): string | null {
    const one = heldTickets()?.tickets[origin];
    return one && typeof one.ticket === "string" && one.expiresAt > now ? one.ticket : null;
}

/**
 * Ask for tickets while the domain answers: only when the instance has other
 * addresses, at most every `HANDOFF_REFRESH_MS`. An older Polaris answers 404 and
 * there is simply no ticket. Never throws.
 */
export async function refreshHandoff(): Promise<void> {
    const held = heldTickets();
    if (held && Date.now() - held.at < HANDOFF_REFRESH_MS) return;
    const record = read()?.record;
    if (!record || !record.addresses.some((origin) => origin !== window.location.origin)) return;
    try {
        const answer = await fetch(HANDOFF_PATH, {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: "{}"
        });
        if (!answer.ok) return;
        const body = (await answer.json()) as { tickets?: HeldTickets["tickets"] };
        if (!body.tickets || typeof body.tickets !== "object") return;
        window.sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ at: Date.now(), tickets: body.tickets }));
    } catch {
        // No ticket: the move, if it comes, is the front door.
    }
}

/** What the screen on this page hands over, encoded for the fragment, or "". */
async function takeCarry(): Promise<string> {
    try {
        const data = await window.polarisCarry?.take();
        if (data === undefined || data === null) return "";
        const bytes = new TextEncoder().encode(JSON.stringify(data));
        let binary = "";
        for (const byte of bytes) binary += String.fromCharCode(byte);
        return CARRY_FRAGMENT + btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    } catch {
        return "";
    }
}

/** Answer the desktop app's questions before it moves this window (`PolarisMoveCheck`). */
export function answerMoveCheck(safe: () => boolean): void {
    window.polarisMoveCheck = { safe, carry: takeCarry };
}

/**
 * Move this tab to `offer`. A proven address with a ticket gets the ticket, posted
 * (never in a URL), and the reader arrives signed in on the same page. A proven
 * one without a ticket is a plain visit to that page; anything else gets
 * `offerHref`. Only ever called with an offer `findLocalAddress` made.
 */
export async function moveTo(offer: LocalOffer): Promise<void> {
    const ticket = offer.proven ? heldTicket(offer.origin) : null;
    if (!ticket) {
        // Only a proven address is told where the tab came from; the front door is not.
        window.location.assign(
            offer.proven ? `${offerHref(offer)}${moveFragment(window.location.origin, "")}` : offerHref(offer)
        );
        return;
    }
    const form = document.createElement("form");
    form.method = "POST";
    form.action = `${offer.origin}${REDEEM_PATH}${moveFragment(window.location.origin, await takeCarry())}`;
    form.style.display = "none";
    const fields: readonly (readonly [string, string])[] = [
        ["ticket", ticket],
        ["to", `${window.location.pathname}${window.location.search}`]
    ];
    for (const [name, value] of fields) {
        const field = document.createElement("input");
        field.type = "hidden";
        field.name = name;
        field.value = value;
        form.append(field);
    }
    document.body.append(form);
    form.submit();
}

/**
 * On arrival: take what a move put in the fragment and strip it from the address
 * bar. The address the tab came from is kept for the tab (`MOVED_KEY`) and
 * answered; a hand-over is kept too (`CARRY_KEY`) and given to the screen when one
 * is listening. A screen that registers later reads `CARRY_KEY` itself.
 * The fragment is `#polaris-carry=<data>` (the desktop app's move), or
 * `#polaris-moved=<origin>` optionally followed by `&polaris-carry=<data>`.
 */
export function receiveCarry(): { readonly movedFrom: string | null } {
    const hash = window.location.hash;
    if (!hash.startsWith(CARRY_FRAGMENT) && !hash.startsWith(`#${MOVED_PART}`)) return { movedFrom: null };
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
    let from: string | null = null;
    for (const part of hash.slice(1).split("&")) {
        if (part.startsWith(MOVED_PART)) from = keepMovedFrom(part.slice(MOVED_PART.length));
        else if (part.startsWith(CARRY_FRAGMENT.slice(1))) giveCarry(part.slice(CARRY_FRAGMENT.length - 1));
    }
    return { movedFrom: from };
}

function keepMovedFrom(encoded: string): string | null {
    try {
        const from = readOrigin(fromBase64Url(encoded));
        if (!from || from === window.location.origin) return null;
        window.sessionStorage.setItem(MOVED_KEY, from);
        return from;
    } catch {
        return null;
    }
}

function giveCarry(encoded: string): void {
    try {
        const data: unknown = JSON.parse(fromBase64Url(encoded));
        if (window.polarisCarry) {
            void window.polarisCarry.give(data);
            return;
        }
        window.sessionStorage.setItem(CARRY_KEY, JSON.stringify(data));
    } catch {
        // A hand-over that does not read is dropped, never half-applied.
    }
}
