/**
 * The helped end of one remote-support session, as a state machine
 * (docs/remote-support-plan.md, P2). Free of Electron: `electron.ts` gives it
 * the server, the streaming page and the indicator.
 *
 * The rules it holds, and the tests check:
 * - Nothing is captured until the person at this computer presses Allow on a
 *   prompt that only appears after the other end proved it holds the code.
 * - Sharing never runs without the indicator: if it cannot be shown, the
 *   session ends.
 * - Stop, a locked screen, a sign-out or a change of Polaris ends it at once,
 *   without waiting for the server.
 */

import { SUPPORT_CODE_LIMITS, SUPPORT_UNATTENDED_RENDEZVOUS, formatSupportCode, newSupportSecret, type SupportEndReason } from "@polaris/core/support-protocol";
import { endedWords, helpActive, readHelpInput, type HelpPhase, type HelpView, type StreamConfig, type StreamEvent } from "@/shared/support";

/** How long the relay is given to report why a session ended before the server is told directly. */
export const END_MS = 3_000;
/** How long an unanswered prompt waits before it counts as Deny. */
export const CONSENT_MS = 60_000;
/** How long an unattended connection has to prove the access key. */
export const UNATTENDED_JOIN_MS = 90_000;

/**
 * A connection to this computer that nobody here has to allow: its owner turned
 * unattended access on, and the other end proves the access key shown then.
 */
export interface UnattendedCall {
    readonly origin: string;
    readonly sessionId: string;
    readonly viewerName: string;
    readonly ticket: SupportTicket;
    readonly binding: string;
    readonly accessKey: string;
    readonly end: (sessionId: string) => Promise<void>;
    /** Called once, when it is over. `proved` is whether the other end had the key. */
    readonly done: (proved: boolean) => void;
}

export interface SupportTicket {
    readonly token: string;
    readonly path: string;
}

export interface SupportApi {
    code(): Promise<{ sessionId: string; rendezvous: string; ticket: SupportTicket; binding?: string; }>;
    /** `invite` is the link's tag; only a guest's question carries it. */
    redeem(rendezvous: string, invite?: string): Promise<{ sessionId: string; issuerName: string; ticket: SupportTicket; binding?: string; }>;
    helper(sessionId: string): Promise<{ name: string; picture: string | null; } | null>;
    end(sessionId: string): Promise<void>;
}

export interface SupportStream {
    start(config: StreamConfig): Promise<void>;
    consent(decision: "allow" | "deny", mode?: "view" | "control"): void;
    capture(): Promise<void>;
    pause(paused: boolean): void;
    stop(reason: SupportEndReason): void;
}

export interface SupportIndicator {
    /** Resolves once it is on screen; false when it could not be put there. `lost` is called if it goes away on its own. */
    show(helper: string, lost: () => void): Promise<boolean>;
    pause(paused: boolean): void;
    hide(): void;
}

/** Typing for the helper, on the screen being shown. */
export interface SupportInput {
    readonly available: boolean;
    /** False when this computer cannot be typed on now; `lost` is called once if it stops being able to. */
    start(lost: (reason: "hotkey" | "helper-failed") => void): boolean;
    apply(events: unknown): void;
    release(): void;
    stop(): void;
}

export interface SupportDeps {
    /** `guest` asks without this app's sign-in: another Polaris, or nobody signed in. */
    readonly api: (origin: string, guest: boolean) => SupportApi;
    /** The other addresses the Polaris in use answers on, as learned from it. */
    readonly addresses?: () => readonly string[];
    readonly input: SupportInput;
    readonly stream: (heard: (event: StreamEvent) => void) => SupportStream;
    readonly indicator: SupportIndicator;
    /** The Polaris in use, or null before one is set. */
    readonly server: () => string | null;
    readonly device: () => { name: string; os: string; version: string; };
    readonly screenBlocked: () => boolean;
    readonly changed: (view: HelpView) => void;
    /** Bring the window with the prompt in front of whatever is being done. */
    readonly ask: () => void;
}

function socketUrl(origin: string, path: string): string {
    const url = new URL(path, origin);
    url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
    url.searchParams.set("role", "host");
    return url.toString();
}

interface Live {
    readonly api: SupportApi;
    readonly stream: SupportStream;
    readonly id: string;
    readonly origin: string;
    readonly issuer: string;
    /** The Polaris in use when it began. */
    readonly home: string | null;
    readonly unattended: UnattendedCall | null;
}

export class SupportSession {
    #phase: HelpPhase = "idle";
    #code: string | null = null;
    #instance: string | null = null;
    #helper: { name: string; picture: string | null; } | null = null;
    #message: string | null = null;
    #prefill: string | null = null;
    #live: Live | null = null;
    #timer: ReturnType<typeof setTimeout> | null = null;
    /** Set while Allow waits for the indicator. */
    #allowing = false;
    /** Bumped on every start and end, so an answer for an old session is dropped. */
    #control = false;
    #turn = 0;
    /** Bumped when the other end leaves, so a prompt is never about somebody already gone. */
    #pairing = 0;
    /** Whether the other end of the running session proved it holds the secret. */
    #proved = false;

    constructor(private readonly deps: SupportDeps) {}

    view(): HelpView {
        return {
            phase: this.#phase,
            code: this.#phase === "waiting" ? this.#code : null,
            instance: this.#instance,
            helper: this.#helper,
            controllable: this.deps.input.available,
            control: this.#control,
            message: this.#message,
            screenBlocked: this.deps.screenBlocked(),
            prefill: this.#prefill
        };
    }

    /** Whether the screen may be handed to the streaming page right now: only after Allow, and not after the end. */
    get mayCapture(): boolean {
        return this.#phase === "sharing" || this.#phase === "paused";
    }

    get active(): boolean {
        return helpActive(this.#phase);
    }

    /** The origin of the Polaris the running session goes through. */
    get origin(): string | null {
        return this.#live?.origin ?? null;
    }

    /** Whether this app moved to another Polaris since a session began. */
    get movedAway(): boolean {
        return this.#live !== null && this.#live.home !== this.deps.server();
    }

    /** A link's code is only filled in: connecting takes a press. */
    prefill(text: string): void {
        this.#prefill = text;
        this.#changed();
    }

    /** Show a code from this computer. */
    async offer(): Promise<void> {
        const home = this.deps.server();
        if (!home) return this.#say("To show a code of your own, sign in to your Polaris first. Or paste the link your helper sent.");
        await this.#begin(home, "never", async (api) => {
            const issued = await api.code();
            const secret = newSupportSecret();
            return {
                id: issued.sessionId,
                ticket: issued.ticket,
                rendezvous: issued.rendezvous,
                secret,
                binding: issued.binding,
                issuer: "",
                shown: formatSupportCode({ rendezvous: issued.rendezvous, secret })
            };
        });
    }

    /** The dashboard page that sends the shown code to somebody, or null while none is. */
    sendPath(): string | null {
        const live = this.#live;
        if (this.#phase !== "waiting" || !live || !this.#code || live.origin !== live.home) return null;
        // The digits after `#`, which no server is sent.
        return `/remote-desktops/help?send=${live.id}#${this.#code.replace(/\D/g, "")}`;
    }

    /** Join with the code or link the helper gave, with or without an account. */
    async enter(typed: string): Promise<void> {
        if (this.active) return;
        const home = this.deps.server();
        const input = readHelpInput(typed, home, this.deps.addresses?.() ?? []);
        if (!input) return this.#say("Type the nine digits your helper gave you, or paste their https link.");
        const origin = input.origin ?? home;
        if (!origin) return this.#say("Paste the whole link your helper sent, so Polaris knows where to connect.");
        const open = async (api: SupportApi) => {
            const redeemed = await api.redeem(input.code.rendezvous, input.invite ?? undefined);
            return {
                id: redeemed.sessionId,
                ticket: redeemed.ticket,
                rendezvous: input.code.rendezvous,
                secret: input.code.secret,
                binding: redeemed.binding,
                issuer: redeemed.issuerName,
                shown: null
            };
        };
        await this.#begin(origin, origin === home ? "fallback" : "always", open);
    }

    /** Take a connection made to this computer while unattended access is on. */
    async attend(call: UnattendedCall): Promise<void> {
        if (this.active || this.deps.screenBlocked()) return call.done(true);
        const api: SupportApi = {
            code: () => Promise.reject(new Error("unattended")),
            redeem: () => Promise.reject(new Error("unattended")),
            helper: () => Promise.resolve({ name: call.viewerName, picture: null }),
            end: call.end
        };
        await this.#begin(call.origin, "never", async () => ({
            id: call.sessionId,
            ticket: call.ticket,
            rendezvous: SUPPORT_UNATTENDED_RENDEZVOUS,
            secret: call.accessKey,
            binding: call.binding,
            issuer: call.viewerName,
            shown: null
        }), { api, call });
    }

    async allow(mode: "view" | "control" = "view"): Promise<void> {
        const live = this.#live;
        if (this.#phase !== "asking" || !live || this.#allowing) return;
        this.#clearTimer();
        // The indicator first: no frame may leave this computer without it on screen.
        const turn = this.#turn;
        this.#allowing = true;
        const shown = await this.deps.indicator.show(this.#helper?.name ?? "Someone", () => this.stop("stopped"));
        this.#allowing = false;
        // Denied, stopped or left while it was coming up.
        if (turn !== this.#turn) return;
        if (!shown) {
            this.stop("stopped", "Polaris could not show the sharing indicator, so nothing was shared.");
            return;
        }
        // Never more than was asked here, and only where this computer can be typed on.
        this.#control = mode === "control" && this.deps.input.available && this.deps.input.start((reason) => {
            if (turn !== this.#turn) return;
            this.stop("stopped", reason === "hotkey" ? endedWords("stopped") : "Polaris could not keep typing for your helper, so the session ended.");
        });
        this.#phase = "sharing";
        live.stream.consent("allow", this.#control ? "control" : "view");
        this.#changed();
        void live.stream.capture().catch(() => this.#captureFailed());
    }

    deny(): void {
        if (this.#phase !== "asking" || !this.#live) return;
        this.#live.stream.consent("deny");
        this.#finish("denied", endedWords("denied"));
    }

    pause(paused: boolean): void {
        if (!this.mayCapture || !this.#live) return;
        this.#phase = paused ? "paused" : "sharing";
        if (paused) this.deps.input.release();
        this.#live.stream.pause(paused);
        this.deps.indicator.pause(paused);
        this.#changed();
    }

    /** End now, whatever is running. */
    stop(reason: SupportEndReason = "stopped", message: string = endedWords(reason)): void {
        if (!this.active) return;
        this.#finish(reason, message);
    }

    /** Back to the start, after an end. */
    reset(): void {
        if (this.active) return;
        this.#phase = "idle";
        this.#message = null;
        this.#helper = null;
        this.#changed();
    }

    async #begin(
        origin: string,
        guest: "never" | "fallback" | "always",
        open: (api: SupportApi) => Promise<{
            id: string;
            ticket: SupportTicket;
            rendezvous: string;
            secret: string;
            binding: string | undefined;
            issuer: string;
            shown: string | null;
        }>,
        unattended?: { api: SupportApi; call: UnattendedCall; }
    ): Promise<void> {
        if (this.active) return;
        const home = this.deps.server();
        const turn = ++this.#turn;
        let api = unattended?.api ?? this.deps.api(origin, guest === "always");
        this.#phase = "starting";
        this.#instance = new URL(origin).host;
        this.#message = null;
        this.#helper = null;
        this.#control = false;
        this.#proved = false;
        this.#prefill = null;
        this.#changed();
        try {
            let opened;
            try {
                opened = await open(api);
            } catch (caught) {
                // Signed out on this Polaris, or in without this app: a helper's code still works as a guest.
                if (guest !== "fallback" || !(caught instanceof Error && "guestMay" in caught) || turn !== this.#turn) throw caught;
                api = this.deps.api(origin, true);
                opened = await open(api);
            }
            if (turn !== this.#turn) {
                // Stopped while the server was answering.
                await api.end(opened.id).catch(() => undefined);
                return;
            }
            const stream = this.deps.stream((event) => {
                if (turn === this.#turn) this.#heard(event);
            });
            this.#live = { api, stream, id: opened.id, origin, issuer: opened.issuer, home, unattended: unattended?.call ?? null };
            this.#code = opened.shown;
            this.#phase = "waiting";
            // Counted from here: this computer's clock and the server's may disagree.
            if (opened.shown) this.#timer = setTimeout(() => this.stop("expired"), SUPPORT_CODE_LIMITS.ttlMs);
            if (unattended) this.#timer = setTimeout(() => this.stop("expired"), UNATTENDED_JOIN_MS);
            this.#changed();
            await stream.start({
                url: socketUrl(origin, opened.ticket.path),
                token: opened.ticket.token,
                secret: opened.secret,
                rendezvous: opened.rendezvous,
                session: opened.id,
                origin: opened.binding ?? origin,
                ...this.deps.device()
            });
        } catch (caught) {
            if (turn !== this.#turn) return;
            const message = caught instanceof Error && caught.name === "SupportRefusal" ? caught.message : "Polaris could not be reached. Check the connection and try again.";
            this.#finish("protocol", message);
            // It never got as far as a session, so `#finish` had nothing to report.
            unattended?.call.done(true);
        }
    }

    #heard(event: StreamEvent): void {
        const live = this.#live;
        if (!live) return;
        switch (event.type) {
            case "authenticated":
                this.#proved = true;
                if (live.unattended) this.#admit(live.issuer);
                else void this.#askPerson(live);
                return;
            case "peer-left":
                // Whoever comes back proves the code and is asked about again.
                this.#pairing += 1;
                if (this.#phase === "asking" || this.mayCapture) this.#finish("peer_left", endedWords("peer_left"));
                return;
            case "closed":
                this.#finish(event.reason === "lost" ? "stopped" : event.reason, endedWords(event.reason));
                return;
            case "capture-failed":
                this.#captureFailed();
                return;
            case "display":
                return;
            case "input":
                if (this.#control && this.#phase === "sharing") this.deps.input.apply(event.events);
                return;
        }
    }

    /** The access key was the consent: share, with the indicator up as ever. */
    #admit(viewer: string): void {
        if (this.#phase !== "waiting") return;
        this.#clearTimer();
        this.#helper = { name: viewer, picture: null };
        this.#phase = "asking";
        void this.allow("control");
    }

    async #askPerson(live: Live): Promise<void> {
        if (this.#phase !== "waiting") return;
        const turn = this.#turn;
        const pairing = this.#pairing;
        // Who it is comes from this Polaris, never from what the other end says about itself.
        const helper = await live.api.helper(live.id).catch(() => null);
        if (turn !== this.#turn || pairing !== this.#pairing || this.#phase !== "waiting") return;
        this.#clearTimer();
        this.#helper = helper ?? { name: live.issuer || "Someone with your code", picture: null };
        this.#phase = "asking";
        this.#timer = setTimeout(() => this.deny(), CONSENT_MS);
        this.#changed();
        this.deps.ask();
    }

    #captureFailed(): void {
        if (!this.mayCapture) return;
        this.stop("stopped", "Polaris could not record the screen, so the session ended. Nothing more is being shared.");
    }

    #finish(reason: SupportEndReason, message: string): void {
        const live = this.#live;
        this.#turn += 1;
        this.#live = null;
        this.#clearTimer();
        this.#phase = "ended";
        this.#code = null;
        this.#message = message;
        this.#control = false;
        this.deps.input.stop();
        this.deps.indicator.hide();
        if (live) {
            live.stream.stop(reason);
            // The relay hears the goodbye and records the real reason; this is for when it could not.
            setTimeout(() => void live.api.end(live.id).catch(() => undefined), END_MS);
            live.unattended?.done(this.#proved);
        }
        this.#changed();
    }

    #say(message: string): void {
        this.#phase = "ended";
        this.#message = message;
        this.#changed();
    }

    #clearTimer(): void {
        if (this.#timer) clearTimeout(this.#timer);
        this.#timer = null;
    }

    #changed(): void {
        this.deps.changed(this.view());
    }
}
