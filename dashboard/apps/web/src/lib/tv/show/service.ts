/**
 * Showing something on one of your own Polaris TVs: who may send it, what the
 * TV's page is allowed to read while it is up, and how it is controlled.
 *
 * The sender must own a connected TV that runs a launcher able to show things,
 * and a file must be readable by them through the same handler the dashboard
 * uses (`readSource`), checked when sent and again on every read by the TV. The
 * TV's key is never what reads the file: its page holds a proof naming one show
 * (`./ticket`), and the key keeps reaching nothing but `/api/tv/*`.
 *
 * Server-only.
 */

import { can } from "@polaris/auth";
import { prisma } from "@polaris/db";
import { createHmac } from "node:crypto";
import { loadEnv } from "@polaris/config";
import type { CastSource } from "@/lib/cast/grant";
import { tvIdentity, type RoomLayout } from "./room";
import { roomEncrypted, roomSeat } from "./room-seat";
import { closePad } from "@/lib/arcade/phone-pads";
import { readSource } from "@/lib/cast/cast-service";
import { tvGames } from "@/lib/app-extensions/registry";
import { tvTakesShows } from "@/lib/tv/version-order";
import { connectedTvWhere } from "@/lib/tv/preferences";
import { AccessToken, TrackSource } from "livekit-server-sdk";
import { reachTv } from "./reach-tv";
import { showMedia, TV_PREFIX } from "./media";
import { mimeForName } from "@/lib/mime";
import { readUpload, removeUpload, sweepTvUploads } from "./uploads";
import { applyToSeat, callServer, type CallServerEndpoint } from "@/lib/chat/call-server";
import { OPEN_TICKET_MS, signTicket, verifyTicket, type TicketUse } from "./ticket";
import {
    ShowRegistry,
    showCommands,
    type Show,
    type ShowCommand,
    type ShowCommandName,
    type ShowMedia,
    type GameMatch
} from "./shows";

export type ShowRefusalCode =
    | "notYourTv"
    | "tooMany"
    | "cannotRead"
    | "cannotShow"
    | "noCallServer"
    | "notInCall"
    | "notNow"
    | "gone";

export class ShowRefusal extends Error {
    constructor(readonly code: ShowRefusalCode) {
        super(code);
    }
}

/** Kept on the global object so every route bundle sees the same shows. A new
 *  one means a new process, so what the last one was showing is removed. */
const shared = globalThis as typeof globalThis & { polarisTvShows?: ShowRegistry };
if (!shared.polarisTvShows) void sweepTvUploads().catch(() => undefined);
export const tvShows = (shared.polarisTvShows ??= new ShowRegistry((show) => {
    if (show.content.kind === "file" && show.content.source.kind === "upload") {
        void removeUpload(show.content.source.id);
    }
    if (show.content.kind === "game") endGame(show, show.content.match);
    // A connection to a call outlives its ticket, so it is closed from here
    // rather than left to the page.
    if (show.content.kind === "meeting") {
        void applyToSeat(show.content.meetingId, tvIdentity(show.id), { kind: "remove" }).catch(
            () => false
        );
    }
}));

/** Closes what a game show held: its pads, and its match once nothing else hosts it. */
function endGame(show: Show, match: GameMatch | null): void {
    for (const id of show.pads) closePad(id);
    if (!match) return;
    // After the caller: sending the same match to the same TV again ends the old show first.
    queueMicrotask(() => {
        if (tvShows.hostsMatch(match.code)) return;
        void tvGames()
            .then((games) => games?.end(match.code, match.token))
            .catch(() => undefined);
    });
}

export function ticketKey(): Buffer {
    return createHmac("sha256", loadEnv().POLARIS_MASTER_KEY).update("polaris-tv-show-key").digest();
}

export { TV_PREFIX };

export interface ShowTv {
    readonly keyId: string;
    readonly name: string;
}

/** The person's connected TVs that can be sent something. A few, never thousands. */
export async function showTvs(userId: string, now = new Date()): Promise<ShowTv[]> {
    const keys = await prisma.apiKey.findMany({
        where: connectedTvWhere(userId, now),
        select: { id: true, name: true, clientName: true, clientBuild: true },
        orderBy: { createdAt: "asc" },
        take: 100
    });
    return keys
        .filter((key) => tvTakesShows(key.clientBuild))
        .map((key) => ({ keyId: key.id, name: key.clientName ?? key.name }));
}

async function ownTv(userId: string, keyId: string): Promise<ShowTv> {
    const tv = (await showTvs(userId)).find((one) => one.keyId === keyId);
    if (!tv) throw new ShowRefusal("notYourTv");
    return tv;
}

/** Whether the TV this show is on is still connected to its owner: a key revoked mid-show ends it. */
export async function tvStillConnected(show: Show): Promise<boolean> {
    const count = await prisma.apiKey.count({
        where: { ...connectedTvWhere(show.userId, new Date()), id: show.keyId }
    });
    if (count === 0) tvShows.finish(show);
    return count > 0;
}

export interface ShowView {
    readonly id: string;
    readonly deviceId: string;
    readonly deviceName: string;
    readonly title: string;
    readonly live: boolean;
    readonly state: Show["state"];
    readonly allowed: readonly ShowCommandName[];
    readonly kind: Show["content"]["kind"];
    readonly reason: Show["reason"];
    readonly page: number | null;
    readonly pages: number | null;
    /** The call on the TV, and how it is laid out; null for anything else. */
    readonly meetingId: string | null;
    readonly layout: RoomLayout | null;
    readonly media: ShowMedia | null;
    /** The game on the TV; null for anything else. */
    readonly gameId: string | null;
    readonly step: number | null;
    /** Controls the TV has not collected and applied yet. */
    readonly pending: number;
    /** Since it was sent, for the presenter's clock whatever this device's says. */
    readonly elapsedMs: number;
}

/** A show in the shape the cast remote already draws. */
export function showView(show: Show): ShowView {
    return {
        id: show.id,
        deviceId: `${TV_PREFIX}${show.keyId}`,
        deviceName: show.tvName,
        title: show.title,
        live: show.content.kind !== "file",
        state: show.state,
        allowed: showCommands(show),
        kind: show.content.kind,
        reason: show.reason,
        page: show.page,
        pages: show.pages,
        meetingId: show.content.kind === "meeting" ? show.content.meetingId : null,
        layout: show.content.kind === "meeting" ? show.layout : null,
        media: show.content.kind === "file" ? show.content.media : null,
        gameId: show.content.kind === "game" ? show.content.gameId : null,
        step: show.step,
        pending: show.pending.length,
        elapsedMs: Math.max(0, Date.now() - show.createdAt)
    };
}

export function showsOf(userId: string): ShowView[] {
    return tvShows.ownedBy(userId).map(showView);
}

/** Sends a file the person can read to one of their TVs. */
export async function showSource(input: {
    readonly userId: string;
    readonly keyId: string;
    readonly source: CastSource;
    readonly title: string;
}): Promise<ShowView> {
    const tv = await ownTv(input.userId, input.keyId);
    // The same read the TV will do, asked once for a single byte.
    const probe = await readSource(
        input.userId,
        input.source,
        new Request("http://polaris.invalid/", { headers: { range: "bytes=0-0" } })
    );
    void probe.body?.cancel().catch(() => undefined);
    if (!probe.ok) throw new ShowRefusal("cannotRead");
    let type = (probe.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    // Some storages name no type at all; the file's name still says what it is.
    if (input.source.kind === "drive" && (!type || type === "application/octet-stream")) {
        type = mimeForName(input.source.path) ?? type;
    }
    const media = showMedia(type);
    // An app's live stream is named by no type a player needs.
    const shown = media ?? (input.source.kind === "app" ? "video" : null);
    if (!shown) throw new ShowRefusal("cannotShow");
    return put(input.userId, tv, input.title, {
        kind: "file",
        media: shown,
        source: input.source
    });
}

/** Sends a presentation made in Polaris that the person can open. */
export async function showOffice(input: {
    readonly userId: string;
    readonly keyId: string;
    readonly documentId: string;
}): Promise<ShowView> {
    const tv = await ownTv(input.userId, input.keyId);
    // Loaded on use: it brings the whole session and office layers with it.
    const { readOfficeDeck } = await import("./office-deck");
    const found = await readOfficeDeck(input.userId, input.documentId);
    if (!found) throw new ShowRefusal("cannotRead");
    return put(input.userId, tv, found.title.slice(0, 200), {
        kind: "file",
        media: "slides",
        source: { kind: "office", documentId: input.documentId }
    });
}

/** Sends a file just uploaded from a device; the upload goes when the show ends. */
export async function showUpload(input: {
    readonly userId: string;
    readonly keyId: string;
    readonly upload: { readonly id: string; readonly media: ShowMedia };
    readonly title: string;
}): Promise<ShowView> {
    try {
        const tv = await ownTv(input.userId, input.keyId);
        return await put(input.userId, tv, input.title, {
            kind: "file",
            media: input.upload.media,
            source: { kind: "upload", id: input.upload.id }
        });
    } catch (error) {
        await removeUpload(input.upload.id);
        throw error;
    }
}

/**
 * Puts a game on one of the person's TVs. A party game brings the match the
 * sender already opened (and so was already allowed to open): the TV takes the
 * host's place in it and nothing else. A game in a frame brings no match, and
 * its TV page may only open phone pads for it.
 */
export async function showGame(input: {
    readonly userId: string;
    readonly keyId: string;
    readonly gameId: string;
    readonly match: GameMatch | null;
    readonly title: string;
}): Promise<ShowView> {
    if (!(await can(input.userId, "arcade.open"))) throw new ShowRefusal("cannotShow");
    const tv = await ownTv(input.userId, input.keyId);
    const games = await tvGames();
    const game = await games?.find(input.gameId);
    if (!games || !game || game.party !== (input.match !== null)) {
        throw new ShowRefusal("cannotShow");
    }
    if (
        input.match &&
        !(await games.hosts(input.gameId, input.match.code, input.match.token, input.userId))
    ) {
        throw new ShowRefusal("gone");
    }
    return put(input.userId, tv, input.title, {
        kind: "game",
        gameId: input.gameId,
        match: input.match
    });
}

/** Puts a show up and, where the TV does not take it by itself, wakes it. */
async function put(
    userId: string,
    tv: ShowTv,
    title: string,
    content: Show["content"]
): Promise<ShowView> {
    const show = tvShows.create({
        userId,
        keyId: tv.keyId,
        tvName: tv.name,
        title,
        content
    });
    if (!show) throw new ShowRefusal("tooMany");
    await reachTv(tvShows, show);
    return showView(show);
}

const roomOf = (show: Show): string => `tvshow-${show.id}`;

/**
 * A seat in the room a shared screen runs through: the call server every chat
 * call uses, with its own room per show. The sender may publish a screen and
 * its sound and nothing else; the TV only receives.
 */
export async function screenTicket(
    endpoint: CallServerEndpoint,
    show: Show,
    seat: "sender" | "tv"
): Promise<{ url: string; token: string }> {
    const token = new AccessToken(endpoint.apiKey, endpoint.apiSecret, {
        identity: seat,
        ttl: "10m"
    });
    token.addGrant({
        room: roomOf(show),
        roomJoin: true,
        canPublish: seat === "sender",
        ...(seat === "sender"
            ? { canPublishSources: [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO] }
            : {}),
        canSubscribe: seat === "tv",
        canPublishData: false
    });
    return { url: endpoint.url, token: await token.toJwt() };
}

export async function shareScreen(input: {
    readonly userId: string;
    readonly keyId: string;
    readonly title: string;
}): Promise<{ session: ShowView; call: { url: string; token: string } }> {
    const tv = await ownTv(input.userId, input.keyId);
    const endpoint = await callServer();
    if (!endpoint) throw new ShowRefusal("noCallServer");
    const session = await put(input.userId, tv, input.title, { kind: "screen" });
    const show = tvShows.get(session.id)!;
    return { session, call: await screenTicket(endpoint, show, "sender") };
}

/** Puts a call the person is in on one of their TVs. */
export async function showMeeting(input: {
    readonly userId: string;
    readonly keyId: string;
    readonly meetingId: string;
    /** What it is called where the meeting has no name of its own. */
    readonly fallbackTitle: string;
}): Promise<ShowView> {
    const tv = await ownTv(input.userId, input.keyId);
    const seat = await roomSeat(input.userId, input.meetingId);
    if (!seat) throw new ShowRefusal("notInCall");
    if (!(await callServer())) throw new ShowRefusal("noCallServer");
    return put(input.userId, tv, seat.title || input.fallbackTitle, {
        kind: "meeting",
        meetingId: input.meetingId
    });
}

export interface RoomTicket {
    readonly url: string;
    readonly token: string;
    /** The room's name, which the call's key exchange is bound to. */
    readonly room: string;
    readonly encrypted: boolean;
}

/**
 * The TV's connection to a call: it receives, and publishes nothing but its own
 * public key for the call's encryption. Only for a show already checked.
 */
export async function meetingTicket(
    endpoint: CallServerEndpoint,
    show: Show
): Promise<RoomTicket | null> {
    if (show.content.kind !== "meeting") return null;
    const room = show.content.meetingId;
    const token = new AccessToken(endpoint.apiKey, endpoint.apiSecret, {
        identity: tvIdentity(show.id),
        name: show.tvName,
        // Only long enough to connect: a rejoin asks for another, so a copy of
        // this one is no way back into the call.
        ttl: "1m"
    });
    token.addGrant({
        room,
        roomJoin: true,
        canPublish: false,
        canSubscribe: true,
        canPublishData: false,
        canUpdateOwnMetadata: true
    });
    return {
        url: endpoint.url,
        token: await token.toJwt(),
        room,
        encrypted: await roomEncrypted(room)
    };
}

export function controlShow(userId: string, id: string, command: ShowCommand): ShowView {
    const show = tvShows.get(id);
    if (!show || show.userId !== userId) throw new ShowRefusal("gone");
    if (!tvShows.send(show, command)) throw new ShowRefusal("notNow");
    return showView(show);
}

/** The path the TV opens, its ticket in the fragment. */
export function openPath(show: Show, locale: string, now = Date.now()): string {
    const ticket = signTicket(
        { show: show.id, tv: show.keyId, until: now + OPEN_TICKET_MS },
        "open",
        ticketKey()
    );
    return `/tv-show?lang=${encodeURIComponent(locale)}#${ticket}`;
}

export const VIEW_COOKIE = "polaris_tv_show";

function cookieOf(request: Request, name: string): string | null {
    for (const part of (request.headers.get("cookie") ?? "").split(";")) {
        const at = part.indexOf("=");
        if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
    }
    return null;
}

/** Whether a running show may go on: its TV still connected and, for a call, its
 *  sender still in it. Ends it otherwise. */
async function stillAllowed(show: Show): Promise<boolean> {
    if (!(await tvStillConnected(show))) return false;
    if (show.content.kind === "game") {
        if (await can(show.userId, "arcade.open")) return true;
        tvShows.finish(show);
        return false;
    }
    if (show.content.kind !== "meeting") return true;
    if (await roomSeat(show.userId, show.content.meetingId)) return true;
    tvShows.finish(show);
    return false;
}

/** The running show this request's cookie is for, or null. */
export async function viewedShow(request: Request): Promise<Show | null> {
    const held = verifyTicket(cookieOf(request, VIEW_COOKIE) ?? "", "view", ticketKey());
    if (!held) return null;
    const show = tvShows.live(held.show, held.tv);
    return show && (await stillAllowed(show)) ? show : null;
}

/** Exchanges the ticket in the TV's address for its cookie, once. */
export async function openShow(
    ticket: string,
    secure: boolean
): Promise<{ show: Show; cookie: string } | null> {
    const use: TicketUse = "open";
    const held = verifyTicket(ticket, use, ticketKey());
    if (!held) return null;
    // Checked before the ticket is spent, so a database hiccup does not waste it.
    const waiting = tvShows.live(held.show, held.tv);
    if (!waiting || !(await stillAllowed(waiting))) return null;
    const show = tvShows.claim(held.show, held.tv);
    if (!show) return null;
    const view = signTicket({ show: show.id, tv: show.keyId, until: show.until }, "view", ticketKey());
    const age = Math.ceil((show.until - Date.now()) / 1000);
    const cookie = `${VIEW_COOKIE}=${view}; Path=/api/tv/show; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? "; Secure" : ""}`;
    return { show, cookie };
}

/** The bytes of the file on the TV, read as the person who sent it. */
export function showMediaResponse(show: Show, request: Request): Promise<Response> {
    if (show.content.kind !== "file") {
        return Promise.resolve(new Response("Not found", { status: 404 }));
    }
    const source = show.content.source;
    // A Polaris presentation has no file: its slides are built by `./deck`.
    if (source.kind === "office") {
        return Promise.resolve(new Response("Not found", { status: 404 }));
    }
    return source.kind === "upload"
        ? readUpload(source.id, request)
        : readSource(show.userId, source, request);
}
