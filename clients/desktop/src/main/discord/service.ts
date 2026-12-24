/**
 * Discord on this computer, for the page, the device plugins and the custom
 * actions: one connection to its local RPC, opened on demand with the Discord
 * application the person entered, and the voice state it reports kept live.
 *
 * - The client secret and the tokens are kept only here, encrypted by the
 *   operating system (`credentials.ts`); none of it goes to a Polaris server.
 * - A background (re)connect never shows Discord's Authorize window: only the
 *   person pressing Connect does. A token Discord stops taking is refreshed.
 * - While it is not connected, `run` answers false and the caller falls back
 *   to the keyboard shortcuts, saying so (`status().state` is not "connected").
 *
 * Everything that touches the system is passed in, so it is tested with fakes.
 */

import type { PipeSocket } from "@/main/discord/ipc";
import { DiscordRpc, RpcError, signIn, SignInError, type DiscordTokens, type TokenExchange } from "@/main/discord/rpc";
import { DISCORD_SCOPES, type DiscordAction, type DiscordProblem, type DiscordSound, type DiscordStatus, type DiscordVoice, type DiscordVoiceChannel } from "@/shared/discord";

/** What is kept, encrypted, between runs. */
export interface DiscordCredentials {
    readonly clientId: string;
    readonly secret: string;
    readonly tokens: DiscordTokens | null;
}

export interface DiscordServiceDeps {
    /** The kept credentials, or null. */
    load(): DiscordCredentials | null;
    /** Keep them; false when they cannot be kept encrypted here. */
    save(credentials: DiscordCredentials | null): boolean;
    /** The pipe to Discord, or null when it is not running. */
    open(): Promise<PipeSocket | null>;
    exchange: TokenExchange;
    onChange?(status: DiscordStatus): void;
    now?(): number;
}

/** Discord channel types that hold voice: a voice channel and a stage. */
const VOICE_TYPES = new Set([2, 13]);
/** After a failed background connect, the next try waits this long, so a press with Discord closed costs nothing. */
const RETRY_MS = 15_000;
const MAX_GUILDS = 200;
const MAX_CHANNELS = 500;
const MAX_SOUNDS = 500;

const QUIET: DiscordVoice = { mute: false, deaf: false, pushToTalk: false, channelId: null };

function readVoice(data: unknown, before: DiscordVoice): DiscordVoice {
    const value = (data ?? {}) as { mute?: unknown; deaf?: unknown; mode?: { type?: unknown; }; };
    return {
        mute: typeof value.mute === "boolean" ? value.mute : before.mute,
        deaf: typeof value.deaf === "boolean" ? value.deaf : before.deaf,
        pushToTalk: typeof value.mode?.type === "string" ? value.mode.type === "PUSH_TO_TALK" : before.pushToTalk,
        channelId: before.channelId
    };
}

function problemOf(error: unknown): DiscordProblem {
    if (error instanceof SignInError) return error.reason === "needs-authorize" ? "declined" : error.reason;
    if (error instanceof RpcError && error.code === 4000) return "bad-client";
    return "failed";
}

export class DiscordService {
    private rpc: DiscordRpc | null = null;
    private connecting: Promise<boolean> | null = null;
    private voice: DiscordVoice = QUIET;
    private user: string | null = null;
    private authorizing = false;
    private problem: DiscordProblem | null = null;
    private failedAt = -Infinity;

    /** The credentials as last read or kept: read from disk once, since `status()` is asked every second by a device's call page. */
    private cached: { value: DiscordCredentials | null } | null = null;

    constructor(private readonly deps: DiscordServiceDeps) {}

    private kept(): DiscordCredentials | null {
        this.cached ??= { value: this.deps.load() };
        return this.cached.value;
    }

    private keep(credentials: DiscordCredentials | null): boolean {
        const kept = this.deps.save(credentials);
        if (kept) this.cached = { value: credentials };
        return kept;
    }

    status(): DiscordStatus {
        const kept = this.kept();
        if (!kept) return { state: "off" };
        if (this.rpc && !this.rpc.isClosed && !this.authorizing) return { state: "connected", clientId: kept.clientId, user: this.user, voice: this.voice };
        if (this.authorizing) return { state: "authorizing", clientId: kept.clientId };
        return { state: "waiting", clientId: kept.clientId, reason: this.problem };
    }

    /** The person pressed Connect: keep the application, then sign in, Discord's Authorize window included. */
    async connect(clientId: string, secret: string): Promise<DiscordStatus> {
        const kept = this.kept();
        const same = kept?.clientId === clientId && kept.secret === secret;
        if (!this.keep({ clientId, secret, tokens: same ? kept.tokens : null })) {
            this.problem = "unsafe-storage";
            return { state: "off" };
        }
        if (!same) this.drop();
        await this.ensure(true);
        return this.status();
    }

    /** Forget the application and its tokens: buttons go back to the keyboard shortcuts. */
    disconnect(): DiscordStatus {
        this.keep(null);
        this.drop();
        this.problem = null;
        this.changed();
        return this.status();
    }

    /** Runs one action; false when Discord is not connected (the caller presses the shortcut) or refused it. */
    async run(action: DiscordAction): Promise<boolean> {
        if (!(await this.ensure(false)) || !this.rpc) return false;
        const rpc = this.rpc;
        try {
            switch (action.op) {
                case "mute":
                case "deafen": {
                    const key = action.op === "mute" ? "mute" : "deaf";
                    if (action.to === "toggle") this.voice = readVoice(await rpc.command("GET_VOICE_SETTINGS"), this.voice);
                    const next = action.to === "toggle" ? !this.voice[key] : action.to === "on";
                    this.voice = readVoice(await rpc.command("SET_VOICE_SETTINGS", { [key]: next }), this.voice);
                    break;
                }
                case "pushToTalk":
                    await rpc.command("PUSH_TO_TALK", { active: action.active });
                    break;
                case "join":
                    await this.join(rpc, action.channelId);
                    break;
                case "leave":
                    await rpc.command("SELECT_VOICE_CHANNEL", { channel_id: null });
                    this.voice = { ...this.voice, channelId: null };
                    break;
                case "sound":
                    // Discord plays a sound only in a voice channel; out of one it answers an error.
                    await rpc.command("PLAY_SOUNDBOARD_SOUND", { sound_id: action.soundId, guild_id: action.guildId });
                    break;
            }
            this.changed();
            return true;
        } catch {
            return false;
        }
    }

    /** The voice channels of every server the person is in, for a picker; empty when not connected. */
    async voiceChannels(): Promise<DiscordVoiceChannel[]> {
        if (!(await this.ensure(false)) || !this.rpc) return [];
        const rpc = this.rpc;
        const guilds = ((await rpc.command("GET_GUILDS")) as { guilds?: { id?: unknown; name?: unknown; }[]; } | null)?.guilds ?? [];
        const channels: DiscordVoiceChannel[] = [];
        for (const guild of guilds.slice(0, MAX_GUILDS)) {
            if (typeof guild.id !== "string") continue;
            const listed = ((await rpc.command("GET_CHANNELS", { guild_id: guild.id }).catch(() => null)) as { channels?: { id?: unknown; name?: unknown; type?: unknown; }[]; } | null)?.channels ?? [];
            for (const channel of listed) {
                if (typeof channel.id === "string" && typeof channel.type === "number" && VOICE_TYPES.has(channel.type)) {
                    channels.push({ id: channel.id, name: typeof channel.name === "string" ? channel.name : channel.id, guildId: guild.id, guildName: typeof guild.name === "string" ? guild.name : guild.id });
                }
            }
            if (channels.length >= MAX_CHANNELS) break;
        }
        return channels.slice(0, MAX_CHANNELS);
    }

    /**
     * The soundboard sounds Discord offers this person (its own and those of
     * their servers). GET_SOUNDBOARD_SOUNDS is not in Discord's public RPC
     * documentation, but it is in the client's command table and Discord
     * plugins for other decks use it; an older Discord that lacks it answers
     * an error, read here as no sounds.
     */
    async sounds(): Promise<DiscordSound[]> {
        if (!(await this.ensure(false)) || !this.rpc) return [];
        const data = await this.rpc.command("GET_SOUNDBOARD_SOUNDS").catch(() => null);
        const list = Array.isArray(data) ? data : [];
        const sounds: DiscordSound[] = [];
        for (const item of list.slice(0, MAX_SOUNDS) as { sound_id?: unknown; guild_id?: unknown; name?: unknown; emoji_name?: unknown; }[]) {
            if (typeof item.sound_id !== "string" || !/^\d{1,20}$/.test(item.sound_id)) continue;
            const guildId = typeof item.guild_id === "string" && /^\d{1,20}$/.test(item.guild_id) ? item.guild_id : "0";
            sounds.push({ soundId: item.sound_id, guildId, name: typeof item.name === "string" ? item.name.slice(0, 80) : item.sound_id, emoji: typeof item.emoji_name === "string" ? item.emoji_name.slice(0, 16) : null });
        }
        return sounds;
    }

    private async join(rpc: DiscordRpc, channelId: string): Promise<void> {
        try {
            await rpc.command("SELECT_VOICE_CHANNEL", { channel_id: channelId });
        } catch (error) {
            // 5003: already in another channel. The person pressed a button for this one, which is the consent `force` asks for.
            if (!(error instanceof RpcError) || error.code !== 5003) throw error;
            await rpc.command("SELECT_VOICE_CHANNEL", { channel_id: channelId, force: true });
        }
        this.voice = { ...this.voice, channelId };
    }

    /** Connected, connecting now when it is not; a background try is skipped for RETRY_MS after one failed. */
    private ensure(interactive: boolean): Promise<boolean> {
        if (this.rpc && !this.rpc.isClosed) return Promise.resolve(true);
        if (this.connecting) return this.connecting;
        const now = (this.deps.now ?? Date.now)();
        if (!interactive && now - this.failedAt < RETRY_MS) return Promise.resolve(false);
        this.connecting = this.open(interactive).finally(() => {
            this.connecting = null;
        });
        return this.connecting;
    }

    private async open(interactive: boolean): Promise<boolean> {
        const kept = this.kept();
        if (!kept) return false;
        const fail = (problem: DiscordProblem) => {
            this.problem = problem;
            this.failedAt = (this.deps.now ?? Date.now)();
            this.authorizing = false;
            this.changed();
            return false;
        };
        const socket = await this.deps.open().catch(() => null);
        if (!socket) return fail("not-running");
        const rpc = new DiscordRpc(socket);
        try {
            await rpc.handshake(kept.clientId);
            if (interactive && !kept.tokens) {
                this.authorizing = true;
                this.changed();
            }
            const { tokens, user } = await signIn(rpc, { clientId: kept.clientId, secret: kept.secret, scopes: DISCORD_SCOPES, tokens: kept.tokens, exchange: this.deps.exchange, interactive, ...(this.deps.now ? { now: this.deps.now } : {}) });
            if (tokens !== kept.tokens) this.keep({ ...kept, tokens });
            const named = (user ?? {}) as { global_name?: unknown; username?: unknown; };
            this.user = typeof named.global_name === "string" && named.global_name ? named.global_name : typeof named.username === "string" ? named.username : null;
            this.voice = readVoice(await rpc.command("GET_VOICE_SETTINGS"), QUIET);
            const selected = (await rpc.command("GET_SELECTED_VOICE_CHANNEL").catch(() => null)) as { id?: unknown; } | null;
            this.voice = { ...this.voice, channelId: typeof selected?.id === "string" ? selected.id : null };
            rpc.onDispatch(({ evt, data }) => {
                if (evt === "VOICE_SETTINGS_UPDATE") this.voice = readVoice(data, this.voice);
                else if (evt === "VOICE_CHANNEL_SELECT") {
                    const id = (data as { channel_id?: unknown; } | null)?.channel_id;
                    this.voice = { ...this.voice, channelId: typeof id === "string" ? id : null };
                } else return;
                this.changed();
            });
            await rpc.subscribe("VOICE_SETTINGS_UPDATE");
            await rpc.subscribe("VOICE_CHANNEL_SELECT");
            rpc.onClose(() => {
                if (this.rpc === rpc) {
                    this.rpc = null;
                    this.problem = "not-running";
                    this.changed();
                }
            });
            this.rpc = rpc;
            this.authorizing = false;
            this.problem = null;
            this.changed();
            return true;
        } catch (error) {
            rpc.close();
            return fail(problemOf(error));
        }
    }

    private drop(): void {
        const rpc = this.rpc;
        this.rpc = null;
        this.voice = QUIET;
        this.user = null;
        rpc?.close();
    }

    private changed(): void {
        this.deps.onChange?.(this.status());
    }
}
