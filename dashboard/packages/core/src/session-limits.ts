/**
 * How many sessions an account may hold, how many may be in use at once, and
 * what happens when a sign-in comes from a device the account has never used.
 *
 * Three layers set these - the instance, every organization the account is on,
 * and the account itself - and none of them can loosen what a layer above it
 * set: a cap is the smallest one any layer chose, the new-device rule is the
 * strictest. Everything defaults to "no limit" and "no rule", which is how
 * Polaris behaved before any of this existed, so an install that never opens the
 * screens changes nothing.
 *
 * Only the rules live here. Reading the layers, and holding a session to them,
 * is the dashboard's (`lib/session-limits`, `lib/session-guard`).
 */

import { z } from "zod";

/** Where the instance's layer is stored (Setting row, JSON). */
export const SESSION_LIMITS_SETTING_KEY = "security.sessionLimits";

/** What a sign-in from an unknown device has to do, weakest first. */
export const NEW_DEVICE_RULES = ["off", "notify", "second-step", "passkey", "block"] as const;
export type NewDeviceRule = (typeof NEW_DEVICE_RULES)[number];

/** What happens to a new sign-in over the signed-in cap. */
export const SESSION_OVERFLOWS = ["choose", "end-oldest"] as const;
export type SessionOverflow = (typeof SESSION_OVERFLOWS)[number];

/** Who set a value. */
export type SessionLimitSource = "instance" | "organization" | "account";

export const SESSION_LIMIT_BOUNDS = {
    sessions: { min: 1, max: 100 },
    // Activity is stamped at most once a minute, so a window shorter than a few
    // minutes would read a session in steady use as one that just came back.
    activeWindow: { min: 5, max: 1440 },
    newDeviceMinutes: { min: 15, max: 43_200 }
} as const;

/** How recently a session must have been used to count as in use, by default. */
export const DEFAULT_ACTIVE_WINDOW_MINUTES = 15;

const sessions = z
    .number()
    .int()
    .min(SESSION_LIMIT_BOUNDS.sessions.min)
    .max(SESSION_LIMIT_BOUNDS.sessions.max)
    .nullable();

const layerShape = {
    /** Signed-in sessions the account may hold. Null: no cap from this layer. */
    maxSignedIn: sessions.default(null),
    /** Devices that may be in use at the same moment. Null: no cap. */
    maxActive: sessions.default(null),
    /** Minutes since the last request that still count as "in use". */
    activeWindowMinutes: z
        .number()
        .int()
        .min(SESSION_LIMIT_BOUNDS.activeWindow.min)
        .max(SESSION_LIMIT_BOUNDS.activeWindow.max)
        .nullable()
        .default(null),
    /** Over the signed-in cap: let the person pick, or end the oldest idle one. */
    overflow: z.enum(SESSION_OVERFLOWS).nullable().default(null),
    /** A sign-in from a device the account has never used. Null: this layer says nothing. */
    newDevice: z.enum(NEW_DEVICE_RULES).nullable().default(null),
    /** A session on a new device ends after this many minutes. Null: no ceiling. */
    newDeviceSessionMinutes: z
        .number()
        .int()
        .min(SESSION_LIMIT_BOUNDS.newDeviceMinutes.min)
        .max(SESSION_LIMIT_BOUNDS.newDeviceMinutes.max)
        .nullable()
        .default(null)
};

/** One layer as stored. Unknown keys are dropped, so an older reader survives a newer row. */
export const sessionLimitLayerSchema = z.object(layerShape);

/** One layer as a screen submits it: nothing unexpected accepted. */
export const sessionLimitLayerInputSchema = z.object(layerShape).strict();

export type SessionLimitLayer = z.infer<typeof sessionLimitLayerSchema>;

/** A layer that sets nothing. */
export const EMPTY_SESSION_LIMIT_LAYER: SessionLimitLayer = Object.freeze({
    maxSignedIn: null,
    maxActive: null,
    activeWindowMinutes: null,
    overflow: null,
    newDevice: null,
    newDeviceSessionMinutes: null
});

/**
 * A stored layer, read leniently: missing, unreadable or invalid reads as a layer
 * that sets nothing. Limits only ever restrict, so a corrupted row falling back
 * to "no limit" is today's behavior rather than a lockout.
 */
export function parseSessionLimitLayer(raw: unknown): SessionLimitLayer {
    if (raw === null || raw === undefined) return EMPTY_SESSION_LIMIT_LAYER;
    let value: unknown = raw;
    if (typeof raw === "string") {
        try {
            value = JSON.parse(raw);
        } catch {
            return EMPTY_SESSION_LIMIT_LAYER;
        }
    }
    const parsed = sessionLimitLayerSchema.safeParse(value);
    return parsed.success ? parsed.data : EMPTY_SESSION_LIMIT_LAYER;
}

/** Whether a layer sets anything at all. */
export function layerSetsAnything(layer: SessionLimitLayer): boolean {
    return Object.values(layer).some((value) => value !== null);
}

export function newDeviceRank(rule: NewDeviceRule | null | undefined): number {
    return rule ? NEW_DEVICE_RULES.indexOf(rule) : 0;
}

export interface SessionLimitLayerOf {
    readonly source: SessionLimitSource;
    readonly limits: SessionLimitLayer;
}

export interface EffectiveSessionLimits {
    readonly maxSignedIn: number | null;
    readonly maxActive: number | null;
    readonly activeWindowMinutes: number;
    readonly overflow: SessionOverflow;
    readonly newDevice: NewDeviceRule;
    readonly newDeviceSessionMinutes: number | null;
    /** Which layer the binding value came from, per field; null when nothing set it. */
    readonly from: {
        readonly maxSignedIn: SessionLimitSource | null;
        readonly maxActive: SessionLimitSource | null;
        readonly activeWindowMinutes: SessionLimitSource | null;
        readonly overflow: SessionLimitSource | null;
        readonly newDevice: SessionLimitSource | null;
        readonly newDeviceSessionMinutes: SessionLimitSource | null;
    };
}

/** What applies when no layer sets anything: exactly the behavior before limits existed. */
export const NO_SESSION_LIMITS: EffectiveSessionLimits = Object.freeze({
    maxSignedIn: null,
    maxActive: null,
    activeWindowMinutes: DEFAULT_ACTIVE_WINDOW_MINUTES,
    overflow: "choose",
    newDevice: "off",
    newDeviceSessionMinutes: null,
    from: Object.freeze({
        maxSignedIn: null,
        maxActive: null,
        activeWindowMinutes: null,
        overflow: null,
        newDevice: null,
        newDeviceSessionMinutes: null
    })
});

/** The smallest value any layer set, and the broadest layer that set it. */
function smallest(
    layers: readonly SessionLimitLayerOf[],
    pick: (layer: SessionLimitLayer) => number | null
): { value: number | null; from: SessionLimitSource | null } {
    let best: { value: number | null; from: SessionLimitSource | null } = {
        value: null,
        from: null
    };
    for (const layer of layers) {
        const value = pick(layer.limits);
        if (value !== null && (best.value === null || value < best.value)) {
            best = { value, from: layer.source };
        }
    }
    return best;
}

/**
 * Stack the layers, broadest first (instance, organizations, account).
 *
 * Caps take the smallest; the "in use" window takes the longest, because a longer
 * window counts more devices as in use and so restricts more; the new-device rule
 * takes the strictest. What to do over the signed-in cap is not a restriction
 * either way, so the most specific layer that chose decides.
 */
export function stackSessionLimits(layers: readonly SessionLimitLayerOf[]): EffectiveSessionLimits {
    const maxSignedIn = smallest(layers, (layer) => layer.maxSignedIn);
    const maxActive = smallest(layers, (layer) => layer.maxActive);
    const newDeviceSessionMinutes = smallest(layers, (layer) => layer.newDeviceSessionMinutes);

    let window: { value: number | null; from: SessionLimitSource | null } = {
        value: null,
        from: null
    };
    let rule: { value: NewDeviceRule; from: SessionLimitSource | null } = {
        value: "off",
        from: null
    };
    let overflow: { value: SessionOverflow; from: SessionLimitSource | null } = {
        value: "choose",
        from: null
    };
    for (const layer of layers) {
        const { activeWindowMinutes, newDevice, overflow: chosen } = layer.limits;
        if (
            activeWindowMinutes !== null &&
            (window.value === null || activeWindowMinutes > window.value)
        ) {
            window = { value: activeWindowMinutes, from: layer.source };
        }
        if (newDevice !== null && newDeviceRank(newDevice) > newDeviceRank(rule.value)) {
            rule = { value: newDevice, from: layer.source };
        }
        if (chosen !== null) overflow = { value: chosen, from: layer.source };
    }

    return {
        maxSignedIn: maxSignedIn.value,
        maxActive: maxActive.value,
        activeWindowMinutes: window.value ?? DEFAULT_ACTIVE_WINDOW_MINUTES,
        overflow: overflow.value,
        newDevice: rule.value,
        newDeviceSessionMinutes: newDeviceSessionMinutes.value,
        from: {
            maxSignedIn: maxSignedIn.from,
            maxActive: maxActive.from,
            activeWindowMinutes: window.from,
            overflow: overflow.from,
            newDevice: rule.from,
            newDeviceSessionMinutes: newDeviceSessionMinutes.from
        }
    };
}

/**
 * The layers that apply to an account. An instance administrator is held to the
 * instance and to their own choices only: an organization they belong to can
 * never lock the person who runs the deployment out of it.
 */
export function sessionLimitLayersFor(input: {
    isAdmin: boolean;
    instance: SessionLimitLayer;
    organizations: readonly SessionLimitLayer[];
    account: SessionLimitLayer;
}): SessionLimitLayerOf[] {
    return [
        { source: "instance", limits: input.instance },
        ...(input.isAdmin
            ? []
            : input.organizations.map((limits) => ({ source: "organization" as const, limits }))),
        { source: "account", limits: input.account }
    ];
}

/**
 * A layer that tries to loosen what the layers above it set has nothing to say
 * on those fields; this is the refusal a screen shows for it, by field. Empty
 * when the layer stays within everything above.
 */
export function looserThanInherited(
    layer: SessionLimitLayer,
    inherited: EffectiveSessionLimits
): Array<"maxSignedIn" | "maxActive" | "newDeviceSessionMinutes" | "activeWindowMinutes"> {
    const looser: Array<
        "maxSignedIn" | "maxActive" | "newDeviceSessionMinutes" | "activeWindowMinutes"
    > = [];
    const over = (mine: number | null, cap: number | null) =>
        cap !== null && (mine === null ? false : mine > cap);
    if (over(layer.maxSignedIn, inherited.maxSignedIn)) looser.push("maxSignedIn");
    if (over(layer.maxActive, inherited.maxActive)) looser.push("maxActive");
    if (over(layer.newDeviceSessionMinutes, inherited.newDeviceSessionMinutes))
        looser.push("newDeviceSessionMinutes");
    if (
        layer.activeWindowMinutes !== null &&
        inherited.from.activeWindowMinutes !== null &&
        layer.activeWindowMinutes < inherited.activeWindowMinutes
    )
        looser.push("activeWindowMinutes");
    return looser;
}

/** Whether saving `next` over `previous` lowers any protection the layer sets. */
export function lowersSessionLimits(previous: SessionLimitLayer, next: SessionLimitLayer): boolean {
    const raised = (before: number | null, after: number | null) =>
        before !== null && (after === null || after > before);
    return (
        raised(previous.maxSignedIn, next.maxSignedIn) ||
        raised(previous.maxActive, next.maxActive) ||
        raised(previous.newDeviceSessionMinutes, next.newDeviceSessionMinutes) ||
        (previous.activeWindowMinutes !== null &&
            (next.activeWindowMinutes === null ||
                next.activeWindowMinutes < previous.activeWindowMinutes)) ||
        newDeviceRank(next.newDevice) < newDeviceRank(previous.newDevice)
    );
}

/** The identity a session's device is counted by: its browser, its computer, or itself. */
export function sessionDeviceIdentity(row: {
    sessionId: string;
    browserMark?: string | null;
    machineMark?: string | null;
}): string {
    return row.browserMark ?? row.machineMark ?? `session:${row.sessionId}`;
}

export interface ActiveSessionRow {
    readonly sessionId: string;
    readonly browserMark: string | null;
    readonly machineMark: string | null;
    readonly lastSeenAt: Date;
    readonly displacedAt: Date | null;
}

export interface ActiveDevice {
    readonly identity: string;
    readonly lastSeenAt: Date;
    readonly sessionIds: string[];
}

/**
 * The devices in use right now, other than `except`, most recently used first.
 * A session another device took over is not in use until it claims a seat back.
 */
export function activeDevices(
    rows: readonly ActiveSessionRow[],
    now: number,
    windowMinutes: number,
    except: string
): ActiveDevice[] {
    const cutoff = now - windowMinutes * 60_000;
    const byIdentity = new Map<string, { lastSeenAt: Date; sessionIds: string[] }>();
    for (const row of rows) {
        if (row.displacedAt !== null || row.lastSeenAt.getTime() < cutoff) continue;
        const identity = sessionDeviceIdentity(row);
        if (identity === except) continue;
        const seen = byIdentity.get(identity);
        if (!seen)
            byIdentity.set(identity, { lastSeenAt: row.lastSeenAt, sessionIds: [row.sessionId] });
        else {
            seen.sessionIds.push(row.sessionId);
            if (row.lastSeenAt > seen.lastSeenAt) seen.lastSeenAt = row.lastSeenAt;
        }
    }
    return [...byIdentity.entries()]
        .map(([identity, seen]) => ({ identity, ...seen }))
        .sort(
            (a, b) =>
                b.lastSeenAt.getTime() - a.lastSeenAt.getTime() ||
                a.identity.localeCompare(b.identity)
        );
}

/** The devices a take-over pauses so `cap` leaves a seat: the least recently used first. */
export function devicesToPause(devices: readonly ActiveDevice[], cap: number): ActiveDevice[] {
    const excess = devices.length - cap + 1;
    if (excess <= 0) return [];
    return [...devices].reverse().slice(0, excess);
}

/**
 * The sessions to sign out so a new one fits under `cap`: the least recently used
 * first, ties broken by id so two requests racing for the same sign-in choose the
 * same ones.
 */
export function sessionsToEnd(
    others: ReadonlyArray<{ sessionId: string; lastSeenAt: Date }>,
    cap: number
): string[] {
    const excess = others.length + 1 - cap;
    if (excess <= 0) return [];
    return [...others]
        .sort(
            (a, b) =>
                a.lastSeenAt.getTime() - b.lastSeenAt.getTime() ||
                a.sessionId.localeCompare(b.sessionId)
        )
        .slice(0, excess)
        .map((row) => row.sessionId);
}

/** What a sign-in from an unknown device is held to. */
export type NewDeviceAction = "allow" | "notify" | "second-step" | "passkey" | "approve" | "refuse";

/**
 * Decide what a sign-in from a device does under the rule. Never strands anybody
 * who has a way through: a step nobody can answer degrades to the next one that
 * can be, and a refusal only happens when the rule came from above the account,
 * no signed-in device exists to approve it, and the account is not an instance
 * administrator.
 */
export function newDeviceAction(input: {
    rule: NewDeviceRule;
    /** Who set the rule: an account cannot lock itself out with its own. */
    ruleFrom: SessionLimitSource | null;
    known: boolean;
    /** The account has never been used anywhere, so this is its first device. */
    firstDevice: boolean;
    isAdmin: boolean;
    /** How the sign-in identified the account and what it answered on top. */
    signInMethod: string | null;
    secondFactor: string | null;
    /** The second step the sign-in already owes for other reasons. */
    alreadyOwesStep: boolean;
    /** Whether a one-time code can be delivered to the account somewhere. */
    canAskStep: boolean;
    hasPasskey: boolean;
    /** Another live, approved session exists that could approve this one. */
    hasApprover: boolean;
}): NewDeviceAction {
    if (input.rule === "off" || input.known) return "allow";
    if (input.firstDevice) return "notify";
    // A code scanned on a signed-in device is that device approving this one.
    if (input.signInMethod === "qr-code") return "notify";
    const strongSignIn = input.signInMethod === "passkey";
    const answeredStep =
        strongSignIn || (input.secondFactor !== null && input.secondFactor !== "trusted-device");

    const secondStep = (): NewDeviceAction => {
        if (answeredStep) return "notify";
        if (input.alreadyOwesStep || input.canAskStep) return "second-step";
        return "notify";
    };
    const passkey = (): NewDeviceAction => {
        if (strongSignIn) return "notify";
        return input.hasPasskey ? "passkey" : secondStep();
    };

    switch (input.rule) {
        case "notify":
            return "notify";
        case "second-step":
            return secondStep();
        case "passkey":
            return passkey();
        case "block":
            if (input.hasApprover) return "approve";
            if (input.isAdmin || input.ruleFrom === "account") return passkey();
            return "refuse";
    }
}
