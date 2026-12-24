/**
 * Discord controlled through its local RPC (docs/discord-local-rpc.md): what
 * the page, a device plugin and a custom action may ask of it, checked here
 * before the main process acts on it.
 *
 * Shared by the main process and the preload; nothing here touches the system.
 */

import { z } from "zod";

/** A Discord id (a snowflake); the default soundboard sounds use guild "0". */
export const discordIdSchema = z.string().regex(/^\d{1,20}$/);

/** What turning something on, off or over means for mute and deafen. */
export const discordSwitchSchema = z.enum(["on", "off", "toggle"]);

/** One thing a button can make Discord do. */
export const discordActionSchema = z.discriminatedUnion("op", [
    z.object({ op: z.literal("mute"), to: discordSwitchSchema }),
    z.object({ op: z.literal("deafen"), to: discordSwitchSchema }),
    /** Held: true on press, false on release. */
    z.object({ op: z.literal("pushToTalk"), active: z.boolean() }),
    z.object({ op: z.literal("join"), channelId: discordIdSchema }),
    z.object({ op: z.literal("leave") }),
    z.object({ op: z.literal("sound"), soundId: discordIdSchema, guildId: discordIdSchema })
]);

export type DiscordAction = z.infer<typeof discordActionSchema>;

/** How the connection stands, as the page and the device show it. */
export type DiscordStatus =
    /** No Discord application entered: buttons press the keyboard shortcuts. */
    | { readonly state: "off"; }
    /** Entered, Discord is not open or not answering yet: shortcuts until it is. */
    | { readonly state: "waiting"; readonly clientId: string; readonly reason: DiscordProblem | null; }
    /** Discord shows its "Authorize" window. */
    | { readonly state: "authorizing"; readonly clientId: string; }
    | { readonly state: "connected"; readonly clientId: string; readonly user: string | null; readonly voice: DiscordVoice; };

/** Why the last attempt did not connect, in terms the page words for the reader. */
export type DiscordProblem = "not-running" | "declined" | "bad-secret" | "bad-client" | "no-access" | "offline" | "unsafe-storage" | "failed";

/** The voice state the device shows. */
export interface DiscordVoice {
    readonly mute: boolean;
    readonly deaf: boolean;
    readonly pushToTalk: boolean;
    /** The voice channel Discord is in, or null. */
    readonly channelId: string | null;
}

export interface DiscordVoiceChannel {
    readonly id: string;
    readonly name: string;
    readonly guildId: string;
    readonly guildName: string;
}

export interface DiscordSound {
    readonly soundId: string;
    readonly guildId: string;
    readonly name: string;
    readonly emoji: string | null;
}

/** What the page asks the main process over the `discord` channel. */
export const discordRequestSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("status") }),
    z.object({
        kind: z.literal("connect"),
        clientId: discordIdSchema,
        // The secret Discord shows is 32 characters; room for a longer one, never a paste of a page.
        secret: z.string().trim().min(16).max(128).regex(/^[\w-]+$/)
    }),
    z.object({ kind: z.literal("disconnect") }),
    z.object({ kind: z.literal("channels") }),
    z.object({ kind: z.literal("sounds") }),
    z.object({ kind: z.literal("run"), action: discordActionSchema })
]);

export type DiscordRequest = z.infer<typeof discordRequestSchema>;

/** The redirect address the guide asks to add in the developer portal; the portal asks for one on an OAuth2 application (Macro Deck's Discord plugin uses the same). */
export const DISCORD_REDIRECT_URI = "https://127.0.0.1";

/** The scopes asked for: voice read and write, and identify so Discord asks once instead of twice. */
export const DISCORD_SCOPES = ["rpc", "rpc.voice.read", "rpc.voice.write", "identify"] as const;
