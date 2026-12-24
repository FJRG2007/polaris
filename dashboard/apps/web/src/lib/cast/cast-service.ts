/**
 * "Play on ..." - casting something Polaris plays to a TV or speaker.
 *
 * A session is one thing playing on one device, owned by the person who started
 * it. Starting one checks that the person can read the source (through the same
 * handler the TV will later be served by), signs a grant, builds an address on
 * this machine's own network that the device can call back, and loads it through
 * whichever transport the device speaks - Google Cast first, DLNA otherwise.
 * Sessions live in this process: a restart ends the cast on Polaris' side, and
 * the device keeps playing what it has buffered.
 *
 * Server-only.
 */

import { castActing } from "./acting";
import { loadEnv } from "@polaris/config";
import type { SessionUser } from "@/lib/session";
import { actingUser } from "@/lib/mcp/acting-user";
import { isPrivateIp } from "@polaris/core";
import { appTvs, powerOnAppTv } from "@/lib/app-extensions/registry";
import { randomUUID, createHmac } from "node:crypto";
import { castTransport, dlnaTransport, type Transport } from "./transports";
import { discoverAt, discoverUnits, hostAddresses, pickLocalAddress, type TvUnit } from "./discovery";
import { internalPath, mediaFileName, signGrant, verifyGrant, type CastSource } from "./grant";
import { allowedCommands, initialCastState, reduceCast, seekTarget, isOver, type CastCommand, type CastEvent, type CastState } from "./cast-session";

/** How long a grant, and so a cast, can run. */
const GRANT_MS = 12 * 60 * 60 * 1000;
const MAX_PER_USER = 6;
const KEEP_ENDED_MS = 10 * 60 * 1000;
/** How long, and how often, a TV that was just switched on is given to start
 *  answering Cast or DLNA. */
const READY_FOR_MS = 25_000;
const READY_EVERY_MS = 1_500;

/** The refusals the screen says in the reader's language (`cast.errors`). */
export type CastRefusalCode = "cannotReceive" | "cannotTurnOn";

export class CastRefusal extends Error {
    constructor(
        message: string,
        readonly code?: CastRefusalCode
    ) {
        super(message);
    }
}

export interface CastDevice {
    readonly id: string;
    readonly name: string;
    readonly model: string;
    /** Null for a Places TV that is not answering Cast or DLNA now. */
    readonly transport: "cast" | "dlna" | null;
    readonly network: string | null;
    /** A Places TV nothing on the network answered for: playing switches it on. */
    readonly asleep?: boolean;
}

export interface CastSessionView {
    readonly id: string;
    readonly deviceId: string;
    readonly deviceName: string;
    readonly title: string;
    readonly live: boolean;
    readonly state: CastState;
    readonly allowed: readonly CastCommand[];
}

interface Held {
    readonly id: string;
    readonly userId: string;
    readonly device: CastDevice;
    readonly title: string;
    readonly live: boolean;
    readonly until: number;
    state: CastState;
    endedAt: number | null;
    readonly transport: Transport;
}

const sessions = new Map<string, Held>();

function key(): Buffer {
    return createHmac("sha256", loadEnv().POLARIS_MASTER_KEY).update("polaris-cast-key").digest();
}

function sweep(): void {
    const now = Date.now();
    for (const [id, held] of sessions) {
        const finished = held.endedAt !== null && now - held.endedAt > KEEP_ENDED_MS;
        if (finished || now > held.until) {
            held.transport.close();
            sessions.delete(id);
        }
    }
}

function transportOf(unit: TvUnit): "cast" | "dlna" | null {
    if (unit.protocols.includes("cast")) return "cast";
    return unit.protocols.includes("dlna") && unit.renderer ? "dlna" : null;
}

const networkOf = (unit: TvUnit): string | null => unit.network?.name ?? unit.network?.cidr ?? null;

/** A device as listed, with what starting on it needs and the screen does not. */
interface Listed {
    readonly device: CastDevice;
    readonly unit: TvUnit | null;
    /** The Places TV this is, for switching it on. */
    readonly placesId: string | null;
}

/** What answered the sweep, and the Places TVs this person reaches: the name
 *  somebody gave one in Places wins over what it calls itself. */
async function listed(viewer: SessionUser, fresh: boolean): Promise<Listed[]> {
    const [units, known] = await Promise.all([discoverUnits(fresh), appTvs(viewer)]);
    const found = new Map<string, Listed>();
    for (const unit of units) {
        const transport = transportOf(unit);
        if (!transport) continue;
        const device = { id: unit.address, name: unit.name, model: unit.model, transport, network: networkOf(unit) };
        found.set(unit.address, { device, unit, placesId: null });
    }
    for (const tv of known.tvs) {
        if (!isPrivateIp(tv.address)) continue;
        const unit = units.find((one) => one.address === tv.address) ?? null;
        const device: CastDevice = {
            id: tv.address,
            name: tv.name,
            model: unit?.model ?? "",
            transport: unit ? transportOf(unit) : null,
            network: unit ? networkOf(unit) : null,
            ...(unit ? {} : { asleep: true })
        };
        found.set(tv.address, { device, unit, placesId: tv.id ?? null });
    }
    return [...found.values()].sort((a, b) => a.device.name.localeCompare(b.device.name));
}

/** Every device something can be played on. */
export async function castDevices(viewer: SessionUser, fresh = false): Promise<CastDevice[]> {
    return (await listed(viewer, fresh)).map((one) => one.device);
}

/** One switch-on at a time per TV: power is one key that flips, and a second one
 *  asked before the TV said it came on could switch it off again. */
const waking = new Map<string, Promise<unknown>>();

async function inTurn<T>(address: string, work: () => Promise<T>): Promise<T> {
    const next = (waking.get(address) ?? Promise.resolve()).catch(() => undefined).then(work);
    waking.set(address, next);
    try {
        return await next;
    } finally {
        if (waking.get(address) === next) waking.delete(address);
    }
}

/** Switch a Places TV on the way Places does - which presses power only when the
 *  TV says it is off - and wait for it to answer Cast or DLNA. */
async function wakeTv(viewer: SessionUser, address: string, placesId: string): Promise<{ address: string; unit: TvUnit }> {
    return inTurn(address, async () => {
        const answer = await powerOnAppTv(viewer, placesId);
        if (answer?.error) throw new CastRefusal(answer.error);
        if (!answer) throw new CastRefusal("Polaris could not turn this TV on. Switch it on and try again.", "cannotTurnOn");
        // Switching it on may have found it at a new address.
        const now = (await appTvs(viewer)).tvs.find((tv) => tv.id === placesId)?.address;
        const at = now && isPrivateIp(now) ? now : address;
        const until = Date.now() + READY_FOR_MS;
        for (;;) {
            const unit = await discoverAt(at);
            if (unit && transportOf(unit)) return { address: at, unit };
            if (Date.now() >= until) break;
            await new Promise((resolve) => setTimeout(resolve, READY_EVERY_MS));
        }
        throw new CastRefusal("This TV cannot receive casts from Polaris.", "cannotReceive");
    });
}

function view(held: Held): CastSessionView {
    return {
        id: held.id,
        deviceId: held.device.id,
        deviceName: held.device.name,
        title: held.title,
        live: held.live,
        state: held.state,
        allowed: allowedCommands(held.state)
    };
}

export function castSessionsOf(userId: string): CastSessionView[] {
    sweep();
    return [...sessions.values()].filter((held) => held.userId === userId).map(view);
}

function heldFor(userId: string, id: string): Held {
    const held = sessions.get(id);
    if (!held || held.userId !== userId) throw new CastRefusal("That cast is no longer running.");
    return held;
}

/** The source read as the person it was started for. Used to prove access when
 *  starting and to serve the TV afterwards, so the two cannot disagree. */
export async function readSource(userId: string, source: CastSource, request: Request): Promise<Response> {
    const user = await actingUser(userId);
    if (!user) return new Response("Forbidden", { status: 403 });
    return openAs(user, source, request);
}

async function openAs(user: SessionUser, source: CastSource, request: Request): Promise<Response> {
    const target = new URL(internalPath(source), "http://polaris.invalid");
    const forwarded = new Headers();
    for (const name of ["range", "if-range"]) {
        const value = request.headers.get(name);
        if (value) forwarded.set(name, value);
    }
    const inner = new Request(target, { method: request.method === "HEAD" ? "HEAD" : "GET", headers: forwarded, signal: request.signal });
    return castActing.run(user, async () => {
        if (source.kind === "drive") {
            const { GET } = await import("@/app/api/drive/download/route");
            return GET(inner);
        }
        const [{ findAppRoute }, { NextRequest }] = await Promise.all([import("@/lib/app-bundles/code"), import("next/server")]);
        const hit = findAppRoute("route", target.pathname);
        if (!hit) return new Response("That app is not installed", { status: 404 });
        const module = await hit.load();
        const handler = module.GET as ((r: unknown, c: { params: Promise<unknown> }) => Promise<Response> | Response) | undefined;
        if (typeof handler !== "function") return new Response("Not found", { status: 404 });
        return handler(new NextRequest(target, { headers: forwarded, signal: request.signal }), { params: Promise.resolve(hit.params) });
    });
}

/** What the TV-facing route serves for a token, or a refusal response. */
export async function serveGrant(token: string, request: Request): Promise<Response> {
    const grant = verifyGrant(token, key());
    if (!grant) return new Response("Not found", { status: 404 });
    const held = sessions.get(grant.session);
    // Stopping a session ends its address at once, not when the token expires.
    if (!held || held.userId !== grant.user || isOver(held.state)) {
        return new Response("Not found", { status: 404 });
    }
    return readSource(grant.user, grant.source, request);
}

export interface StartCast {
    readonly userId: string;
    readonly deviceId: string;
    readonly source: CastSource;
    readonly title: string;
}

export async function startCast(input: StartCast): Promise<CastSessionView> {
    sweep();
    const mine = [...sessions.values()].filter((held) => held.userId === input.userId && !isOver(held.state));
    if (mine.length >= MAX_PER_USER) throw new CastRefusal("Stop one of the running casts before starting another.");

    const user = await actingUser(input.userId);
    if (!user) throw new CastRefusal("This account cannot cast.");
    const target = (await listed(user, false)).find((one) => one.device.id === input.deviceId);
    if (!target) throw new CastRefusal("That device is not on the network any more.");

    // The same read the TV will do, asked once for a single byte.
    const probe = await openAs(user, input.source, new Request("http://polaris.invalid/", { headers: { range: "bytes=0-0" } }));
    const mime = (probe.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    void probe.body?.cancel().catch(() => undefined);
    if (probe.status === 403 || probe.status === 401) throw new CastRefusal("You cannot play this.");
    if (!probe.ok) throw new CastRefusal("Polaris could not read this to send it.");
    if (!/^(video|audio|image)\//.test(mime) && mime !== "application/octet-stream") throw new CastRefusal("This is not something a TV can play.");

    // Only now, with something it may play, is a TV switched on.
    let { device, unit } = target;
    if (!unit || !device.transport) {
        if (!target.placesId) throw new CastRefusal("That device is not on the network any more.");
        const woken = await wakeTv(user, device.id, target.placesId);
        unit = woken.unit;
        device = { id: woken.address, name: device.name, model: unit.model, transport: transportOf(unit), network: networkOf(unit) };
    }

    const local = pickLocalAddress(device.id, await hostAddresses());
    if (!local) throw new CastRefusal("Polaris could not find its own address on the network, so the device cannot reach it.");

    // One thing at a time on a device: whatever this person had playing there ends.
    for (const held of sessions.values()) {
        if (held.device.id === device.id && held.userId === input.userId) void endHeld(held);
    }

    const id = randomUUID();
    const until = Date.now() + GRANT_MS;
    const token = signGrant({ user: input.userId, session: id, source: input.source, until }, key());
    const url = `http://${local}/cast/${token}/${mediaFileName(input.source, input.title)}`;
    const live = input.source.kind === "app" && input.source.live;
    const contentType = mime === "application/octet-stream" ? "video/mp4" : mime;

    const emit = (event: CastEvent): void => {
        const held = sessions.get(id);
        if (!held) return;
        held.state = reduceCast(held.state, event);
        if (isOver(held.state)) held.endedAt ??= Date.now();
    };
    const transport = device.transport === "cast" ? castTransport(device.id, emit) : dlnaTransport(unit.renderer!, emit);
    const held: Held = { id, userId: input.userId, device, title: input.title, live, until, state: initialCastState(), endedAt: null, transport };
    sessions.set(id, held);
    try {
        await transport.load({ url, mime: contentType, title: input.title, live });
    } catch (error) {
        sessions.delete(id);
        transport.close();
        console.warn("cast: loading failed:", error instanceof Error ? error.message : error);
        throw new CastRefusal("The device did not start playing. It may be off, or busy with something else.");
    }
    return view(held);
}

async function endHeld(held: Held): Promise<void> {
    await held.transport.stop().catch(() => undefined);
    held.state = reduceCast(held.state, { type: "stopped" });
    held.endedAt ??= Date.now();
}

export type CastControl =
    | { readonly command: "play" | "pause" | "stop" }
    | { readonly command: "seek"; readonly to: number }
    | { readonly command: "volume"; readonly level: number }
    | { readonly command: "mute"; readonly muted: boolean };

export async function controlCast(userId: string, id: string, control: CastControl): Promise<CastSessionView> {
    const held = heldFor(userId, id);
    if (!allowedCommands(held.state).includes(control.command)) throw new CastRefusal("That is not possible right now.");
    try {
        switch (control.command) {
            case "play":
                await held.transport.play();
                break;
            case "pause":
                await held.transport.pause();
                break;
            case "stop":
                await endHeld(held);
                break;
            case "seek": {
                const to = seekTarget(held.state, control.to);
                if (to === null) throw new CastRefusal("This cannot be skipped to a position.");
                await held.transport.seek(to);
                break;
            }
            case "volume":
                await held.transport.volume(control.level);
                break;
            case "mute":
                await held.transport.mute(control.muted);
                break;
        }
    } catch (error) {
        if (error instanceof CastRefusal) throw error;
        console.warn("cast: a control failed:", error instanceof Error ? error.message : error);
        throw new CastRefusal("The device did not accept that.");
    }
    return view(held);
}
