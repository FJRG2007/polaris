/**
 * The Discord connection in the running app (`service.ts`): the pipe through
 * `node:net`, the token exchange through `net.fetch`, the credentials through
 * `safeStorage`, and the `desktop:discord` channel the page's Connect Discord
 * guide talks to.
 */

import { CHANNELS } from "@/shared/bridge";
import { createConnection } from "node:net";
import { DISCORD_TOKEN_URL } from "@/main/discord/rpc";
import { discordRequestSchema } from "@/shared/discord";
import { DiscordService } from "@/main/discord/service";
import { ipcMain, net, webContents, type IpcMainInvokeEvent } from "electron";
import { discordPipePaths, openDiscordPipe, type PipeSocket } from "@/main/discord/ipc";
import { loadDiscordCredentials, saveDiscordCredentials } from "@/main/discord/credentials";

const CONNECT_MS = 2_000;
const TOKEN_MS = 15_000;

function connectPipe(path: string): Promise<PipeSocket> {
    return new Promise((resolve, reject) => {
        const socket = createConnection(path);
        const timer = setTimeout(() => {
            socket.destroy();
            reject(new Error("timeout"));
        }, CONNECT_MS);
        socket.once("connect", () => {
            clearTimeout(timer);
            resolve(socket);
        });
        socket.once("error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
    });
}

/** Discord's token endpoint; a refusal throws with its status so the page can say the secret is wrong. */
async function exchange(form: Readonly<Record<string, string>>): Promise<unknown> {
    const response = await net.fetch(DISCORD_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(TOKEN_MS)
    });
    if (!response.ok) throw Object.assign(new Error(`token endpoint answered ${response.status}`), { status: response.status });
    return response.json();
}

let service: DiscordService | null = null;

export function discordNow(): DiscordService {
    service ??= new DiscordService({
        load: loadDiscordCredentials,
        save: saveDiscordCredentials,
        open: () => openDiscordPipe(discordPipePaths(process.platform, process.env), connectPipe),
        exchange,
        onChange: (status) => {
            for (const contents of webContents.getAllWebContents()) if (!contents.isDestroyed()) contents.send(CHANNELS.discordChanged, status);
        }
    });
    return service;
}

export function registerDiscordIpc(allowed: (event: IpcMainInvokeEvent) => boolean): void {
    ipcMain.handle(CHANNELS.discord, async (event, request: unknown) => {
        const parsed = discordRequestSchema.safeParse(request);
        if (!allowed(event) || !parsed.success) return { ok: false, error: "bad-request" };
        const discord = discordNow();
        switch (parsed.data.kind) {
            case "status":
                return { ok: true, value: discord.status() };
            case "connect":
                return { ok: true, value: await discord.connect(parsed.data.clientId, parsed.data.secret) };
            case "disconnect":
                return { ok: true, value: discord.disconnect() };
            case "channels":
                return { ok: true, value: await discord.voiceChannels() };
            case "sounds":
                return { ok: true, value: await discord.sounds() };
            case "run":
                return { ok: true, value: await discord.run(parsed.data.action) };
        }
    });
}
