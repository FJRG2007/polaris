/**
 * Unattended access on this computer (docs/remote-support-plan.md, P8): ask to
 * be approved, then dial out every few seconds for the connections waiting. No
 * port is opened here. Free of Electron: `unattended-store.ts` keeps what has to
 * survive a restart and `electron.ts` wires it up.
 *
 * The rules it holds, and the tests check:
 * - The access key is drawn here and never sent anywhere.
 * - Turning it off works with no network: the token is forgotten first.
 * - Connections that never prove the key are limited, so guessing through the
 *   server stops being tried against this computer.
 */

import { z } from "zod";
import type { UnattendedCall } from "./session";
import type { UnattendedView } from "@/shared/support";
import { formatSupportAccessKey, randomSupportKey, supportAccessKeySchema } from "@polaris/core/support-protocol";

export const POLL_MS = 5_000;
/** After a call that failed. */
export const BACKOFF_MS = 30_000;
/** Connections without the key that may happen per window before new ones are refused. */
export const MAX_UNPROVED = 10;
export const UNPROVED_WINDOW_MS = 60 * 60_000;

export const savedSchema = z.object({
    origin: z.string().url(),
    token: z.string().regex(/^[A-Z0-9]{40}$/),
    accessKey: supportAccessKeySchema,
    /** Set while waiting to be approved. */
    code: z.string().max(20).nullable(),
    expiresAt: z.number(),
    owner: z.string().max(200).nullable()
});

export type SavedAccess = z.infer<typeof savedSchema>;

const pairingSchema = z.object({
    pairing: z.object({ code: z.string().min(1).max(20), token: savedSchema.shape.token, expiresAt: z.number() })
});
const offerSchema = z.object({
    sessionId: z.string().uuid(),
    viewerName: z.string().max(200),
    ticket: z.object({ token: z.string().min(1).max(1024), path: z.string().startsWith("/").max(200) }),
    binding: z.string().regex(/^https:\/\/[^\s/]{1,200}$/),
    endsAt: z.number()
});
const pollSchema = z.object({
    agent: z.discriminatedUnion("state", [
        z.object({ state: z.literal("pending") }),
        z.object({ state: z.literal("revoked") }),
        z.object({ state: z.literal("approved"), ownerName: z.string().max(200), offer: offerSchema.nullable() })
    ])
});
const refusalSchema = z.object({ error: z.string().min(1).max(400) });

export interface UnattendedDeps {
    readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
    /** False when it could not be kept safely. */
    readonly keep: (saved: SavedAccess | null) => boolean;
    readonly load: () => SavedAccess | null;
    /** The Polaris in use, or null. */
    readonly server: () => string | null;
    readonly device: () => { name: string; platform: string; };
    readonly locked: () => boolean;
    /** A help session is already running here. */
    readonly busy: () => boolean;
    readonly attend: (call: UnattendedCall) => void;
    /** End whatever unattended session is running. */
    readonly hangUp: () => void;
    readonly changed: (view: UnattendedView) => void;
    /** Why this computer cannot be left unattended, or null. */
    readonly unsupported: () => string | null;
    readonly now?: () => number;
}

export class UnattendedAgent {
    #saved: SavedAccess | null;
    #message: string | null = null;
    #timer: ReturnType<typeof setTimeout> | null = null;
    #polling = false;
    #allowing = false;
    /** Sessions already taken, so one offer is not answered twice. */
    #taken = new Set<string>();
    #unproved: number[] = [];

    constructor(private readonly deps: UnattendedDeps) {
        this.#saved = deps.load();
    }

    view(): UnattendedView {
        const saved = this.#saved;
        return {
            phase: !saved ? "off" : saved.code ? "pairing" : "on",
            code: saved?.code ? saved.code.replace(/.{4}(?=.)/g, "$&-") : null,
            accessKey: saved ? formatSupportAccessKey(saved.accessKey) : null,
            owner: saved?.owner ?? null,
            instance: saved ? new URL(saved.origin).host : null,
            message: this.#message
        };
    }

    /** The page of the Polaris in use that approves this computer, or null. */
    approvePath(): string | null {
        const saved = this.#saved;
        if (!saved?.code || saved.origin !== this.deps.server()) return null;
        return `/remote-desktops/unattended?pair=${saved.code}`;
    }

    start(): void {
        this.#schedule(0);
    }

    async allow(): Promise<void> {
        if (this.#saved || this.#allowing) return;
        const origin = this.deps.server();
        const refused = this.deps.unsupported() ?? (origin ? null : "Set up this app with your Polaris first.");
        if (refused || !origin) return this.#say(refused);
        this.#allowing = true;
        try {
            const { name, platform } = this.deps.device();
            const { pairing } = await this.#ask(origin, { op: "pair", name, platform }, pairingSchema);
            const saved: SavedAccess = {
                origin,
                token: pairing.token,
                accessKey: randomSupportKey(),
                code: pairing.code,
                expiresAt: pairing.expiresAt,
                owner: null
            };
            if (!this.deps.keep(saved)) return this.#say("This computer has no safe place to keep the key, so unattended access cannot be turned on.");
            this.#saved = saved;
            this.#message = null;
            this.#changed();
            this.#schedule(POLL_MS);
        } catch (caught) {
            this.#say(caught instanceof Refusal ? caught.message : "Polaris could not be reached. Check the connection and try again.");
        } finally {
            this.#allowing = false;
        }
    }

    /** Works offline: the token is forgotten here first, then Polaris is told if it can be. */
    turnOff(message: string | null = null): void {
        const saved = this.#saved;
        this.#forget(message);
        this.deps.hangUp();
        if (saved) void this.#ask(saved.origin, { op: "revoke", token: saved.token }, z.unknown()).catch(() => undefined);
    }

    /** One call to the server. */
    async poll(): Promise<void> {
        const saved = this.#saved;
        // Another Polaris in use: this one is left alone until the app comes back to it.
        if (!saved || this.#polling || saved.origin !== this.deps.server()) return;
        this.#polling = true;
        try {
            const { agent } = await this.#ask(saved.origin, { op: "poll", token: saved.token, locked: this.deps.locked() }, pollSchema);
            // Turned off while the server was answering.
            if (this.#saved !== saved) return;
            if (agent.state === "revoked") {
                this.#forget(saved.code ? "The code expired before it was approved. Try again." : "Unattended access was turned off in Polaris.");
                this.deps.hangUp();
                return;
            }
            if (agent.state === "pending") return;
            if (saved.code || saved.owner !== agent.ownerName) {
                this.#saved = { ...saved, code: null, owner: agent.ownerName };
                this.deps.keep(this.#saved);
                this.#message = null;
                this.#changed();
            }
            if (agent.offer) this.#take(saved, agent.offer);
        } finally {
            this.#polling = false;
        }
    }

    #take(saved: SavedAccess, offer: z.infer<typeof offerSchema>): void {
        if (this.#taken.has(offer.sessionId) || this.deps.busy()) return;
        this.#taken.add(offer.sessionId);
        if (this.#taken.size > 100) this.#taken = new Set([offer.sessionId]);
        const end = async (id: string) => {
            await this.#ask(saved.origin, { op: "end", token: saved.token, id }, z.unknown());
        };
        const now = this.deps.now?.() ?? Date.now();
        this.#unproved = this.#unproved.filter((at) => now - at < UNPROVED_WINDOW_MS);
        if (this.#unproved.length >= MAX_UNPROVED) {
            this.#say("Too many connections without the access key. New ones are refused for a while.");
            void end(offer.sessionId).catch(() => undefined);
            return;
        }
        this.deps.attend({
            origin: saved.origin,
            sessionId: offer.sessionId,
            viewerName: offer.viewerName,
            ticket: offer.ticket,
            binding: offer.binding,
            accessKey: saved.accessKey,
            end,
            done: (proved) => {
                if (!proved) this.#unproved.push(this.deps.now?.() ?? Date.now());
            }
        });
    }

    async #ask<T>(origin: string, body: object, schema: z.ZodType<T>): Promise<T> {
        const response = await this.deps.fetch(`${origin}/api/apps/remote-desktops/unattended`, {
            method: "POST",
            credentials: "omit",
            cache: "no-store",
            headers: { "content-type": "application/json", "x-polaris-unattended": "1" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(15_000)
        });
        const json: unknown = await response.json().catch(() => null);
        if (response.status === 404) throw new Refusal("This Polaris cannot do this yet. Update Polaris from Settings, and add the Remote desktops app.");
        const refusal = refusalSchema.safeParse(json);
        if (!response.ok) throw new Refusal(refusal.success ? refusal.data.error : "Polaris could not do that. Try again.");
        return schema.parse(json);
    }

    #schedule(delay: number): void {
        if (this.#timer) clearTimeout(this.#timer);
        this.#timer = null;
        if (!this.#saved) return;
        this.#timer = setTimeout(() => {
            void this.poll().then(
                () => this.#schedule(POLL_MS),
                () => this.#schedule(BACKOFF_MS)
            );
        }, delay);
    }

    #forget(message: string | null): void {
        this.#saved = null;
        this.deps.keep(null);
        if (this.#timer) clearTimeout(this.#timer);
        this.#timer = null;
        this.#message = message;
        this.#changed();
    }

    #say(message: string | null): void {
        this.#message = message;
        this.#changed();
    }

    #changed(): void {
        this.deps.changed(this.view());
    }
}

/** A sentence that may be shown as it is. */
class Refusal extends Error {}
