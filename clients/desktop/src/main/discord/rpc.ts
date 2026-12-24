/**
 * One connection to Discord's local RPC: the handshake, commands matched to
 * their answers by nonce, events, and the sign-in (AUTHORIZE, the token
 * exchange and AUTHENTICATE, refreshing a stale token first).
 *
 * The protocol as Discord documents it (discord.com/developers/docs/topics/rpc)
 * and as StreamDeck-Discord (github.com/fredemmott/StreamDeck-Discord) and
 * Macro Deck's Discord plugin (github.com/RecklessBoon/Macro-Deck-Discord-Plugin)
 * run it: each person brings their own Discord application, since the voice
 * scopes are granted only to an application's owner and testers.
 */

import { randomUUID } from "node:crypto";
import { encodeFrame, FrameReader, OP, type PipeSocket } from "@/main/discord/ipc";

const COMMAND_MS = 10_000;
/** The Authorize window waits on a person. */
const AUTHORIZE_MS = 120_000;
/** A token this close to its end is refreshed before it is used. */
const REFRESH_MARGIN_MS = 24 * 60 * 60 * 1000;

/** An answer Discord sent as an ERROR, with its code (4009 is a token it does not take, 5000 a declined Authorize). */
export class RpcError extends Error {
    constructor(readonly code: number, message: string) {
        super(message);
        this.name = "RpcError";
    }
}

export interface Dispatch {
    readonly evt: string;
    readonly data: unknown;
}

interface Waiting {
    resolve(data: unknown): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
}

/** A frame's JSON as Discord sends it; anything else in it is ignored. */
interface Payload {
    cmd?: unknown;
    evt?: unknown;
    nonce?: unknown;
    data?: unknown;
}

export class DiscordRpc {
    private readonly reader = new FrameReader();
    private readonly waiting = new Map<string, Waiting>();
    private ready: Waiting | null = null;
    private closed = false;
    private readonly dispatchListeners = new Set<(event: Dispatch) => void>();
    private readonly closeListeners = new Set<() => void>();

    constructor(private readonly socket: PipeSocket, private readonly newNonce: () => string = randomUUID) {
        socket.on("data", (chunk) => this.receive(chunk));
        socket.on("close", () => this.end(new Error("Discord closed the connection")));
        socket.on("error", (error) => this.end(error));
    }

    /** HANDSHAKE, answered by the READY dispatch: the signed-in user Discord reports. */
    handshake(clientId: string, timeoutMs = COMMAND_MS): Promise<unknown> {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.ready = null;
                reject(new Error("Discord did not answer the handshake"));
            }, timeoutMs);
            this.ready = { resolve, reject, timer };
            this.socket.write(encodeFrame(OP.handshake, { v: 1, client_id: clientId }));
        });
    }

    /** A command, resolved with its `data` or rejected with the RpcError Discord answered. */
    command(cmd: string, args: Record<string, unknown> = {}, extra: { evt?: string; timeoutMs?: number; } = {}): Promise<unknown> {
        if (this.closed) return Promise.reject(new Error("not connected"));
        const nonce = this.newNonce();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.waiting.delete(nonce);
                reject(new Error(`Discord did not answer ${cmd}`));
            }, extra.timeoutMs ?? COMMAND_MS);
            this.waiting.set(nonce, { resolve, reject, timer });
            this.socket.write(encodeFrame(OP.frame, { cmd, args, nonce, ...(extra.evt ? { evt: extra.evt } : {}) }));
        });
    }

    subscribe(evt: string, args: Record<string, unknown> = {}): Promise<unknown> {
        return this.command("SUBSCRIBE", args, { evt });
    }

    onDispatch(listener: (event: Dispatch) => void): () => void {
        this.dispatchListeners.add(listener);
        return () => this.dispatchListeners.delete(listener);
    }

    onClose(listener: () => void): void {
        this.closeListeners.add(listener);
    }

    get isClosed(): boolean {
        return this.closed;
    }

    close(): void {
        if (this.closed) return;
        try {
            this.socket.write(encodeFrame(OP.close, {}));
        } catch {
            // Already gone.
        }
        this.socket.destroy();
        this.end(new Error("closed"));
    }

    private receive(chunk: Buffer): void {
        let frames;
        try {
            frames = this.reader.push(chunk);
        } catch (error) {
            this.socket.destroy();
            this.end(error instanceof Error ? error : new Error(String(error)));
            return;
        }
        for (const frame of frames) {
            if (frame.op === OP.ping) this.socket.write(encodeFrame(OP.pong, frame.payload));
            else if (frame.op === OP.close) {
                const said = frame.payload as { code?: unknown; message?: unknown; } | null;
                const error = new RpcError(typeof said?.code === "number" ? said.code : 0, typeof said?.message === "string" ? said.message : "Discord closed the connection");
                this.socket.destroy();
                this.end(error);
            } else if (frame.op === OP.frame) this.message((frame.payload ?? {}) as Payload);
        }
    }

    private message(payload: Payload): void {
        const nonce = typeof payload.nonce === "string" ? payload.nonce : null;
        const evt = typeof payload.evt === "string" ? payload.evt : null;
        if (nonce && this.waiting.has(nonce)) {
            const waiting = this.waiting.get(nonce)!;
            this.waiting.delete(nonce);
            clearTimeout(waiting.timer);
            if (evt === "ERROR") {
                const data = (payload.data ?? {}) as { code?: unknown; message?: unknown; };
                waiting.reject(new RpcError(typeof data.code === "number" ? data.code : 0, typeof data.message === "string" ? data.message : "error"));
            } else waiting.resolve(payload.data ?? null);
            return;
        }
        if (payload.cmd !== "DISPATCH" || !evt) return;
        if (evt === "READY" && this.ready) {
            const ready = this.ready;
            this.ready = null;
            clearTimeout(ready.timer);
            ready.resolve(payload.data ?? null);
            return;
        }
        for (const listener of this.dispatchListeners) listener({ evt, data: payload.data ?? null });
    }

    private end(error: Error): void {
        if (this.closed) return;
        this.closed = true;
        const pending = [...this.waiting.values(), ...(this.ready ? [this.ready] : [])];
        this.waiting.clear();
        this.ready = null;
        for (const waiting of pending) {
            clearTimeout(waiting.timer);
            waiting.reject(error);
        }
        for (const listener of this.closeListeners) listener();
    }
}

/** What is kept between runs, encrypted (`credentials.ts`). */
export interface DiscordTokens {
    readonly accessToken: string;
    readonly refreshToken: string | null;
    /** Epoch ms. */
    readonly expiresAt: number;
}

/** Discord's token endpoint, as a function: a form in, the parsed JSON out, throwing on a refusal. */
export type TokenExchange = (form: Readonly<Record<string, string>>) => Promise<unknown>;

export const DISCORD_TOKEN_URL = "https://discord.com/api/oauth2/token";

/** Why a sign-in stopped, for the page to word. */
export class SignInError extends Error {
    constructor(readonly reason: "declined" | "bad-secret" | "bad-client" | "no-access" | "needs-authorize" | "offline", message: string) {
        super(message);
        this.name = "SignInError";
    }
}

function readTokens(raw: unknown, now: number): DiscordTokens {
    const value = (raw ?? {}) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; };
    if (typeof value.access_token !== "string" || !value.access_token) throw new SignInError("bad-secret", "Discord sent no access token");
    const seconds = typeof value.expires_in === "number" && value.expires_in > 0 ? value.expires_in : 7 * 24 * 60 * 60;
    return { accessToken: value.access_token, refreshToken: typeof value.refresh_token === "string" && value.refresh_token ? value.refresh_token : null, expiresAt: now + seconds * 1000 };
}

export interface SignInOptions {
    readonly clientId: string;
    readonly secret: string;
    readonly scopes: readonly string[];
    readonly tokens: DiscordTokens | null;
    readonly exchange: TokenExchange;
    /** Whether Discord may show its Authorize window: only when the person pressed Connect, never on a background reconnect. */
    readonly interactive: boolean;
    readonly now?: () => number;
}

/**
 * Signs the connection in and answers the tokens now in use (new ones to keep
 * whenever they changed). The order StreamDeck-Discord follows: a kept token
 * first; a refused or stale one refreshed; with no way left, AUTHORIZE again,
 * which only an interactive sign-in may do.
 */
export async function signIn(rpc: DiscordRpc, options: SignInOptions): Promise<{ tokens: DiscordTokens; user: unknown; }> {
    const now = options.now ?? Date.now;
    const base = { client_id: options.clientId, client_secret: options.secret };
    const exchange = async (form: Record<string, string>) => {
        try {
            return readTokens(await options.exchange({ ...base, ...form }), now());
        } catch (error) {
            if (error instanceof SignInError) throw error;
            const status = (error as { status?: unknown; }).status;
            if (status === 401 || status === 400) throw new SignInError("bad-secret", "Discord refused the client secret or the code");
            throw new SignInError("offline", "Could not reach Discord to get a token");
        }
    };
    const authenticate = async (tokens: DiscordTokens) => {
        const data = (await rpc.command("AUTHENTICATE", { access_token: tokens.accessToken })) as { user?: unknown; } | null;
        return { tokens, user: data?.user ?? null };
    };

    let tokens = options.tokens;
    if (tokens && tokens.refreshToken && tokens.expiresAt - REFRESH_MARGIN_MS <= now()) {
        tokens = await exchange({ grant_type: "refresh_token", refresh_token: tokens.refreshToken }).catch((error: unknown) => {
            if (error instanceof SignInError && error.reason === "offline") throw error;
            return null;
        });
    }
    if (tokens) {
        try {
            return await authenticate(tokens);
        } catch (error) {
            if (!(error instanceof RpcError)) throw error;
            // A token Discord no longer takes: refreshed once, then Authorize.
            if (tokens.refreshToken) {
                const fresh = await exchange({ grant_type: "refresh_token", refresh_token: tokens.refreshToken }).catch(() => null);
                if (fresh) return authenticate(fresh);
            }
        }
    }
    if (!options.interactive) throw new SignInError("needs-authorize", "Discord needs to be authorized again");
    let code: string;
    try {
        const data = (await rpc.command("AUTHORIZE", { client_id: options.clientId, scopes: [...options.scopes] }, { timeoutMs: AUTHORIZE_MS })) as { code?: unknown; } | null;
        if (typeof data?.code !== "string" || !data.code) throw new SignInError("declined", "Discord sent no code");
        code = data.code;
    } catch (error) {
        if (error instanceof RpcError) {
            if (error.code === 4007) throw new SignInError("bad-client", error.message);
            // 5000: the person said no, or the application may not use these scopes (not its owner or a tester).
            throw new SignInError(error.code === 5000 && /scope|access|tester|approved/i.test(error.message) ? "no-access" : "declined", error.message);
        }
        throw error;
    }
    return authenticate(await exchange({ grant_type: "authorization_code", code }));
}
