/**
 * A game played together inside a call: what is said, by whom, and what of it
 * is believed.
 *
 * Two things travel, and they travel the way hands and reactions do (see
 * `call-signals`):
 *
 * - **Who is playing is a state.** Each player's browser writes a claim into
 *   its own participant attribute - the game, when it joined, and a pass the
 *   server signed for that seat and that game. Somebody who arrives later reads
 *   it off the attributes; somebody who leaves the call takes it with them, so
 *   nobody has to say goodbye for the game to forget them.
 * - **Where each player is is an event.** Position, heading and vehicle, ten
 *   times a second at most, as unreliable data messages to the other players
 *   only. A late one is worth nothing, so it is never retransmitted.
 *
 * - **What changes in the world they share is an event too**: a chest opened,
 *   a seat taken, a hit. The game says what it means and checks it; the call
 *   only bounds its size and pace and says whether it came from the player who
 *   leads. Nothing else is synced: each browser runs its own city and traffic.
 *
 * Every message here comes from somebody else's browser or from a frame, so all
 * of it is parsed with the same strictness as a request body. Pure, so it can
 * be checked without a call server.
 */

import { z } from "zod";

/** The attribute a player's claim rides in. Empty is how it is taken back. */
export const ACTIVITY_ATTRIBUTE = "activity";

/** The data topic positions travel on. */
export const ACTIVITY_TOPIC = "polaris-activity";

/** How long a pass stays good, and how long before it runs out a playing
 *  browser renews it - see `lib/chat/activity-pass`. */
export const PASS_TTL_MS = 5 * 60 * 1000;
export const RENEW_BEFORE_MS = 2 * 60 * 1000;

/** When a pass runs out, read off its own first half, or 0 for a pass that
 *  does not say. Says nothing about whether it is real: that is the server's. */
export function passExpiresAt(pass: string): number {
    const expires = pass.split(".")[0] ?? "";
    return /^\d{10,16}$/.test(expires) ? Number(expires) : 0;
}

/** The most players drawn in one game, which is also what the frame accepts. */
export const MAX_PLAYERS = 32;

/** How often a position is passed on, at most, per player. */
export const POSE_EVERY_MS = 100;

const gameId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/);

/** A coordinate the city could hold. Generous, and finite - a NaN or an
 *  infinity would put a player nowhere and break whatever draws them. */
const coordinate = z.number().finite().min(-1e6).max(1e6);

export const VEHICLES = ["person", "car", "cyclist", "helicopter"] as const;

export type Vehicle = (typeof VEHICLES)[number];

/** The same direction, as an angle between -pi and pi. A game adds to its
 *  heading as a player turns and never wraps it, so an unwrapped one grows
 *  without end. */
export function wrapHeading(heading: number): number {
    return Math.atan2(Math.sin(heading), Math.cos(heading));
}

/** The lamps a car shows: brake (0 off to 1 full), reverse, and the
 *  indicator side (1 left, -1 right, 0 none; the receiver makes it blink). */
export const lampsSchema = z
    .object({
        brake: z.number().finite().min(0).max(1),
        reverse: z.boolean(),
        signal: z.union([z.literal(-1), z.literal(0), z.literal(1)])
    })
    .strict();

export type Lamps = z.infer<typeof lampsSchema>;

export const poseSchema = z
    .object({
        x: coordinate,
        y: coordinate,
        z: coordinate,
        heading: z.number().finite().min(-Math.PI).max(Math.PI),
        mode: z.enum(VEHICLES),
        // Missing is every lamp off. Only sent while one is lit, so a pose
        // with nothing lit stays the shape a browser from before reads.
        lamps: lampsSchema.optional(),
        // A weapon raised; missing is not. Left out as lamps are.
        aim: z.literal(true).optional()
    })
    .strict();

export type Pose = z.infer<typeof poseSchema>;

/** What a player says about themselves in their attribute. */
export const activityClaimSchema = z
    .object({
        game: gameId,
        /** When they started or joined, which orders the players and decides
         *  which game a call is playing if two were started at once. */
        at: z.number().int().positive(),
        pass: z.string().min(1).max(200)
    })
    .strict();

export type ActivityClaim = z.infer<typeof activityClaimSchema>;

/** A claim as the attribute carries it. */
export function encodeClaim(claim: ActivityClaim | null): string {
    return claim ? JSON.stringify(claim) : "";
}

/** The claim an attribute bag carries, or null for none or for anything that
 *  is not one. */
export function readClaim(attributes: Record<string, string> | undefined): ActivityClaim | null {
    const raw = attributes?.[ACTIVITY_ATTRIBUTE];
    if (!raw || raw.length > 400) return null;
    try {
        const parsed = activityClaimSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** One person in the call, as the session needs them. */
export interface ActivityPerson {
    readonly seat: string;
    readonly claim: ActivityClaim | null;
}

/** The game a call is playing, and who is in it. */
export interface ActivitySession {
    readonly game: string;
    /** The seat that started it: the earliest claim. */
    readonly startedBy: string;
    /** Players, earliest first. */
    readonly players: readonly string[];
}

/**
 * The games this call is playing, earliest started first, from what everybody
 * has claimed and which of those claims the server has vouched for.
 *
 * Several at once: each game claimed is a session of its own, and a seat is in
 * the one it claims. A claim the server has not vouched for counts for nothing:
 * holding a seat in the call is not permission to play in it.
 */
export function activitySessions(
    people: readonly ActivityPerson[],
    vouched: ReadonlySet<string>,
    /** Claims whose pass ran out by then count for nothing: a player who lost
     *  the permission cannot renew theirs. */
    now = Date.now()
): ActivitySession[] {
    const claimed = people
        .filter(
            (person) =>
                person.claim && vouched.has(person.seat) && passExpiresAt(person.claim.pass) > now
        )
        .map((person) => ({ seat: person.seat, claim: person.claim! }))
        .sort(
            (left, right) => left.claim.at - right.claim.at || left.seat.localeCompare(right.seat)
        );
    const games = new Map<string, string[]>();
    for (const { seat, claim } of claimed) {
        const players = games.get(claim.game);
        if (!players) games.set(claim.game, [seat]);
        else if (players.length < MAX_PLAYERS) players.push(seat);
    }
    return [...games].map(([game, players]) => ({ game, startedBy: players[0]!, players }));
}

/** The game that was started first, or null with none running. */
export function activitySession(
    people: readonly ActivityPerson[],
    vouched: ReadonlySet<string>,
    now = Date.now()
): ActivitySession | null {
    return activitySessions(people, vouched, now)[0] ?? null;
}

/** What one player's browser tells the others. Lamps travel in a message of
 *  their own, never inside the position: a browser from before them parses a
 *  position strictly and would drop the whole of it, and that player would
 *  stand still for it while braking. An unknown kind it simply ignores. */
export const activityMessageSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("pose"), game: gameId, pose: poseSchema }).strict(),
    z.object({ kind: z.literal("lamps"), game: gameId, lamps: lampsSchema }).strict(),
    z.object({ kind: z.literal("aim"), game: gameId, aiming: z.boolean() }).strict(),
    z
        .object({
            kind: z.literal("match"),
            game: gameId,
            mode: z.string().min(1).max(16),
            difficulty: z.string().min(1).max(16)
        })
        .strict(),
    z
        .object({
            kind: z.literal("world"),
            game: gameId,
            event: z.object({ t: z.string().min(1).max(16) }).passthrough()
        })
        .strict()
]);

export type ActivityMessage = z.infer<typeof activityMessageSchema>;

/** Parse a data message as it arrives, or null for anything that does not fit. */
export function readActivityMessage(payload: unknown): ActivityMessage | null {
    const parsed = activityMessageSchema.safeParse(payload);
    return parsed.success ? parsed.data : null;
}

/** The longest change to a shared world passed on, as JSON: well under what
 *  one data message carries. */
export const MAX_EVENT_LENGTH = 12_000;

/** A change to the shared world as the game's frame hands it over, or null for
 *  anything that is not one or is too long to send. */
export function readFrameEvent(
    game: string,
    event: unknown
): Extract<ActivityMessage, { kind: "world" }> | null {
    const message = readActivityMessage({ kind: "world", game, event });
    if (message?.kind !== "world") return null;
    return JSON.stringify(message.event).length <= MAX_EVENT_LENGTH ? message : null;
}

/** Changes that are worth nothing a moment later: sent once, never again. */
export function lossyEvent(event: { readonly t: string }): boolean {
    return event.t === "state" || event.t === "shot";
}

/** Changes a second one player may send, and how many may arrive at once: a
 *  whole world handed to somebody who just joined is a burst. */
const EVENTS_PER_SECOND = 100;
const EVENT_BURST = 500;

export interface EventBucket {
    left: number;
    at: number;
}

/** Whether one more change from a player is passed on, by their bucket. */
export function takeEvent(buckets: Map<string, EventBucket>, seat: string, now: number): boolean {
    const bucket = buckets.get(seat) ?? { left: EVENT_BURST, at: now };
    bucket.left = Math.min(
        EVENT_BURST,
        bucket.left + (Math.max(0, now - bucket.at) / 1000) * EVENTS_PER_SECOND
    );
    bucket.at = now;
    buckets.set(seat, bucket);
    if (bucket.left < 1) return false;
    bucket.left -= 1;
    return true;
}

const LAMPS_OFF: Lamps = { brake: 0, reverse: false, signal: 0 };

/**
 * What goes on the wire for one position from the frame: the position in the
 * shape every browser reads, and a lamps message while one is lit plus once
 * more when they go out, so the others turn them off. `wasLit` is whether the
 * last lamps sent were lit; the result says what to remember for the next.
 */
export function wireMessages(
    game: string,
    pose: Pose,
    wasLit: boolean,
    wasAiming = false
): { messages: ActivityMessage[]; lit: boolean; aiming?: true } {
    const { lamps, aim, ...position } = pose;
    const messages: ActivityMessage[] = [{ kind: "pose", game, pose: position }];
    if (lamps) messages.push({ kind: "lamps", game, lamps });
    else if (wasLit) messages.push({ kind: "lamps", game, lamps: LAMPS_OFF });
    if (aim || wasAiming) messages.push({ kind: "aim", game, aiming: aim === true });
    return { messages, lit: lamps !== undefined, ...(aim && { aiming: aim }) };
}

/** How long lit lamps last with nothing heard about them. Lit lamps go out
 *  with every position, so a lost "off" only holds them this long. */
export const LAMPS_HOLD_MS = POSE_EVERY_MS * 4;

/** Whether lamps last heard at `heardAt` still stand at `now`. */
export function lampsCurrent(heardAt: number | undefined, now: number): boolean {
    return heardAt !== undefined && now - heardAt <= LAMPS_HOLD_MS;
}

/** Whether lamps are worth drawing: any of them lit. */
export function anyLampLit(lamps: Lamps): boolean {
    return lamps.brake > 0 || lamps.reverse || lamps.signal !== 0;
}

let poseFailureSeen = false;

/** A position that could not be sent. They go out ten times a second, so this
 *  says it once: swallowed, a room that refuses them looks like nobody else
 *  being in the game. */
export function reportPoseFailure(cause: unknown): void {
    if (poseFailureSeen) return;
    poseFailureSeen = true;
    console.warn("polaris: a game position could not be sent:", cause);
}

/** The reader's own position as the game's frame reports it
 *  (`polaris-game:state`, see `apps/arcade/game/<game>/engine/embed.js`), or
 *  null for anything that does not fit. The heading is wrapped first, and
 *  lamps that are all off are left out. */
export function readFramePose(payload: unknown): Pose | null {
    if (!payload || typeof payload !== "object") return null;
    const { x, y, z, heading, mode, lamps, aim } = payload as Record<string, unknown>;
    const pose = poseSchema.safeParse({
        x,
        y,
        z,
        heading: typeof heading === "number" ? wrapHeading(heading) : heading,
        mode,
        ...(lamps === undefined ? {} : { lamps }),
        ...(aim === true ? { aim } : {})
    });
    if (!pose.success) return null;
    const { lamps: lit, ...rest } = pose.data;
    return lit && anyLampLit(lit) ? { ...rest, lamps: lit } : rest;
}

/** What the call hands the frame: everybody else in the game, where they are. */
export interface FramePlayer extends Pose {
    readonly id: string;
    readonly name: string;
}

/**
 * The other players to draw: those in the session, other than the reader, whose
 * last position is known. Names are cut to what the frame accepts.
 */
export function framePlayers(
    session: ActivitySession,
    self: string,
    poses: ReadonlyMap<string, Pose>,
    nameOf: (seat: string) => string
): FramePlayer[] {
    const players: FramePlayer[] = [];
    for (const seat of session.players) {
        if (seat === self) continue;
        const pose = poses.get(seat);
        if (!pose) continue;
        const name = (nameOf(seat).trim() || "?").slice(0, 64);
        players.push({ id: seat.slice(0, 128), name, ...pose });
    }
    return players;
}

/**
 * Whether a position from `seat` is passed on: only from somebody who is in the
 * same game as the reader, about that game, and no faster than the frame sends.
 * A browser in the call that is not playing, or that floods, is dropped.
 */
export function acceptPose(
    session: ActivitySession | null,
    self: string,
    seat: string,
    message: ActivityMessage,
    lastAt: number | undefined,
    now: number
): boolean {
    if (!session || seat === self) return false;
    if (!session.players.includes(self) || !session.players.includes(seat)) return false;
    if (message.game !== session.game) return false;
    return lastAt === undefined || now - lastAt >= POSE_EVERY_MS / 2;
}
