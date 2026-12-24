import { FakeDiscord } from "./fake-discord";
import { describe, expect, it } from "vitest";
import { DiscordService, type DiscordCredentials } from "@/main/discord/service";

const NOW = 1_800_000_000_000;
const SECRET = "s".repeat(32);

function setup(options: { running?: boolean; kept?: DiscordCredentials | null; canKeep?: boolean; } = {}) {
    let kept: DiscordCredentials | null = options.kept ?? null;
    const fake = new FakeDiscord();
    fake.script.set("AUTHORIZE", { data: { code: "code-1" } });
    fake.script.set("AUTHENTICATE", { data: { user: { username: "fixture-user", global_name: "Fixture" } } });
    fake.script.set("GET_VOICE_SETTINGS", { data: { mute: false, deaf: false, mode: { type: "VOICE_ACTIVITY" } } });
    fake.script.set("GET_SELECTED_VOICE_CHANNEL", { data: null });
    let opened = 0;
    let time = NOW;
    const service = new DiscordService({
        load: () => kept,
        save: (next) => {
            if (options.canKeep === false && next) return false;
            kept = next;
            return true;
        },
        open: async () => {
            opened++;
            return options.running === false ? null : fake;
        },
        exchange: async () => ({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 604800 }),
        now: () => time
    });
    return { service, fake, kept: () => kept, opened: () => opened, advance: (ms: number) => (time += ms) };
}

describe("DiscordService", () => {
    it("is off with nothing entered, and a press answers false so the shortcut runs", async () => {
        const { service, opened } = setup();
        expect(service.status()).toEqual({ state: "off" });
        expect(await service.run({ op: "mute", to: "toggle" })).toBe(false);
        expect(opened()).toBe(0);
    });

    it("connects, keeps the tokens, and follows the voice state", async () => {
        const { service, fake, kept } = setup();
        const status = await service.connect("42", SECRET);
        expect(status).toMatchObject({ state: "connected", clientId: "42", user: "Fixture", voice: { mute: false, deaf: false, channelId: null } });
        expect(kept()?.tokens?.refreshToken).toBe("refresh-1");
        expect(fake.sent.filter((item) => item.cmd === "SUBSCRIBE").map((item) => item.evt)).toEqual(["VOICE_SETTINGS_UPDATE", "VOICE_CHANNEL_SELECT"]);
        fake.send(1, { cmd: "DISPATCH", evt: "VOICE_SETTINGS_UPDATE", data: { mute: true, deaf: false } });
        fake.send(1, { cmd: "DISPATCH", evt: "VOICE_CHANNEL_SELECT", data: { channel_id: "7", guild_id: "8" } });
        await new Promise((done) => setTimeout(done, 0));
        expect(service.status()).toMatchObject({ voice: { mute: true, channelId: "7" } });
    });

    it("turns mute and deafen on, off and over through SET_VOICE_SETTINGS", async () => {
        const { service, fake } = setup();
        fake.script.set("SET_VOICE_SETTINGS", (args) => ({ data: { mute: args.mute ?? false, deaf: args.deaf ?? false } }));
        await service.connect("42", SECRET);
        expect(await service.run({ op: "mute", to: "toggle" })).toBe(true);
        expect(fake.sent.at(-1)).toMatchObject({ cmd: "SET_VOICE_SETTINGS", args: { mute: true } });
        expect(await service.run({ op: "deafen", to: "on" })).toBe(true);
        expect(fake.sent.at(-1)).toMatchObject({ cmd: "SET_VOICE_SETTINGS", args: { deaf: true } });
        expect(await service.run({ op: "mute", to: "off" })).toBe(true);
        expect(fake.sent.at(-1)).toMatchObject({ args: { mute: false } });
    });

    it("pushes to talk, joins (forcing a move it was asked for), leaves and plays a sound", async () => {
        const { service, fake } = setup();
        let moved = false;
        fake.script.set("SELECT_VOICE_CHANNEL", (args) => (args.channel_id === "9" && !args.force && !moved ? ((moved = true), { error: { code: 5003, message: "force required" } }) : { data: null }));
        await service.connect("42", SECRET);
        expect(await service.run({ op: "pushToTalk", active: true })).toBe(true);
        expect(fake.sent.at(-1)).toMatchObject({ cmd: "PUSH_TO_TALK", args: { active: true } });
        expect(await service.run({ op: "join", channelId: "9" })).toBe(true);
        expect(fake.sent.at(-1)).toMatchObject({ cmd: "SELECT_VOICE_CHANNEL", args: { channel_id: "9", force: true } });
        expect(service.status()).toMatchObject({ voice: { channelId: "9" } });
        expect(await service.run({ op: "leave" })).toBe(true);
        expect(fake.sent.at(-1)).toMatchObject({ cmd: "SELECT_VOICE_CHANNEL", args: { channel_id: null } });
        expect(await service.run({ op: "sound", soundId: "11", guildId: "0" })).toBe(true);
        expect(fake.sent.at(-1)).toMatchObject({ cmd: "PLAY_SOUNDBOARD_SOUND", args: { sound_id: "11", guild_id: "0" } });
    });

    it("lists voice channels and sounds, dropping what does not fit", async () => {
        const { service, fake } = setup();
        fake.script.set("GET_GUILDS", { data: { guilds: [{ id: "1", name: "Guild" }] } });
        fake.script.set("GET_CHANNELS", { data: { channels: [{ id: "2", name: "text", type: 0 }, { id: "3", name: "Voice", type: 2 }, { id: "4", name: "Stage", type: 13 }] } });
        fake.script.set("GET_SOUNDBOARD_SOUNDS", { data: [{ sound_id: "5", guild_id: "1", name: "Airhorn", emoji_name: "x" }, { sound_id: "not-an-id", name: "bad" }, { sound_id: "6", name: "Default" }] });
        await service.connect("42", SECRET);
        expect(await service.voiceChannels()).toEqual([
            { id: "3", name: "Voice", guildId: "1", guildName: "Guild" },
            { id: "4", name: "Stage", guildId: "1", guildName: "Guild" }
        ]);
        expect(await service.sounds()).toEqual([
            { soundId: "5", guildId: "1", name: "Airhorn", emoji: "x" },
            { soundId: "6", guildId: "0", name: "Default", emoji: null }
        ]);
    });

    it("waits with Discord closed, and retries only after a pause", async () => {
        const { service, opened, advance } = setup({ running: false, kept: { clientId: "42", secret: SECRET, tokens: null } });
        expect(await service.run({ op: "mute", to: "toggle" })).toBe(false);
        expect(service.status()).toEqual({ state: "waiting", clientId: "42", reason: "not-running" });
        expect(await service.run({ op: "mute", to: "toggle" })).toBe(false);
        expect(opened()).toBe(1);
        advance(16_000);
        await service.run({ op: "mute", to: "toggle" });
        expect(opened()).toBe(2);
    });

    it("does not show the Authorize window on a press, only on Connect", async () => {
        const { service, fake } = setup({ kept: { clientId: "42", secret: SECRET, tokens: null } });
        expect(await service.run({ op: "mute", to: "on" })).toBe(false);
        expect(fake.commands()).not.toContain("AUTHORIZE");
        expect(service.status()).toMatchObject({ state: "waiting", reason: "declined" });
    });

    it("refuses to keep a secret it cannot encrypt", async () => {
        const { service, kept } = setup({ canKeep: false });
        expect(await service.connect("42", SECRET)).toEqual({ state: "off" });
        expect(kept()).toBeNull();
    });

    it("forgets everything on disconnect", async () => {
        const { service, kept, fake } = setup();
        await service.connect("42", SECRET);
        expect(service.disconnect()).toEqual({ state: "off" });
        expect(kept()).toBeNull();
        expect(fake.destroyed).toBe(true);
    });

    it("goes back to waiting when Discord quits", async () => {
        const { service, fake } = setup();
        await service.connect("42", SECRET);
        fake.destroy();
        await new Promise((done) => setTimeout(done, 0));
        expect(service.status()).toEqual({ state: "waiting", clientId: "42", reason: "not-running" });
    });
});
