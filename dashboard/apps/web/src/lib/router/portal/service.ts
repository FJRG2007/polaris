/**
 * The captive portal at work: letting a guest in with a code or a registration,
 * issuing and revoking vouchers, the live sessions, and the sweep that ends what
 * has expired and deletes what has outlived its retention.
 *
 * The router holds only what is in use: a Hotspot user is made when a code is first
 * entered or a guest registers, and removed when it is revoked, expires, or is
 * deleted. Polaris's tables are the record of what was issued.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { legAddress } from "../equipment/legs";
import { storedPlan } from "../equipment/network-service";
import type { RouterNetwork } from "../equipment/networks";
import { createHash, createHmac, randomInt, randomUUID } from "node:crypto";
import type { RouterOs, RosRecord } from "../equipment/routeros";
import { findEquipment, routerOf, storedEquipment } from "../equipment/service";
import { durationSeconds } from "../equipment/firewall-time";
import {
    CODE_ALPHABET,
    normalizeMac,
    takesAccounts,
    takesRegistration,
    takesVouchers,
    voucherBatchSchema,
    type PortalConfig,
    type PortalSubmit
} from "./schema";
import {
    hotspotUser,
    loginRedirect,
    PORTAL_PATH,
    portalNames,
    readSessions,
    SIGN_IN_PATH,
    sharedProfileName,
    signInRecord,
    USER_COMMENT,
    type PortalSession
} from "./hotspot";
import { OWNED_PREFIX } from "../equipment/reconcile";
import { inviteStanding, sessionLimit } from "./invite-rules";
import type { AccountDeps, AccountRow } from "./account-deps";
import {
    GRANT_MS,
    openGrant,
    openState,
    openTicket,
    sealGrant,
    sealState,
    sealTicket,
    TICKET_MS,
    type PortalState,
    type PortalTicket
} from "./tokens";
import {
    redeemable,
    slotVouchers,
    voucherBatch,
    voucherStatus,
    type TimeSlot,
    type VoucherStatus
} from "./vouchers";

export type PortalRefusalCode =
    | "gone"
    | "badCode"
    | "terms"
    | "router"
    | "mode"
    | "account"
    | "limited"
    | "invite";

export class PortalRefusal extends Error {
    constructor(readonly code: PortalRefusalCode) {
        super(code);
    }
}

export interface PortalTarget {
    readonly routerId: string;
    readonly router: RouterOs;
    readonly network: RouterNetwork;
    readonly config: PortalConfig;
    readonly leg: string;
    readonly server: string;
}

/** The network a portal request is about, or null when it is not (or no longer) a portal network. */
export async function portalTarget(
    routerId: string,
    networkId: string
): Promise<PortalTarget | null> {
    try {
        const stored = await findEquipment(routerId);
        if (stored.kind !== "routeros") return null;
        const network = (await storedPlan(routerId)).networks.find((one) => one.id === networkId);
        const leg = network ? legAddress(network) : null;
        if (!network?.portal || !leg) return null;
        return {
            routerId,
            router: routerOf(stored),
            network,
            config: network.portal,
            leg,
            server: portalNames(network.id).server
        };
    } catch {
        return null;
    }
}

/** What a guest sees of the network before they are in. Null when there is no portal there. */
export async function portalView(
    routerId: string,
    networkId: string
): Promise<{ name: string; config: PortalConfig } | null> {
    const target = await portalTarget(routerId, networkId);
    return target ? { name: target.network.name, config: target.config } : null;
}

const PASSWORD_LENGTH = 14;

function password(): string {
    let value = "";
    for (let index = 0; index < PASSWORD_LENGTH; index += 1)
        value += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    return value;
}

async function addUser(router: RouterOs, fields: Record<string, string>): Promise<void> {
    try {
        await router.add("/ip/hotspot/user", fields);
    } catch (error) {
        // Two guests entering one code at once: the second add finds it made.
        const users = await router.list("/ip/hotspot/user");
        if (!users.some((one) => one.name === fields.name)) throw error;
    }
}

const accountDeps = async (deps?: AccountDeps): Promise<AccountDeps> =>
    deps ?? (await import("./account-deps")).realAccountDeps();

/** The device the router reports at the address a request came from, or "". */
async function deviceAt(target: PortalTarget, address: string): Promise<string> {
    if (!address) return "";
    const hosts = await target.router.list("/ip/hotspot/host");
    const host = hosts.find((one) => one.address === address || one["to-address"] === address);
    return normalizeMac(host?.["mac-address"] ?? "");
}

/**
 * Ends the remembered account access of a device, for good: somebody was admitted
 * on it after. Only ever for a MAC the router itself reported.
 */
async function supersede(target: PortalTarget, mac: string, keep: string | null, now: Date) {
    if (!mac) return;
    await prisma.routerPortalGuest.updateMany({
        where: {
            routerId: target.routerId,
            networkId: target.network.id,
            mac,
            userId: { not: null },
            revokedAt: null,
            // A code admits no record of its own, so there is none to keep.
            ...(keep ? { id: { not: keep } } : {})
        },
        data: { revokedAt: now }
    });
}

/** The profile name for a code's device count, made on the router if missing. */
async function sharedProfile(router: RouterOs, devices: number): Promise<string | undefined> {
    if (devices <= 1) return undefined;
    const menu = "/ip/hotspot/user/profile";
    const name = sharedProfileName(devices);
    const has = async () => (await router.list(menu)).some((one) => one.name === name);
    if (await has()) return name;
    try {
        await router.add(menu, { name, "shared-users": String(devices) });
    } catch (error) {
        // Two guests at once: the second add finds it made.
        if (!(await has())) throw error;
    }
    return name;
}

const MEGABYTE = 1024 * 1024;

/**
 * The limits and comment of a code's user. A user made again (after an extended
 * expiry, or a reset router) gets only what is left, and its comment carries what
 * was already counted so the new counters add to it.
 */
function remaining(row: {
    id: string;
    limitMinutes: number | null;
    limitMegabytes: number | null;
    usedSeconds?: number | null;
    usedBytes?: bigint | null;
}) {
    const seconds = row.usedSeconds ?? 0;
    const bytes = Number(row.usedBytes ?? 0);
    const left = (limit: number | null, used: number) =>
        limit === null ? null : Math.max(1, limit - Math.floor(used));
    return {
        limitMinutes: left(row.limitMinutes, seconds / 60),
        limitMegabytes: left(row.limitMegabytes, bytes / MEGABYTE),
        comment: `${USER_COMMENT}v:${row.id}${seconds || bytes ? `:${seconds}:${bytes}` : ""}`
    };
}

export interface UsageRow {
    id: string;
    limitMinutes: number | null;
    limitMegabytes: number | null;
    usedSeconds: number | null;
    usedBytes: bigint | null;
    spentAt: Date | null;
}

/**
 * Keeps what the router counted for these codes, on the record and on `rows`.
 * Usage only grows; a limit seen reached marks the code used up.
 */
export async function recordUsage(
    rows: readonly UsageRow[],
    users: readonly RosRecord[],
    now: Date
): Promise<void> {
    const byId = new Map(rows.map((row) => [row.id, row] as const));
    for (const user of users) {
        const owner = ownerOf(user);
        const row = owner?.kind === "v" ? byId.get(owner.id) : undefined;
        if (!row) continue;
        const [, , baseSeconds, baseBytes] = (user.comment ?? "").slice(USER_COMMENT.length).split(":");
        const before = { seconds: row.usedSeconds ?? 0, bytes: Number(row.usedBytes ?? 0) };
        const seconds = Math.max(
            before.seconds,
            (Number(baseSeconds) || 0) + (durationSeconds(user.uptime) ?? 0)
        );
        const bytes = Math.max(
            before.bytes,
            (Number(baseBytes) || 0) +
                (Number(user["bytes-in"]) || 0) +
                (Number(user["bytes-out"]) || 0)
        );
        if (seconds === before.seconds && bytes === before.bytes) continue;
        const spent =
            (row.limitMinutes !== null && seconds >= row.limitMinutes * 60) ||
            (row.limitMegabytes !== null && bytes >= row.limitMegabytes * MEGABYTE);
        row.usedSeconds = seconds;
        row.usedBytes = BigInt(bytes);
        row.spentAt = row.spentAt ?? (spent ? now : null);
        await prisma.routerPortalVoucher.updateMany({
            where: { id: row.id },
            data: { usedSeconds: row.usedSeconds, usedBytes: row.usedBytes, spentAt: row.spentAt }
        });
    }
}

/** Lets in the guest who entered a valid code: the browser is sent to the Hotspot to log in. */
export async function redeemVoucher(
    input: Extract<PortalSubmit, { action: "voucher" }>,
    now: Date = new Date(),
    address = ""
): Promise<string> {
    const target = await portalTarget(input.r, input.n);
    if (!target) throw new PortalRefusal("gone");
    if (!takesVouchers(target.config)) throw new PortalRefusal("mode");
    const row = await prisma.routerPortalVoucher.findFirst({
        where: { code: input.code, routerId: input.r, networkId: input.n }
    });
    // The same answer for a code that never existed and one that no longer works.
    if (!row || !redeemable(row, now)) throw new PortalRefusal("badCode");
    try {
        const users = await target.router.list("/ip/hotspot/user");
        if (!users.some((one) => one.name === row.code)) {
            const profile = await sharedProfile(target.router, row.devices);
            await addUser(
                target.router,
                hotspotUser({
                    name: row.code,
                    password: "",
                    server: target.server,
                    ...remaining(row),
                    profile
                })
            );
        }
    } catch (error) {
        console.error("polaris: a captive portal code could not be given to the router:", error);
        throw new PortalRefusal("router");
    }
    if (!row.firstUsedAt)
        await prisma.routerPortalVoucher
            .update({ where: { id: row.id }, data: { firstUsedAt: now } })
            .catch(() => undefined);
    await supersede(target, await deviceAt(target, address).catch(() => ""), null, now);
    return loginRedirect(target.network.gateway, { name: row.code, password: "" }, input.dst);
}

/** The terms as accepted: a short fingerprint, so a later change to the text is told apart. */
export function termsHash(terms: string): string {
    return createHash("sha256").update(terms).digest("hex").slice(0, 16);
}

interface Admission {
    readonly name: string;
    readonly contactKind: string;
    readonly contact: string;
    readonly userId: string | null;
    readonly mac: string;
    /** The router itself reported this MAC at the address the guest asked from. */
    readonly macSeen: boolean;
    readonly dst: string;
    /** Where an invitation ends this access; null or absent is the network's own limit. */
    readonly until?: Date | null;
}

/** What the invitation of an account on a network, if any, allows now. */
async function accountStanding(target: PortalTarget, userId: string, now: Date) {
    const invite = await prisma.routerPortalInvite.findUnique({
        where: {
            routerId_networkId_userId: { routerId: target.routerId, networkId: target.network.id, userId }
        }
    });
    return { ...inviteStanding(invite, target.config.access, now), invited: invite !== null };
}

/** The account's standing on a network, refused when it may not get on. */
async function requireStanding(target: PortalTarget, userId: string, now: Date) {
    const standing = await accountStanding(target, userId, now);
    if (!standing.allowed) throw new PortalRefusal("invite");
    return standing;
}

/**
 * Makes the Hotspot user for a guest who is in, keeps the record of who it was,
 * and sends the browser to the Hotspot to log in. A null session length makes
 * a user with no uptime limit and a record with no end.
 */
async function admitGuest(
    target: PortalTarget,
    who: Admission,
    now: Date
): Promise<{ redirect: string; user: { name: string; password: string } }> {
    const id = randomUUID();
    const user = { name: `g-${id.slice(0, 8)}`, password: password() };
    const minutes = sessionLimit(target.config.sessionMinutes, who.until ?? null, now);
    try {
        await addUser(
            target.router,
            hotspotUser({
                ...user,
                server: target.server,
                limitMinutes: minutes,
                limitMegabytes: null,
                comment: `${USER_COMMENT}g:${id}`
            })
        );
    } catch (error) {
        console.error("polaris: a captive portal guest could not be given to the router:", error);
        throw new PortalRefusal("router");
    }
    // Nobody gets in without the record that says who it was: a failed write takes
    // the login back off the router before the error is shown.
    const recorded = prisma.routerPortalGuest.create({
        data: {
            id,
            routerId: target.routerId,
            networkId: target.network.id,
            name: who.name,
            contactKind: who.contactKind,
            contact: who.contact,
            userId: who.userId,
            mac: who.mac,
            macSeen: who.macSeen,
            termsHash: termsHash(target.config.terms),
            acceptedTermsAt: now,
            expiresAt: minutes === null ? null : new Date(now.getTime() + minutes * 60_000)
        }
    });
    try {
        await recorded;
    } catch (error) {
        await dropUser(target.router, target.server, user.name).catch((dropped) =>
            console.error("polaris: a captive portal login could not be taken back off the router:", dropped)
        );
        throw error;
    }
    if (who.macSeen) await supersede(target, who.mac, id, now);
    return { redirect: loginRedirect(target.network.gateway, user, who.dst), user };
}

/** Registers a guest and sends the browser to the Hotspot to log in with the user made for them. */
export async function registerGuest(
    input: Extract<PortalSubmit, { action: "register" }>,
    now: Date = new Date(),
    address = ""
): Promise<string> {
    const target = await portalTarget(input.r, input.n);
    if (!target) throw new PortalRefusal("gone");
    if (!takesRegistration(target.config) || takesAccounts(target.config))
        throw new PortalRefusal("mode");
    if (target.config.terms !== "" && input.accept !== "on") throw new PortalRefusal("terms");
    const seen = await deviceAt(target, address).catch(() => "");
    const admitted = await admitGuest(
        target,
        {
            name: input.name,
            contactKind: input.contact.kind,
            contact: input.contact.value,
            userId: null,
            mac: seen || input.mac,
            macSeen: seen !== "",
            dst: input.dst
        },
        now
    );
    return admitted.redirect;
}

/** Adds the sign-in page to the walled garden where the router does not have it yet. */
async function allowSignIn(target: PortalTarget, host: string): Promise<boolean> {
    const record = signInRecord(target.network.id, host);
    const comment = `${OWNED_PREFIX}${record.key}`;
    try {
        // Written here as well as by the apply flow, so a network applied before this
        // existed, or before the domain changed, needs nothing from anybody.
        const rows = await target.router.list(record.menu);
        const found = rows.find((one) => one.comment === comment);
        if (!found) await target.router.add(record.menu, { ...record.fields, comment });
        else if (found["dst-host"] !== host && found[".id"])
            await target.router.set(record.menu, found[".id"], { "dst-host": host });
        return true;
    } catch (error) {
        console.error("polaris: the portal sign-in page could not be opened to guests:", error);
        return false;
    }
}

/**
 * The HTTPS address the guest at `address` signs in at, or null when there is
 * none to offer: no public domain, or a router that does not report the device.
 */
export async function signInLink(
    ref: { readonly r: string; readonly n: string },
    guest: { readonly address: string; readonly dst: string },
    deps?: AccountDeps
): Promise<string | null> {
    try {
        const target = await portalTarget(ref.r, ref.n);
        if (!target) return null;
        const host = await (await import("./sign-in-host")).signInHost();
        if (!host) return null;
        const mac = await deviceAt(target, guest.address);
        if (!mac || !(await allowSignIn(target, host))) return null;
        const real = await accountDeps(deps);
        const ticket = sealTicket(real.secret(), {
            r: ref.r,
            n: ref.n,
            mac,
            dst: guest.dst,
            exp: real.now() + TICKET_MS
        });
        return `https://${host}${SIGN_IN_PATH}?t=${ticket}`;
    } catch (error) {
        console.error("polaris: the portal sign-in link could not be made:", error);
        return null;
    }
}

/** What a sign-in link was made for, or null when it is forged or old. */
export async function readTicket(token: string, deps?: AccountDeps): Promise<PortalTicket | null> {
    const real = await accountDeps(deps);
    return openTicket(real.secret(), token, real.now());
}

type Unsealed<T> = T extends unknown ? Omit<T, "exp"> : never;

/** What the account sign-in page hands itself between two requests. */
export async function sealPortalState(
    state: Unsealed<PortalState>,
    lastsMs: number,
    deps?: AccountDeps
): Promise<string> {
    const real = await accountDeps(deps);
    return sealState(real.secret(), { ...state, exp: real.now() + lastsMs } as PortalState);
}

export async function openPortalState(
    token: string,
    deps?: AccountDeps
): Promise<PortalState | null> {
    const real = await accountDeps(deps);
    return openState(real.secret(), token, real.now());
}

/** Which terms were on screen when they were accepted. */
export const termsDigest = (terms: string) => termsHash(terms) ?? "";

/** Back to the guest network, carrying the proof that this account signed in. */
export async function grantReturn(
    ticket: PortalTicket,
    userId: string,
    deps?: AccountDeps
): Promise<string> {
    const target = await portalTarget(ticket.r, ticket.n);
    if (!target) throw new PortalRefusal("gone");
    // No grant is issued to an account its invitation, or the network, keeps out.
    const real = await accountDeps(deps);
    await requireStanding(target, userId, new Date(real.now()));
    const grant = sealGrant(real.secret(), {
        ...ticket,
        user: userId,
        terms: termsHash(target.config.terms),
        exp: real.now() + GRANT_MS
    });
    const query = new URLSearchParams({ r: ticket.r, n: ticket.n, g: grant });
    return `http://${target.leg}${PORTAL_PATH}?${query.toString()}`;
}

/**
 * The guest-network half: a grant, presented once, by the device it names. Makes
 * the Hotspot login a registration gets, tied to the account.
 */
export async function admitGrant(
    ref: { readonly r: string; readonly n: string },
    token: string,
    address: string,
    deps?: AccountDeps,
    now: Date = new Date()
): Promise<string> {
    const target = await portalTarget(ref.r, ref.n);
    if (!target) throw new PortalRefusal("gone");
    const real = await accountDeps(deps);
    const grant = openGrant(real.secret(), token, real.now());
    if (!grant || grant.r !== ref.r || grant.n !== ref.n) throw new PortalRefusal("account");
    if (grant.terms !== termsHash(target.config.terms)) throw new PortalRefusal("terms");
    const mac = await deviceAt(target, address).catch(() => {
        throw new PortalRefusal("router");
    });
    if (mac !== grant.mac) throw new PortalRefusal("account");
    const account = await real.byId(grant.user);
    if (!account || account.bannedAt !== null) throw new PortalRefusal("account");
    // Asked again here: an invitation may have been taken back since the grant was made.
    const standing = await requireStanding(target, account.id, now);
    const once = `portal:grant:${createHash("sha256").update(token).digest("hex").slice(0, 32)}`;
    if (!(await real.allow(once, 1, GRANT_MS))) throw new PortalRefusal("account");
    return (await admitAccount(target, account, { mac, ip: address, dst: grant.dst }, standing, real, now))
        .redirect;
}

/**
 * The one way an account's device is let on, however it proved the account: the
 * invitation's end cuts the session, an invited account is audited and the
 * account is told. The caller has asked `requireStanding` and spent its request.
 */
async function admitAccount(
    target: PortalTarget,
    account: AccountRow,
    device: { mac: string; ip: string; dst: string },
    standing: Awaited<ReturnType<typeof requireStanding>>,
    real: AccountDeps,
    now: Date
) {
    const admitted = await admitGuest(
        target,
        {
            name: account.name,
            contactKind: "account",
            contact: account.email,
            userId: account.id,
            mac: device.mac,
            // The router itself reported it, at the grant or when the code was made.
            macSeen: true,
            dst: device.dst,
            until: standing.until
        },
        now
    );
    if (standing.invited) {
        const { recordAudit } = await import("@/lib/audit-service");
        await recordAudit({
            actorId: account.id,
            action: "router.portal.invite-granted",
            targetType: "network-equipment",
            targetId: target.routerId,
            metadata: { networkId: target.network.id }
        });
    }
    await real.announce(account.id, { network: target.network.name, mac: device.mac, ip: device.ip });
    return admitted;
}

/**
 * Lets a device on for an account that approved it from another device, without
 * the device having to ask again: the record and its Hotspot login are made,
 * and the router is told to log the device in. `online` is false when the router
 * could not be told (the device left, or an older RouterOS): the record still
 * stands, so the device is let in by itself the next time it opens the portal.
 * The caller has already proved the account and spends its request once.
 */
export async function admitApproved(
    ticket: Pick<PortalTicket, "r" | "n" | "mac" | "dst">,
    userId: string,
    deps?: AccountDeps,
    now: Date = new Date()
): Promise<{ network: string; online: boolean }> {
    const target = await portalTarget(ticket.r, ticket.n);
    if (!target) throw new PortalRefusal("gone");
    const real = await accountDeps(deps);
    const account = await real.byId(userId);
    if (!account || account.bannedAt !== null) throw new PortalRefusal("account");
    const standing = await requireStanding(target, account.id, now);
    let address = "";
    const hosts = await target.router.list("/ip/hotspot/host").catch(() => []);
    address =
        hosts.find((one) => normalizeMac(one["mac-address"] ?? "") === ticket.mac)?.address ?? "";
    const { user } = await admitAccount(
        target,
        account,
        { mac: ticket.mac, ip: address, dst: ticket.dst },
        standing,
        real,
        now
    );
    let online = false;
    if (address) {
        try {
            await target.router.command("/ip/hotspot/active/login", {
                user: user.name,
                password: user.password,
                ip: address,
                "mac-address": ticket.mac
            });
            online = true;
        } catch (error) {
            console.error("polaris: the router could not log an approved guest in:", error);
        }
    }
    return { network: target.network.name, online };
}

const REMEMBERED_ATTEMPTS = { limit: 6, windowMs: 600_000 } as const;

/**
 * Whether the router itself sees this device at this address. The MAC is a query
 * parameter anybody can type; the address is the one the request came from.
 */
async function routerSees(target: PortalTarget, mac: string, address: string): Promise<boolean> {
    const hosts = await target.router.list("/ip/hotspot/host");
    return hosts.some(
        (host) =>
            normalizeMac(host["mac-address"] ?? "") === mac &&
            (host.address === address || host["to-address"] === address)
    );
}

/**
 * Lets a device that already signed in with an account straight back in: the
 * login redirect, or null when the page has to ask. This page is plain HTTP, so
 * no session cookie reaches it; what is remembered is the device's last access on
 * this network, while it is still good and its account still may sign in.
 */
export async function rememberedEntry(
    ref: { readonly r: string; readonly n: string },
    device: { readonly mac: string; readonly address: string; readonly dst: string },
    deps?: AccountDeps,
    now: Date = new Date()
): Promise<string | null> {
    if (!device.mac) return null;
    try {
        const target = await portalTarget(ref.r, ref.n);
        if (!target) return null;
        // The latest access of the device, whoever made it: an ended one is not skipped over.
        const row = await prisma.routerPortalGuest.findFirst({
            where: { routerId: ref.r, networkId: ref.n, mac: device.mac },
            orderBy: { createdAt: "desc" }
        });
        // A record whose MAC only the form vouched for never lets anybody in.
        if (!row?.userId || !row.macSeen || userIsDead(row, now)) return null;
        // New terms have to be read and accepted again.
        if (target.config.terms !== "" && row.termsHash !== termsHash(target.config.terms))
            return null;
        const real = deps ?? (await import("./account-deps")).realAccountDeps();
        const account = await real.byId(row.userId);
        if (!account || account.bannedAt !== null || (await real.closed(account.id))) return null;
        const standing = await accountStanding(target, account.id, now);
        if (!standing.allowed) return null;
        const { limit, windowMs } = REMEMBERED_ATTEMPTS;
        if (!(await real.allow(`portal:remembered:ip:${device.address}`, limit, windowMs)))
            return null;
        if (!(await routerSees(target, device.mac, device.address))) return null;

        const name = `g-${row.id.slice(0, 8)}`;
        // Derived, not random: a phone that asks twice at once gets one password.
        const derived = createHmac("sha256", real.secret())
            .update(`polaris-portal-remembered\n${row.id}`)
            .digest("base64url")
            .slice(0, PASSWORD_LENGTH);
        const users = await target.router.list("/ip/hotspot/user");
        const id = users.find((one) => one.name === name)?.[".id"];
        // An existing user keeps the time it has used; a new one gets what is left.
        if (id) await target.router.set("/ip/hotspot/user", id, { password: derived });
        else
            await addUser(
                target.router,
                hotspotUser({
                    name,
                    password: derived,
                    server: target.server,
                    limitMinutes: sessionLimit(
                        row.expiresAt ? Math.ceil((row.expiresAt.getTime() - now.getTime()) / 60_000) : null,
                        standing.until,
                        now
                    ),
                    limitMegabytes: null,
                    comment: `${USER_COMMENT}g:${row.id}`
                })
            );
        return loginRedirect(target.network.gateway, { name, password: derived }, device.dst);
    } catch (error) {
        console.error("polaris: a remembered captive portal device could not be let in:", error);
        return null;
    }
}

/* ------------------------------------------------------------------ staff */

export interface VoucherView {
    readonly id: string;
    readonly code: string;
    readonly label: string;
    readonly limitMinutes: number | null;
    readonly limitMegabytes: number | null;
    readonly devices: number;
    readonly status: VoucherStatus;
    readonly startsAt: string | null;
    readonly expiresAt: string;
    readonly createdAt: string;
    readonly assignedName: string;
    readonly assignedContact: string;
    /** What the router counted so far; null before the code was ever seen on it. */
    readonly usedSeconds: number | null;
    readonly usedBytes: number | null;
    /** Devices online with it now; null when the router was not asked. */
    readonly online: number | null;
}

export async function issueVouchers(
    input: unknown,
    createdById: string | null,
    now: Date = new Date()
): Promise<VoucherView[]> {
    const batch = voucherBatchSchema.parse(input);
    const target = await portalTarget(batch.r, batch.n);
    if (!target || !takesVouchers(target.config)) throw new PortalRefusal("mode");
    const rows = voucherBatch(batch, now);
    const created = await prisma.$transaction(
        rows.map((row) => prisma.routerPortalVoucher.create({ data: { ...row, createdById } }))
    );
    return created.map((row) => viewOf(row, now));
}

/** Makes the codes for the slots another source lists, that were not made before. */
export async function issueSlotVouchers(
    ref: { r: string; n: string },
    source: string,
    slots: readonly TimeSlot[],
    createdById: string | null,
    now: Date = new Date()
): Promise<VoucherView[]> {
    const target = await portalTarget(ref.r, ref.n);
    if (!target || !takesVouchers(target.config)) throw new PortalRefusal("mode");
    const refs = slots.map((one) => `${source}:${one.id}`);
    const existing = await prisma.routerPortalVoucher.findMany({
        where: { routerId: ref.r, networkId: ref.n, sourceRef: { in: refs } },
        select: { sourceRef: true }
    });
    const made = new Set(existing.map((one) => one.sourceRef ?? ""));
    const rows = slotVouchers(ref, source, slots, made, now);
    const created = await prisma.$transaction(
        rows.map((row) => prisma.routerPortalVoucher.create({ data: { ...row, createdById } }))
    );
    return created.map((row) => viewOf(row, now));
}

export function viewOf(
    row: {
        id: string;
        code: string;
        label: string;
        limitMinutes: number | null;
        limitMegabytes: number | null;
        devices: number;
        startsAt?: Date | null;
        expiresAt: Date;
        firstUsedAt: Date | null;
        revokedAt: Date | null;
        createdAt: Date;
        assignedName?: string | null;
        assignedContact?: string | null;
        usedSeconds?: number | null;
        usedBytes?: bigint | null;
        spentAt?: Date | null;
    },
    now: Date,
    online: number | null = null
): VoucherView {
    return {
        id: row.id,
        code: row.code,
        label: row.label,
        limitMinutes: row.limitMinutes,
        limitMegabytes: row.limitMegabytes,
        devices: row.devices,
        status: voucherStatus(row, now),
        startsAt: row.startsAt?.toISOString() ?? null,
        expiresAt: row.expiresAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
        assignedName: row.assignedName ?? "",
        assignedContact: row.assignedContact ?? "",
        usedSeconds: row.usedSeconds ?? null,
        usedBytes: row.usedBytes == null ? null : Number(row.usedBytes),
        online
    };
}

export interface GuestView {
    readonly id: string;
    readonly name: string;
    readonly contact: string;
    readonly contactKind: string;
    readonly createdAt: string;
    /** Null when the access has no end. */
    readonly expiresAt: string | null;
    /** An account of this Polaris signed in, rather than a guest who typed a name. */
    readonly account: boolean;
    readonly revoked: boolean;
}

export async function listGuests(routerId: string, networkId: string): Promise<GuestView[]> {
    const rows = await prisma.routerPortalGuest.findMany({
        where: { routerId, networkId },
        orderBy: { createdAt: "desc" },
        take: 500
    });
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        contact: row.contact,
        contactKind: row.contactKind,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt?.toISOString() ?? null,
        account: row.userId !== null,
        revoked: row.revokedAt !== null
    }));
}

/** Ends the sessions of these users and removes them from the router, reading it once. */
export async function dropUsers(
    router: RouterOs,
    server: string,
    names: ReadonlySet<string>,
    known?: readonly RosRecord[]
): Promise<void> {
    const [active, users] = await Promise.all([
        router.list("/ip/hotspot/active"),
        known ?? router.list("/ip/hotspot/user")
    ]);
    for (const one of active)
        if (names.has(one.user ?? "") && one.server === server && one[".id"])
            await router.remove("/ip/hotspot/active", one[".id"]);
    for (const one of users)
        if (names.has(one.name ?? "") && one[".id"])
            await router.remove("/ip/hotspot/user", one[".id"]);
}

const dropUser = (router: RouterOs, server: string, name: string) =>
    dropUsers(router, server, new Set([name]));

/** Drops a guest and, with `forget`, deletes what Polaris kept of them. */
export async function revokeGuest(id: string, forget: boolean, now: Date = new Date()) {
    const row = await prisma.routerPortalGuest.findUnique({ where: { id } });
    if (!row) throw new PortalRefusal("gone");
    const target = await portalTarget(row.routerId, row.networkId);
    if (target)
        await dropUser(target.router, target.server, `g-${row.id.slice(0, 8)}`).catch(
            () => undefined
        );
    if (forget) await prisma.routerPortalGuest.delete({ where: { id } });
    else await prisma.routerPortalGuest.update({ where: { id }, data: { revokedAt: now } });
}

export interface SessionView extends PortalSession {
    /** Who is online: the guest's or account's name, a code's note, or "". */
    readonly who: string;
    readonly account: boolean;
}

export async function listSessions(
    routerId: string,
    networkId: string
): Promise<SessionView[] | null> {
    const target = await portalTarget(routerId, networkId);
    if (!target) return null;
    const [active, users] = await Promise.all([
        target.router.list("/ip/hotspot/active"),
        target.router.list("/ip/hotspot/user")
    ]);
    const sessions = readSessions(active, users, target.server);
    const owned = (kind: string) =>
        sessions.flatMap((one) => {
            const [k, id] = one.owner.split(":");
            return k === kind && id ? [id] : [];
        });
    const [guests, vouchers] = await Promise.all([
        prisma.routerPortalGuest.findMany({
            where: { id: { in: owned("g") } },
            select: { id: true, name: true, userId: true }
        }),
        prisma.routerPortalVoucher.findMany({
            where: { id: { in: owned("v") } },
            select: { id: true, label: true, assignedName: true }
        })
    ]);
    const guestById = new Map(guests.map((one) => [one.id, one] as const));
    const voucherById = new Map(vouchers.map((one) => [one.id, one] as const));
    return sessions.map((one) => {
        const [kind, id] = one.owner.split(":");
        const guest = kind === "g" && id ? guestById.get(id) : undefined;
        const voucher = kind === "v" && id ? voucherById.get(id) : undefined;
        return {
            ...one,
            who: guest?.name ?? (voucher?.assignedName || voucher?.label) ?? "",
            account: guest ? guest.userId !== null : false
        };
    });
}

/** Ends one session and takes back what let it in, so it cannot simply log in again. */
export async function revokeSession(
    routerId: string,
    networkId: string,
    sessionId: string,
    now: Date = new Date()
): Promise<void> {
    const target = await portalTarget(routerId, networkId);
    if (!target) throw new PortalRefusal("gone");
    const sessions = await listSessions(routerId, networkId);
    const session = sessions?.find((one) => one.id === sessionId);
    if (!session) return;
    const [kind, owner] = session.owner.split(":");
    if (kind === "v" && owner)
        await prisma.routerPortalVoucher
            .updateMany({ where: { id: owner, revokedAt: null }, data: { revokedAt: now } })
            .catch(() => undefined);
    if (kind === "g" && owner)
        await prisma.routerPortalGuest
            .updateMany({ where: { id: owner, revokedAt: null }, data: { revokedAt: now } })
            .catch(() => undefined);
    await dropUser(target.router, target.server, session.user);
}

/* ------------------------------------------------------------------ sweep */

const DAY = 86_400_000;

/** The id of the voucher or guest a Polaris-made user stands for, or null. */
export function ownerOf(user: RosRecord): { kind: "v" | "g"; id: string } | null {
    const comment = user.comment ?? "";
    if (!comment.startsWith(USER_COMMENT)) return null;
    const [kind, id] = comment.slice(USER_COMMENT.length).split(":");
    return (kind === "v" || kind === "g") && id ? { kind, id } : null;
}

/**
 * Whether the user of a voucher or guest should be gone from the router: its record
 * is gone, revoked, or past its validity.
 */
export function userIsDead(
    row: { expiresAt: Date | null; revokedAt: Date | null } | undefined,
    now: Date,
    accountGone = false
): boolean {
    if (!row || row.revokedAt !== null || accountGone) return true;
    return row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime();
}

/** Deletes guests past the network's retention, and finished vouchers past it too. */
export async function purgeExpired(
    routerId: string,
    networkId: string,
    retentionDays: number,
    now: Date
): Promise<void> {
    const cutoff = new Date(now.getTime() - retentionDays * DAY);
    // An access with no end is still in use: its record goes when it is revoked, not by age.
    await prisma.routerPortalGuest.deleteMany({
        where: {
            routerId,
            networkId,
            createdAt: { lt: cutoff },
            OR: [{ expiresAt: { not: null } }, { revokedAt: { not: null } }]
        }
    });
    await prisma.routerPortalVoucher.deleteMany({
        where: {
            routerId,
            networkId,
            OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }]
        }
    });
    await prisma.routerPortalInvite.deleteMany({
        where: {
            routerId,
            networkId,
            OR: [{ endsAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }]
        }
    });
}

async function sweepNetwork(target: PortalTarget, now: Date): Promise<void> {
    await purgeExpired(target.routerId, target.network.id, target.config.retentionDays, now);
    const users = await target.router.list("/ip/hotspot/user");
    const owned = users.flatMap((user) => {
        const owner = ownerOf(user);
        return owner ? [{ user, owner }] : [];
    });
    if (owned.length === 0) return;
    const [vouchers, guests] = await Promise.all([
        prisma.routerPortalVoucher.findMany({
            where: { id: { in: owned.filter((one) => one.owner.kind === "v").map((one) => one.owner.id) } },
            select: {
                id: true,
                expiresAt: true,
                revokedAt: true,
                limitMinutes: true,
                limitMegabytes: true,
                usedSeconds: true,
                usedBytes: true,
                spentAt: true
            }
        }),
        prisma.routerPortalGuest.findMany({
            where: { id: { in: owned.filter((one) => one.owner.kind === "g").map((one) => one.owner.id) } },
            select: { id: true, expiresAt: true, revokedAt: true, userId: true }
        })
    ]);
    // Counted before any user is removed: the router forgets with the user.
    await recordUsage(vouchers, users, now);
    // An account that was banned or deleted stops being let in, even with no end to its access.
    const accountIds = guests.flatMap((one) => (one.userId ? [one.userId] : []));
    const standing = accountIds.length
        ? await prisma.user.findMany({
              where: { id: { in: accountIds }, bannedAt: null },
              select: { id: true }
          })
        : [];
    const fine = new Set(standing.map((one) => one.id));
    const gone = new Set(
        guests.filter((one) => one.userId && !fine.has(one.userId)).map((one) => one.id)
    );
    const rows = new Map([...vouchers, ...guests].map((row) => [row.id, row] as const));
    for (const { user, owner } of owned)
        if (userIsDead(rows.get(owner.id), now, gone.has(owner.id)) && user.name)
            await dropUser(target.router, target.server, user.name).catch(() => undefined);
}

/** Kept for guests of a network that no longer has a portal: the default retention. */
const ORPHAN_RETENTION_DAYS = 30;

/** Deletes what a network that stopped being a portal left behind, once the default retention is over. */
export async function purgeOrphans(
    live: readonly { routerId: string; networkId: string }[],
    now: Date
): Promise<void> {
    const cutoff = new Date(now.getTime() - ORPHAN_RETENTION_DAYS * DAY);
    const kept = { NOT: live.map((one) => ({ routerId: one.routerId, networkId: one.networkId })) };
    await prisma.routerPortalGuest.deleteMany({ where: { ...kept, createdAt: { lt: cutoff } } });
    await prisma.routerPortalVoucher.deleteMany({ where: { ...kept, createdAt: { lt: cutoff } } });
    await prisma.routerPortalInvite.deleteMany({ where: { ...kept, createdAt: { lt: cutoff } } });
}

let sweeping = false;
let lastSweep = 0;
const SWEEP_EVERY_MS = 300_000;

/**
 * Ends expired users on every portal router and deletes what retention says to.
 * Called when the portal is visited and when staff open the screen; at most once
 * in five minutes, and never twice at the same time.
 */
export async function sweepPortals(now: Date = new Date(), force = false): Promise<void> {
    if (sweeping || (!force && now.getTime() - lastSweep < SWEEP_EVERY_MS)) return;
    sweeping = true;
    lastSweep = now.getTime();
    try {
        const live: { routerId: string; networkId: string }[] = [];
        let complete = true;
        for (const stored of (await storedEquipment()).filter((one) => one.kind === "routeros")) {
            const plan = await storedPlan(stored.id).catch(() => null);
            if (!plan) complete = false;
            for (const network of plan?.networks ?? []) {
                if (!network.portal) continue;
                live.push({ routerId: stored.id, networkId: network.id });
                const target = await portalTarget(stored.id, network.id);
                if (!target) continue;
                await sweepNetwork(target, now).catch((error: unknown) =>
                    console.error("polaris: a captive portal sweep failed:", error)
                );
            }
        }        // A plan that could not be read would make every network look gone.
        if (complete)
            await purgeOrphans(live, now).catch((error: unknown) =>
                console.error("polaris: a captive portal purge failed:", error)
            );
    } finally {
        sweeping = false;
    }
}
