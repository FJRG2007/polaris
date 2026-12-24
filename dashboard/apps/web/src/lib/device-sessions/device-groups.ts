/**
 * The rows of a sessions screen gathered under the computer they run on.
 *
 * Only by proof that two rows share a computer, never by how alike they look
 * or where they connected from. Two kinds of it join rows:
 *
 * - **The same device key.** Polaris Desktop on every request, and the command
 *   line and the Stream Deck plugin at sign-in, send a hashed machine id (see
 *   `@polaris/core` `device-identity`) that the server turned into a per-account
 *   key. An extension paired with Polaris Desktop (`./device-pairing`) is given
 *   the desktop session's key, and joins by it too.
 * - **The same device on record.** Sessions the registry placed on one device
 *   (`./device-registry`), because they carry the same browser mark, machine
 *   mark, device key or phone key (`./device-union`).
 *
 * Nothing weaker joins anything: not the same computer name on the same
 * system, not an extension approved from a browser that reads like its own,
 * and never an address. Two computers of one account named alike, or two
 * people behind one router, would otherwise land on one "device", and a "sign
 * out this device" press would reach rows on the other one. A shared address
 * is `./machines`' badge. A row with none of the above stays on its own.
 *
 * Shared by server and client code.
 */

/** What a row says about the device it runs on. */
export interface DeviceMember {
    readonly id: string;
    readonly deviceKey: string | null;
    /** The device on record this row was proven to be on, where it was placed. */
    readonly deviceId?: string | null;
    /** The computer's name, where the client reported one. Never a browser's
     *  or a user's label: only a hostname a native client read itself. */
    readonly name: string | null;
    readonly os: string;
    /** The browser it is, for a browser session or an extension. */
    readonly browser?: string | null;
    /** The session that approved an extension. Kept for callers; it joins
     *  nothing, because approving from a browser is not proof of being it. */
    readonly sameBrowserAs?: string | null;
    /** The last time it was used, when known. */
    readonly lastSeenAt: string | null;
    /** The reader's own session. */
    readonly current?: boolean;
}

/** One device and the rows on it. */
export interface DeviceGroup {
    /** A device key of the group where it has one, otherwise `row:` and the id
     *  of its first member - what a press hands back to name the group. */
    readonly key: string;
    readonly name: string | null;
    readonly os: string | null;
    readonly lastSeenAt: string | null;
    /** Whether the reader is using this device right now. */
    readonly here: boolean;
    /** Row ids, in the order they were given. */
    readonly memberIds: readonly string[];
    /** Every device key its rows claimed. Empty when nothing on it can be
     *  blocked: a block is held against a key. */
    readonly deviceKeys: readonly string[];
}

/** A group key, as a press hands it back. */
export const DEVICE_GROUP_KEY_PATTERN = /^(?:[a-f0-9]{64}|row:[A-Za-z0-9_-]{1,80})$/;

/** The parser's word for a system it could not read; never a device's name. */
const UNKNOWN_OS = "Unknown OS"; // i18n-ignore the parser's own word for it

/** Every device with a row on it, most recently active first. A device with a
 *  single row is listed only when that row claimed a device key. */
export function groupByDevice(members: readonly DeviceMember[]): DeviceGroup[] {
    const parent = members.map((_, index) => index);
    const root = (index: number): number => {
        let at = index;
        while (parent[at] !== at) at = parent[at] = parent[parent[at]!]!;
        return at;
    };
    const join = (a: number, b: number) => {
        const [ra, rb] = [root(a), root(b)];
        if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
    };

    const firstBy = new Map<string, number>();
    members.forEach((member, at) => {
        const claims = [
            member.deviceKey ? `key ${member.deviceKey}` : null,
            member.deviceId ? `device ${member.deviceId}` : null
        ];
        for (const claim of claims) {
            if (!claim) continue;
            const seen = firstBy.get(claim);
            if (seen === undefined) firstBy.set(claim, at);
            else join(seen, at);
        }
    });

    const byRoot = new Map<number, DeviceMember[]>();
    members.forEach((member, at) => {
        const key = root(at);
        byRoot.set(key, [...(byRoot.get(key) ?? []), member]);
    });

    const groups: DeviceGroup[] = [];
    for (const rows of byRoot.values()) {
        const deviceKeys = [
            ...new Set(rows.map((row) => row.deviceKey).filter((key): key is string => !!key))
        ];
        if (rows.length < 2 && deviceKeys.length === 0) continue;
        const lastSeenAt =
            rows
                .map((row) => row.lastSeenAt)
                .filter((value): value is string => value !== null)
                .sort()
                .at(-1) ?? null;
        groups.push({
            key: deviceKeys[0] ?? `row:${rows[0]!.id}`,
            name: rows.find((row) => row.name?.trim())?.name?.trim() ?? null,
            os: rows.find((row) => row.os && row.os !== UNKNOWN_OS)?.os ?? null,
            lastSeenAt,
            here: rows.some((row) => row.current === true),
            memberIds: rows.map((row) => row.id),
            deviceKeys
        });
    }
    return groups.sort((a, b) => (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? ""));
}

/** The three lists a sessions screen holds, as far as grouping reads them. */
export interface DeviceRowLists {
    readonly sessions: readonly {
        readonly id: string;
        readonly deviceKey: string | null;
        readonly deviceId?: string | null;
        readonly deviceName: string | null;
        readonly os: string;
        readonly browser: string;
        readonly lastSeenAt: string;
        readonly current: boolean;
    }[];
    readonly deviceSessions?: readonly {
        readonly id: string;
        readonly deviceKey: string | null;
        readonly hostname: string | null;
        readonly os: string;
        readonly lastUsedAt: string | null;
        readonly createdAt: string;
    }[];
    readonly extensions?: readonly {
        readonly id: string;
        readonly os: string;
        readonly browser: string;
        readonly lastSeenAt: string;
        readonly approvedBySessionId?: string | null;
        /** Bound by a pairing Polaris Desktop presented (`./device-pairing`). */
        readonly deviceKey?: string | null;
    }[];
}

/** Every row of a sessions screen as a device member - one mapping, so the
 *  screen and the server action that ends a group read the same groups. */
export function deviceMembers(lists: DeviceRowLists): DeviceMember[] {
    return [
        ...lists.sessions.map((session) => ({
            id: session.id,
            deviceKey: session.deviceKey,
            deviceId: session.deviceId ?? null,
            name: session.deviceName,
            os: session.os,
            browser: session.browser,
            lastSeenAt: session.lastSeenAt,
            current: session.current
        })),
        ...(lists.deviceSessions ?? []).map((device) => ({
            id: device.id,
            deviceKey: device.deviceKey,
            name: device.hostname,
            os: device.os,
            lastSeenAt: device.lastUsedAt ?? device.createdAt
        })),
        ...(lists.extensions ?? []).map((extension) => ({
            id: extension.id,
            deviceKey: extension.deviceKey ?? null,
            name: null,
            os: extension.os,
            browser: extension.browser,
            sameBrowserAs: extension.approvedBySessionId ?? null,
            lastSeenAt: extension.lastSeenAt
        }))
    ];
}
