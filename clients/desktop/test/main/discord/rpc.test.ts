import { FakeDiscord } from "./fake-discord";
import { describe, expect, it } from "vitest";
import { DiscordRpc, RpcError, signIn, SignInError, type DiscordTokens } from "@/main/discord/rpc";
import { discordPipePaths, encodeFrame, FrameReader, MAX_FRAME_BYTES, OP, openDiscordPipe } from "@/main/discord/ipc";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

describe("IPC framing", () => {
    it("writes a little-endian opcode and length before the JSON", () => {
        const frame = encodeFrame(OP.handshake, { v: 1, client_id: "123" });
        expect(frame.readInt32LE(0)).toBe(0);
        expect(frame.readInt32LE(4)).toBe(frame.length - 8);
        expect(JSON.parse(frame.subarray(8).toString("utf8"))).toEqual({ v: 1, client_id: "123" });
    });

    it("reassembles frames split across chunks and several in one chunk", () => {
        const reader = new FrameReader();
        const both = Buffer.concat([encodeFrame(OP.frame, { a: 1 }), encodeFrame(OP.ping, { b: 2 })]);
        expect(reader.push(both.subarray(0, 5))).toEqual([]);
        expect(reader.push(both.subarray(5, 14))).toEqual([]);
        expect(reader.push(both.subarray(14))).toEqual([
            { op: OP.frame, payload: { a: 1 } },
            { op: OP.ping, payload: { b: 2 } }
        ]);
    });

    it("refuses a length past the limit instead of buffering it", () => {
        const header = Buffer.alloc(8);
        header.writeInt32LE(OP.frame, 0);
        header.writeInt32LE(MAX_FRAME_BYTES + 1, 4);
        expect(() => new FrameReader().push(header)).toThrow(/corrupt/);
    });

    it("looks for the pipe where Discord listens, in order", () => {
        expect(discordPipePaths("win32", {})[0]).toBe("\\\\?\\pipe\\discord-ipc-0");
        expect(discordPipePaths("win32", {})).toHaveLength(10);
        const linux = discordPipePaths("linux", { XDG_RUNTIME_DIR: "/run/user/1000", TMPDIR: "/var/tmp" });
        expect(linux[0]).toBe("/run/user/1000/discord-ipc-0");
        expect(linux).toContain("/run/user/1000/app/com.discordapp.Discord/discord-ipc-0");
        expect(linux).toContain("/run/user/1000/snap.discord/discord-ipc-9");
        expect(discordPipePaths("darwin", { TMPDIR: "/private/var/folders/x" })[0]).toBe("/private/var/folders/x/discord-ipc-0");
        expect(discordPipePaths("linux", {})[0]).toBe("/tmp/discord-ipc-0");
    });

    it("opens the first path that answers, null when none does", async () => {
        const fake = new FakeDiscord();
        const tried: string[] = [];
        const open = (wanted: string) => (path: string) => {
            tried.push(path);
            return path === wanted ? Promise.resolve(fake) : Promise.reject(new Error("ENOENT"));
        };
        expect(await openDiscordPipe(["a", "b", "c"], open("b"))).toBe(fake);
        expect(tried).toEqual(["a", "b"]);
        expect(await openDiscordPipe(["a"], open("z"))).toBeNull();
    });
});

describe("DiscordRpc", () => {
    it("handshakes with the client id and resolves on READY", async () => {
        const fake = new FakeDiscord();
        const ready = (await new DiscordRpc(fake).handshake("42")) as { user: { username: string; }; };
        expect(fake.handshake).toEqual({ v: 1, client_id: "42" });
        expect(ready.user.username).toBe("fixture-user");
    });

    it("matches answers by nonce and rejects an ERROR with its code", async () => {
        const fake = new FakeDiscord();
        fake.script.set("GET_VOICE_SETTINGS", { data: { mute: true } });
        fake.script.set("SET_VOICE_SETTINGS", { error: { code: 4006, message: "no permission" } });
        const rpc = new DiscordRpc(fake);
        await rpc.handshake("42");
        await expect(rpc.command("GET_VOICE_SETTINGS")).resolves.toEqual({ mute: true });
        const refused = await rpc.command("SET_VOICE_SETTINGS", { mute: false }).catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(RpcError);
        expect((refused as RpcError).code).toBe(4006);
    });

    it("answers a PING with a PONG and hands dispatches to listeners", async () => {
        const fake = new FakeDiscord();
        const rpc = new DiscordRpc(fake);
        await rpc.handshake("42");
        const heard: string[] = [];
        rpc.onDispatch((event) => heard.push(event.evt));
        const written: number[] = [];
        const write = fake.write.bind(fake);
        fake.write = (data: Buffer) => {
            written.push(data.readInt32LE(0));
            return write(data);
        };
        fake.send(OP.ping, { n: 1 });
        fake.send(OP.frame, { cmd: "DISPATCH", evt: "VOICE_SETTINGS_UPDATE", data: { mute: true } });
        await new Promise((done) => setTimeout(done, 0));
        expect(written).toContain(OP.pong);
        expect(heard).toEqual(["VOICE_SETTINGS_UPDATE"]);
    });

    it("rejects what is pending when Discord closes", async () => {
        const fake = new FakeDiscord();
        fake.script.set("GET_GUILDS", "silent");
        const rpc = new DiscordRpc(fake);
        await rpc.handshake("42");
        const pending = rpc.command("GET_GUILDS");
        fake.send(OP.close, { code: 4000, message: "bye" });
        await expect(pending).rejects.toMatchObject({ code: 4000 });
        expect(rpc.isClosed).toBe(true);
        await expect(rpc.command("GET_GUILDS")).rejects.toThrow(/not connected/);
    });
});

describe("signIn", () => {
    async function connected(fake: FakeDiscord) {
        const rpc = new DiscordRpc(fake);
        await rpc.handshake("42");
        return rpc;
    }
    const tokens = (expiresAt: number, refreshToken: string | null = "refresh-1"): DiscordTokens => ({ accessToken: "access-1", refreshToken, expiresAt });

    it("authorizes, exchanges the code with the secret, and authenticates", async () => {
        const fake = new FakeDiscord();
        fake.script.set("AUTHORIZE", { data: { code: "code-1" } });
        fake.script.set("AUTHENTICATE", { data: { user: { username: "fixture-user" } } });
        const forms: Record<string, string>[] = [];
        const result = await signIn(await connected(fake), {
            clientId: "42",
            secret: "secret-fixture",
            scopes: ["rpc", "rpc.voice.read", "rpc.voice.write"],
            tokens: null,
            interactive: true,
            now: () => NOW,
            exchange: async (form) => {
                forms.push({ ...form });
                return { access_token: "access-2", refresh_token: "refresh-2", expires_in: 604800 };
            }
        });
        expect(fake.sent[0]).toMatchObject({ cmd: "AUTHORIZE", args: { client_id: "42", scopes: ["rpc", "rpc.voice.read", "rpc.voice.write"] } });
        expect(forms).toEqual([{ client_id: "42", client_secret: "secret-fixture", grant_type: "authorization_code", code: "code-1" }]);
        expect(fake.sent[1]).toMatchObject({ cmd: "AUTHENTICATE", args: { access_token: "access-2" } });
        expect(result.tokens).toEqual({ accessToken: "access-2", refreshToken: "refresh-2", expiresAt: NOW + 604800 * 1000 });
    });

    it("uses a kept token as it is while it is fresh", async () => {
        const fake = new FakeDiscord();
        const kept = tokens(NOW + 5 * DAY);
        const result = await signIn(await connected(fake), { clientId: "42", secret: "s".repeat(32), scopes: ["rpc"], tokens: kept, interactive: false, now: () => NOW, exchange: () => Promise.reject(new Error("not called")) });
        expect(fake.commands()).toEqual(["AUTHENTICATE"]);
        expect(result.tokens).toBe(kept);
    });

    it("refreshes a token about to expire before using it", async () => {
        const fake = new FakeDiscord();
        const forms: Record<string, string>[] = [];
        const result = await signIn(await connected(fake), {
            clientId: "42",
            secret: "s".repeat(32),
            scopes: ["rpc"],
            tokens: tokens(NOW + 1000),
            interactive: false,
            now: () => NOW,
            exchange: async (form) => {
                forms.push({ ...form });
                return { access_token: "access-3", refresh_token: "refresh-3", expires_in: 100 };
            }
        });
        expect(forms[0]).toMatchObject({ grant_type: "refresh_token", refresh_token: "refresh-1" });
        expect(fake.sent[0]).toMatchObject({ cmd: "AUTHENTICATE", args: { access_token: "access-3" } });
        expect(result.tokens.refreshToken).toBe("refresh-3");
    });

    it("refreshes once when Discord refuses a kept token (4009), then authenticates", async () => {
        const fake = new FakeDiscord();
        fake.script.set("AUTHENTICATE", (args) => (args.access_token === "access-1" ? { error: { code: 4009, message: "Invalid token" } } : { data: { user: null } }));
        const result = await signIn(await connected(fake), { clientId: "42", secret: "s".repeat(32), scopes: ["rpc"], tokens: tokens(NOW + 5 * DAY), interactive: false, now: () => NOW, exchange: async () => ({ access_token: "access-4", expires_in: 100 }) });
        expect(fake.commands()).toEqual(["AUTHENTICATE", "AUTHENTICATE"]);
        expect(result.tokens.accessToken).toBe("access-4");
    });

    it("never shows the Authorize window on a background sign-in", async () => {
        const fake = new FakeDiscord();
        fake.script.set("AUTHENTICATE", { error: { code: 4009, message: "Invalid token" } });
        const failed = await signIn(await connected(fake), { clientId: "42", secret: "s".repeat(32), scopes: ["rpc"], tokens: tokens(NOW + 5 * DAY, null), interactive: false, now: () => NOW, exchange: () => Promise.reject(new Error("unused")) }).catch((error: unknown) => error);
        expect(failed).toBeInstanceOf(SignInError);
        expect((failed as SignInError).reason).toBe("needs-authorize");
        expect(fake.commands()).not.toContain("AUTHORIZE");
    });

    it("words a declined Authorize and a refused secret", async () => {
        const declined = new FakeDiscord();
        declined.script.set("AUTHORIZE", { error: { code: 5000, message: "OAuth2 Error: access_denied" } });
        const options = { clientId: "42", secret: "s".repeat(32), scopes: ["rpc"], tokens: null, interactive: true, now: () => NOW };
        await expect(signIn(await connected(declined), { ...options, exchange: () => Promise.reject(new Error("unused")) })).rejects.toMatchObject({ reason: "no-access" });

        const refused = new FakeDiscord();
        refused.script.set("AUTHORIZE", { data: { code: "code-1" } });
        await expect(signIn(await connected(refused), { ...options, exchange: () => Promise.reject(Object.assign(new Error("401"), { status: 401 })) })).rejects.toMatchObject({ reason: "bad-secret" });
    });
});
