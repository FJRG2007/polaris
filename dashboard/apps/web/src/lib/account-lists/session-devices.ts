/**
 * Account > Sessions as a list of physical devices, a page at a time: each
 * device with everything signed in on it (browser sessions, command-line and
 * deck sign-ins, extensions, apps) and every address it has been seen at.
 *
 * The device is the unit of the page, so a device's rows always arrive
 * together - the cursor runs over devices, never over their rows. Which rows
 * share a device is proof alone (`device-sessions/device-union`).
 *
 * The first page with no search or cut also brings the devices on record in
 * step with what is signed in now (`syncAccountDevices`), which is what places
 * sessions from before devices were recorded. Every other read only reads, and
 * loads just the rows on record against the devices it shows.
 */

import type { z } from "zod";
import { prisma } from "@polaris/db";
import { sameText } from "@/lib/db-like";
import { syncAccountDevices } from "@/lib/device-sessions/device-registry";
import { listVaultClients, type VaultClientRow } from "@/lib/vault/devices";
import { listUserSessions, type SessionView } from "@/lib/session-directory";
import { listDeviceSessions, type DeviceSessionView } from "@/lib/device-sessions/sessions";
import { listExtensionSessions, type ExtensionSessionView } from "@/lib/extension/sessions";
import { before, decodeCursor, encodeCursor, pageSize, type Page } from "@/lib/pagination/cursor";
import {
    proofKey,
    rowProofs,
    type DeviceApp,
    type DeviceRowFacts,
    type ProofKind
} from "@/lib/device-sessions/device-union";
import { RECOGNIZED_AT } from "@/lib/device-sessions/device-recognition";
import { like, usedWithinWhere } from "./list-query";
import {
    PLATFORM_OS_NAME,
    SESSION_DEVICE_FILTER_ALL,
    type sessionDeviceListSchema
} from "./filters";

/** Devices per page. Each carries its rows and addresses, so fewer than a plain list. */
export const DEVICE_PAGE = 20;

/** The addresses shown per device; the rest are counted. */
const ADDRESSES_SHOWN = 20;

export interface DeviceAddressView {
    readonly ip: string;
    readonly country: string | null;
    /** The address a session on it moved here from, when one did mid-use. */
    readonly movedFrom: string | null;
    readonly firstSeenAt: string;
    readonly lastSeenAt: string;
}

export interface SessionDeviceView {
    readonly id: string;
    /** The computer's name, where a native client on it read one. */
    readonly label: string | null;
    /** The name the account gave it, and when; shown marked as the user's. */
    readonly customLabel: string | null;
    readonly customLabelAt: string | null;
    /** When the account last joined another device into this one by hand, if ever. */
    readonly joinedByUserAt: string | null;
    readonly os: string | null;
    /** The system's own version, where a native client on it said. */
    readonly osVersion: string | null;
    readonly browsers: string[];
    readonly apps: DeviceApp[];
    /** Each native app on it and the version it reported. */
    readonly appVersions: { app: DeviceApp; version: string }[];
    /** How its rows were proven to share it: the joining proofs on record. */
    readonly proofs: ProofKind[];
    /** Whether the reader is using it right now. */
    readonly current: boolean;
    readonly firstSeenAt: string;
    readonly lastSeenAt: string;
    readonly addresses: DeviceAddressView[];
    readonly addressCount: number;
    readonly sessions: SessionView[];
    readonly extensions: ExtensionSessionView[];
    readonly deviceSessions: DeviceSessionView[];
    readonly clients: VaultClientRow[];
    /**
     * Another of the account's devices whose hardware this one's looks like,
     * and how sure (`device-recognition`). Shown, never acted on: only proof
     * joins devices.
     */
    readonly lookalike: {
        os: string | null;
        browsers: string[];
        label: string | null;
        score: number;
    } | null;
}

const JOINING_PROOFS: ReadonlySet<ProofKind> = new Set(["browser", "machine", "key", "phone"]);

/** Which rows to read, when not every row of the account. */
interface RowScope {
    sessions: string[];
    extensions: { ids: string[]; deviceKeys: string[] };
    deviceSessions: { ids: string[]; deviceKeys: string[] };
    clients: string[];
}

interface Rows {
    sessions: SessionView[];
    extensions: ExtensionSessionView[];
    deviceSessions: DeviceSessionView[];
    clients: VaultClientRow[];
    facts: DeviceRowFacts[];
}

/** What is signed in on the account (or only the rows in `scope`), and each row
 *  as the device union reads it. */
async function readRows(userId: string, currentSessionId: string, scope?: RowScope): Promise<Rows> {
    const [sessions, extensions, deviceSessions, allClients] = await Promise.all([
        listUserSessions(userId, currentSessionId, scope?.sessions),
        listExtensionSessions(userId, scope?.extensions),
        listDeviceSessions(userId, undefined, scope?.deviceSessions),
        listVaultClients(userId, scope?.clients).catch(() => [])
    ]);
    // A vault client let in under a live extension connection is that
    // connection's row, as the page has always listed it.
    const clients = allClients.filter((client) => client.connection === null);
    const live = sessions.filter((session) => session.approval !== "pending");
    const marks = await prisma.sessionState.findMany({
        where: { userId, sessionId: { in: live.map((session) => session.id) } },
        select: {
            sessionId: true,
            browserMark: true,
            machineMark: true,
            deviceKey: true,
            mobileKeyId: true
        }
    });
    const markOf = new Map(marks.map((row) => [row.sessionId, row]));
    const facts: DeviceRowFacts[] = [
        ...live.map((session): DeviceRowFacts => {
            const mark = markOf.get(session.id);
            const app: DeviceApp = mark?.mobileKeyId
                ? "phone"
                : mark?.machineMark || mark?.deviceKey
                  ? "desktop"
                  : "browser";
            return {
                kind: "session",
                id: session.id,
                browserMark: mark?.browserMark ?? null,
                machineMark: mark?.machineMark ?? null,
                deviceKey: mark?.deviceKey ?? null,
                phoneKey: mark?.mobileKeyId ?? null,
                app,
                os: session.os,
                browser: app === "browser" ? session.browser : null,
                hostname: app === "desktop" ? session.deviceName : null,
                ip: session.ip,
                country: session.country,
                since: new Date(session.createdAt),
                lastSeenAt: new Date(session.lastSeenAt)
            };
        }),
        ...deviceSessions.map((device): DeviceRowFacts => ({
            kind: "cli",
            id: device.id,
            deviceKey: device.deviceKey,
            app: device.kind,
            appVersion: device.version,
            os: device.os,
            osVersion: device.osVersion,
            hostname: device.hostname,
            ip: device.lastUsedIp ?? device.signedInIp,
            since: new Date(device.createdAt),
            lastSeenAt: new Date(device.lastUsedAt ?? device.createdAt)
        })),
        ...extensions.map((extension): DeviceRowFacts => ({
            kind: "extension",
            id: extension.id,
            deviceKey: extension.deviceKey,
            app: "extension",
            os: extension.os,
            browser: extension.browser,
            ip: extension.ip,
            since: new Date(extension.createdAt),
            lastSeenAt: new Date(extension.lastSeenAt)
        })),
        ...clients.map((client): DeviceRowFacts => ({
            kind: "client",
            id: client.id,
            app: "client",
            since: new Date(client.firstSeenAt),
            lastSeenAt: new Date(client.lastSeenAt)
        }))
    ];
    return { sessions: live, extensions, deviceSessions, clients, facts };
}

/** The rows the proofs on record put on these devices, so a page reads only its own. */
async function rowsOnDevices(userId: string, deviceIds: readonly string[]): Promise<RowScope> {
    if (deviceIds.length === 0) {
        return {
            sessions: [],
            extensions: { ids: [], deviceKeys: [] },
            deviceSessions: { ids: [], deviceKeys: [] },
            clients: []
        };
    }
    const proofs = await prisma.sessionDeviceProof.findMany({
        where: { userId, deviceId: { in: [...deviceIds] } },
        select: { kind: true, value: true }
    });
    const of = (kind: ProofKind) =>
        proofs.filter((proof) => proof.kind === kind).map((proof) => proof.value);
    const keys = of("key");
    const states = await prisma.sessionState.findMany({
        where: {
            userId,
            OR: [
                { deviceId: { in: [...deviceIds] } },
                { browserMark: { in: of("browser") } },
                { machineMark: { in: of("machine") } },
                { deviceKey: { in: keys } },
                { mobileKeyId: { in: of("phone") } }
            ]
        },
        select: { sessionId: true }
    });
    return {
        sessions: [...new Set([...states.map((state) => state.sessionId), ...of("session")])],
        extensions: { ids: of("extension"), deviceKeys: keys },
        deviceSessions: { ids: of("cli"), deviceKeys: keys },
        clients: of("client")
    };
}

/** The device the reader's own session is on, as recorded. */
async function currentDeviceOf(userId: string, sessionId: string): Promise<string | null> {
    const state = await prisma.sessionState.findFirst({
        where: { userId, sessionId },
        select: {
            deviceId: true,
            browserMark: true,
            machineMark: true,
            deviceKey: true,
            mobileKeyId: true
        }
    });
    if (!state) return null;
    if (state.deviceId) return state.deviceId;
    const placed = await placeRows(userId, [
        {
            kind: "session",
            id: sessionId,
            browserMark: state.browserMark,
            machineMark: state.machineMark,
            deviceKey: state.deviceKey,
            phoneKey: state.mobileKeyId,
            app: "browser",
            lastSeenAt: new Date()
        }
    ]);
    return placed.get(sessionId) ?? null;
}

/** Whether a read is the whole list: no search and every cut at "all". */
function unnarrowed(params: z.output<typeof sessionDeviceListSchema>): boolean {
    const filter: Record<string, string> = params.filter;
    const all: Record<string, string> = SESSION_DEVICE_FILTER_ALL;
    return !params.query && Object.keys(all).every((key) => filter[key] === all[key]);
}

/** Where each row is on record, read only: its first proof that names a device. */
async function placeRows(
    userId: string,
    facts: readonly DeviceRowFacts[]
): Promise<Map<string, string>> {
    const proofs = facts.flatMap(rowProofs);
    const known = new Map<string, string>();
    for (let at = 0; at < proofs.length; at += 200) {
        const chunk = proofs.slice(at, at + 200);
        const rows = await prisma.sessionDeviceProof.findMany({
            where: { userId, OR: chunk.map((proof) => ({ kind: proof.kind, value: proof.value })) },
            select: { kind: true, value: true, deviceId: true }
        });
        for (const row of rows) known.set(`${row.kind}:${row.value}`, row.deviceId);
    }
    const placed = new Map<string, string>();
    for (const row of facts) {
        const device = rowProofs(row)
            .map((proof) => known.get(proofKey(proof)))
            .find(Boolean);
        if (device) placed.set(row.id, device);
    }
    return placed;
}

/** The database conditions for a search and its cuts. */
function deviceWhere(
    userId: string,
    params: z.output<typeof sessionDeviceListSchema>,
    currentDevice: string | null,
    now = Date.now()
) {
    const { query, filter } = params;
    const and: Record<string, unknown>[] = [];
    if (filter.which === "current")
        and.push(currentDevice ? { id: currentDevice } : { id: { in: [] } });
    if (filter.which === "other" && currentDevice) and.push({ NOT: { id: currentDevice } });
    const seen = usedWithinWhere("lastSeenAt", filter.seen, now);
    if (seen) and.push(seen);
    if (filter.platform !== "all") and.push({ os: sameText(PLATFORM_OS_NAME[filter.platform]) });
    if (filter.browser !== "all") and.push({ browsers: { contains: ` ${filter.browser} ` } });
    if (filter.app !== "all") and.push({ apps: { contains: ` ${filter.app} ` } });
    if (filter.country !== "all") and.push({ countries: { contains: ` ${filter.country} ` } });
    if (query) {
        const contains = like(query.toLowerCase());
        and.push({
            OR: [
                { search: contains },
                { customLabel: { contains: query, mode: "insensitive" as const } },
                { addresses: { some: { ip: contains } } }
            ]
        });
    }
    return { userId, live: true, AND: and };
}

/** One page of the reader's own devices under a search and its cuts. */
export async function sessionDevicesPage(
    user: { id: string; sessionId: string },
    params: z.output<typeof sessionDeviceListSchema>,
    cursor: string | null,
    limit?: number
): Promise<Page<SessionDeviceView>> {
    const size = pageSize(limit, DEVICE_PAGE);
    const sync = !cursor && unnarrowed(params);
    const all = sync ? await readRows(user.id, user.sessionId) : null;
    const synced = all ? await syncAccountDevices(user.id, all.facts) : null;
    const currentDevice = synced
        ? (synced.get(user.sessionId) ?? null)
        : await currentDeviceOf(user.id, user.sessionId);
    const found = await prisma.sessionDevice.findMany({
        where: {
            ...deviceWhere(user.id, params, currentDevice),
            ...before("lastSeenAt", decodeCursor(cursor))
        },
        orderBy: [{ lastSeenAt: "desc" }, { id: "desc" }],
        take: size + 1,
        select: {
            id: true,
            label: true,
            customLabel: true,
            customLabelAt: true,
            os: true,
            osVersion: true,
            browsers: true,
            apps: true,
            facts: true,
            firstSeenAt: true,
            lastSeenAt: true,
            proofs: {
                where: { kind: { in: [...JOINING_PROOFS] } },
                select: { kind: true },
                distinct: ["kind"]
            }
        }
    });
    const shown = found.slice(0, size);
    const ids = shown.map((device) => device.id);
    const rows =
        all ?? (await readRows(user.id, user.sessionId, await rowsOnDevices(user.id, ids)));
    const placed = synced ?? (await placeRows(user.id, rows.facts));
    const [addresses, counts] = await Promise.all([
        Promise.all(
            ids.map((deviceId) =>
                prisma.sessionDeviceAddress.findMany({
                    where: { deviceId },
                    orderBy: [{ lastSeenAt: "desc" }, { id: "desc" }],
                    take: ADDRESSES_SHOWN,
                    select: {
                        ip: true,
                        country: true,
                        movedFrom: true,
                        firstSeenAt: true,
                        lastSeenAt: true
                    }
                })
            )
        ),
        ids.length > 0
            ? prisma.sessionDeviceAddress.groupBy({
                  by: ["deviceId"],
                  where: { deviceId: { in: ids } },
                  _count: { _all: true }
              })
            : Promise.resolve([])
    ]);
    const countOf = new Map(counts.map((row) => [row.deviceId, row._count._all]));
    const joined =
        ids.length > 0
            ? await prisma.sessionDeviceProof.groupBy({
                  by: ["deviceId"],
                  where: { userId: user.id, deviceId: { in: ids }, joinedByUserAt: { not: null } },
                  _max: { joinedByUserAt: true }
              })
            : [];
    const joinedAt = new Map(
        joined.map((row) => [row.deviceId, row._max.joinedByUserAt?.toISOString() ?? null])
    );
    const lookalikes = await lookalikesOf(
        user.id,
        shown.map((device) => device.id),
        rows.sessions,
        placed
    );
    const on = (deviceId: string) => (row: { id: string }) => placed.get(row.id) === deviceId;
    const words = (column: string) => column.trim().split(/\s+/).filter(Boolean);
    const items = shown.map((device, index): SessionDeviceView => {
        const facts = (device.facts ?? {}) as { apps?: { app: DeviceApp; version: string }[] };
        return {
            id: device.id,
            label: device.label,
            customLabel: device.customLabel,
            customLabelAt: device.customLabelAt?.toISOString() ?? null,
            joinedByUserAt: joinedAt.get(device.id) ?? null,
            os: device.os,
            osVersion: device.osVersion,
            browsers: words(device.browsers),
            apps: words(device.apps) as DeviceApp[],
            appVersions: Array.isArray(facts.apps) ? facts.apps.slice(0, 20) : [],
            proofs: device.proofs.map((proof) => proof.kind as ProofKind),
            current: device.id === currentDevice,
            firstSeenAt: device.firstSeenAt.toISOString(),
            lastSeenAt: device.lastSeenAt.toISOString(),
            addresses: addresses[index]!.map((address) => ({
                ip: address.ip,
                country: address.country,
                movedFrom: address.movedFrom,
                firstSeenAt: address.firstSeenAt.toISOString(),
                lastSeenAt: address.lastSeenAt.toISOString()
            })),
            addressCount: countOf.get(device.id) ?? 0,
            sessions: rows.sessions
                .filter(on(device.id))
                .map((session) => ({ ...session, deviceId: device.id })),
            extensions: rows.extensions.filter(on(device.id)),
            deviceSessions: rows.deviceSessions.filter(on(device.id)),
            clients: rows.clients.filter(on(device.id)),
            lookalike: lookalikes.get(device.id) ?? null
        };
    });
    const last = shown[shown.length - 1];
    return {
        items,
        next:
            found.length > size && last ? encodeCursor({ at: last.lastSeenAt, id: last.id }) : null
    };
}

/**
 * For each device, the other device of the account its sessions' hardware
 * reads as (`device-recognition`), when the risk engine recognized one. Two
 * bounded reads; a device recognized as itself is left out.
 */
async function lookalikesOf(
    userId: string,
    deviceIds: readonly string[],
    sessions: readonly SessionView[],
    placed: ReadonlyMap<string, string>
): Promise<Map<string, NonNullable<SessionDeviceView["lookalike"]>>> {
    const out = new Map<string, NonNullable<SessionDeviceView["lookalike"]>>();
    const wanted = new Set(deviceIds);
    const ids = sessions
        .filter((session) => wanted.has(placed.get(session.id) ?? ""))
        .map((session) => session.id);
    if (ids.length === 0) return out;
    const risks = await prisma.sessionRisk.findMany({
        where: {
            userId,
            sessionId: { in: ids },
            recognizedMark: { not: null },
            recognitionScore: { gte: RECOGNIZED_AT }
        },
        select: { sessionId: true, recognizedMark: true, recognitionScore: true }
    });
    if (risks.length === 0) return out;
    const marks = [...new Set(risks.map((risk) => risk.recognizedMark!))];
    const proofs = await prisma.sessionDeviceProof.findMany({
        where: { userId, kind: { in: ["browser", "machine"] }, value: { in: marks } },
        select: { value: true, deviceId: true }
    });
    const deviceOfMark = new Map(proofs.map((proof) => [proof.value, proof.deviceId]));
    const others = await prisma.sessionDevice.findMany({
        where: { userId, id: { in: [...new Set(proofs.map((proof) => proof.deviceId))] } },
        select: { id: true, os: true, browsers: true, label: true }
    });
    const byId = new Map(others.map((device) => [device.id, device]));
    for (const risk of risks) {
        const here = placed.get(risk.sessionId);
        const there = deviceOfMark.get(risk.recognizedMark!);
        const other = there ? byId.get(there) : undefined;
        if (!here || !other || there === here) continue;
        const score = risk.recognitionScore ?? 0;
        if ((out.get(here)?.score ?? -1) >= score) continue;
        out.set(here, {
            os: other.os,
            browsers: other.browsers.trim().split(/\s+/).filter(Boolean),
            label: other.label,
            score
        });
    }
    return out;
}

/** The countries the account's devices have been seen from, for the country cut. */
export async function sessionDeviceCountries(userId: string): Promise<string[]> {
    const rows = await prisma.sessionDevice.findMany({
        where: { userId, live: true },
        select: { countries: true },
        take: 500
    });
    return [
        ...new Set(rows.flatMap((row) => row.countries.trim().split(/\s+/).filter(Boolean)))
    ].sort();
}
