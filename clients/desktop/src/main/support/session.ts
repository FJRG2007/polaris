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

import { SUPPORT_CODE_LIMITS, formatSupportCode, newSupportSecret, type SupportEndReason } from "@polaris/core/support-protocol";
import { endedWords, helpActive, readHelpInput, type HelpPhase, type HelpView, type StreamConfig, type StreamEvent } from "@/shared/support";

/** How long the relay is given to report why a session ended before the server is told directly. */
export const END_MS = 3_000;
/** How long an unanswered prompt waits before it counts as Deny. */
export const CONSENT_MS = 60_000;

export interface SupportTicket {
    readonly token: string;
    readonly path: string;
}

export interface SupportApi {
    code(): Promise<{ sessionId: string; rendezvous: string; ticket: SupportTicket; }>;
    redeem(rendezvous: string): Promise<{ sessionId: string; issuerName: string; ticket: SupportTicket; }>;
    helper(sessionId: string): Promise<{ name: string; picture: string | null; } | null>;
    end(sessionId: string): Promise<void>;
}

export interface SupportStream {
    start(config: StreamConfig): Promise<void>;
    consent(decision: "allow" | "deny"): void;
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

export interface SupportDeps {
    readonly api: (origin: string) => SupportApi;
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
    #turn = 0;
    /** Bumped when the other end leaves, so a prompt is never about somebody already gone. */
    #pairing = 0;

    constructor(private readonly deps: SupportDeps) {}

    view(): HelpView {
        return {
            phase: this.#phase,
            code: this.#phase === "waiting" ? this.#code : null,
            instance: this.#instance,
            helper: this.#helper,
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

    /** A link's code is only filled in: connecting takes a press. */
    prefill(text: string): void {
        this.#prefill = text;
        this.#changed();
    }

    /** Show a code from this computer. */
    async offer(): Promise<void> {
        await this.#begin(async (api) => {
            const issued = await api.code();
            const secret = newSupportSecret();
            return {
                id: issued.sessionId,
                ticket: issued.ticket,
                rendezvous: issued.rendezvous,
                secret,
                issuer: "",
                shown: formatSupportCode({ rendezvous: issued.rendezvous, secret })
            };
        });
    }

    /** Join with the code or link the helper gave. */
    async enter(typed: string): Promise<void> {
        if (this.active) return;
        const input = readHelpInput(typed, this.deps.server());
        if (!input) return this.#say("Type the nine digits your helper gave you, or paste their link.");
        if (input.kind === "elsewhere") {
            return this.#say(`That link is for ${input.host}. Open that Polaris here first, then try again.`);
        }
        await this.#begin(async (api) => {
            const redeemed = await api.redeem(input.code.rendezvous);
            return {
                id: redeemed.sessionId,
                ticket: redeemed.ticket,
                rendezvous: input.code.rendezvous,
                secret: input.code.secret,
                issuer: redeemed.issuerName,
                shown: null
            };
        });
    }

    async allow(): Promise<void> {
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
        this.#phase = "sharing";
        live.stream.consent("allow");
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
        open: (api: SupportApi) => Promise<{
            id: string;
            ticket: SupportTicket;
            rendezvous: string;
            secret: string;
            issuer: string;
            shown: string | null;
        }>
    ): Promise<void> {
        if (this.active) return;
        const origin = this.deps.server();
        if (!origin) return this.#say("Open your Polaris and sign in first, then ask for help from here.");
        const turn = ++this.#turn;
        const api = this.deps.api(origin);
        this.#phase = "starting";
        this.#instance = new URL(origin).host;
        this.#message = null;
        this.#helper = null;
        this.#prefill = null;
        this.#changed();
        try {
            const opened = await open(api);
            if (turn !== this.#turn) {
                // Stopped while the server was answering.
                await api.end(opened.id).catch(() => undefined);
                return;
            }
            const stream = this.deps.stream((event) => {
                if (turn === this.#turn) this.#heard(event);
            });
            this.#live = { api, stream, id: opened.id, origin, issuer: opened.issuer };
            this.#code = opened.shown;
            this.#phase = "waiting";
            // Counted from here: this computer's clock and the server's may disagree.
            if (opened.shown) this.#timer = setTimeout(() => this.stop("expired"), SUPPORT_CODE_LIMITS.ttlMs);
            this.#changed();
            await stream.start({
                url: socketUrl(origin, opened.ticket.path),
                token: opened.ticket.token,
                secret: opened.secret,
                rendezvous: opened.rendezvous,
                session: opened.id,
                origin,
                ...this.deps.device()
            });
        } catch (caught) {
            if (turn !== this.#turn) return;
            const message = caught instanceof Error && caught.name === "SupportRefusal" ? caught.message : "Polaris could not be reached. Check the connection and try again.";
            this.#finish("protocol", message);
        }
    }

    #heard(event: StreamEvent): void {
        const live = this.#live;
        if (!live) return;
        switch (event.type) {
            case "authenticated":
                void this.#askPerson(live);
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
        }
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
        this.deps.indicator.hide();
        if (live) {
            live.stream.stop(reason);
            // The relay hears the goodbye and records the real reason; this is for when it could not.
            setTimeout(() => void live.api.end(live.id).catch(() => undefined), END_MS);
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
