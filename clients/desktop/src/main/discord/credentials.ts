/**
 * The Discord application and its tokens, kept by the operating system the
 * way the push API key is (`api-key-store.ts`): encrypted with `safeStorage`
 * into the app's data folder, never in plain text, and never sent anywhere
 * but Discord's own token endpoint.
 */

import { join } from "node:path";
import { app, safeStorage } from "electron";
import { discordIdSchema } from "@/shared/discord";
import { canKeepApiKey } from "@/main/api-key-store";
import type { DiscordCredentials } from "@/main/discord/service";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

function file(): string {
    return join(app.getPath("userData"), "discord.bin");
}

/** Decrypted text read leniently: anything that does not fit is nothing kept. Pure, for the tests. */
export function readDiscordCredentials(text: string): DiscordCredentials | null {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return null;
    }
    const value = (raw ?? {}) as { clientId?: unknown; secret?: unknown; tokens?: { accessToken?: unknown; refreshToken?: unknown; expiresAt?: unknown; } | null; };
    if (!discordIdSchema.safeParse(value.clientId).success || typeof value.secret !== "string" || !value.secret) return null;
    const tokens = value.tokens;
    const kept = tokens && typeof tokens.accessToken === "string" && tokens.accessToken && typeof tokens.expiresAt === "number" ? { accessToken: tokens.accessToken, refreshToken: typeof tokens.refreshToken === "string" ? tokens.refreshToken : null, expiresAt: tokens.expiresAt } : null;
    return { clientId: value.clientId as string, secret: value.secret, tokens: kept };
}

export function loadDiscordCredentials(): DiscordCredentials | null {
    // A Linux desktop with no secret service would fall back to a fixed key: nothing is kept there.
    if (!canKeepApiKey()) return null;
    try {
        return readDiscordCredentials(safeStorage.decryptString(readFileSync(file())));
    } catch {
        return null;
    }
}

export function saveDiscordCredentials(credentials: DiscordCredentials | null): boolean {
    if (!credentials) {
        rmSync(file(), { force: true });
        return true;
    }
    if (!canKeepApiKey()) return false;
    const temp = `${file()}.${process.pid}.tmp`;
    writeFileSync(temp, safeStorage.encryptString(JSON.stringify(credentials)), { mode: 0o600 });
    renameSync(temp, file());
    return true;
}
