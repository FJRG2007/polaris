/**
 * Unattended access's token and access key, kept by the operating system
 * (`safeStorage`, as the push key is) and never written in plain text.
 */

import { join } from "node:path";
import { app, safeStorage } from "electron";
import { savedSchema, type SavedAccess } from "./unattended";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

function file(): string {
    return join(app.getPath("userData"), "unattended.bin");
}

function canKeep(): boolean {
    if (!safeStorage.isEncryptionAvailable()) return false;
    return process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text";
}

export function loadAccess(): SavedAccess | null {
    try {
        if (!canKeep()) return null;
        const parsed = savedSchema.safeParse(JSON.parse(safeStorage.decryptString(readFileSync(file()))));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export function keepAccess(saved: SavedAccess | null): boolean {
    try {
        if (!saved) {
            rmSync(file(), { force: true });
            return true;
        }
        if (!canKeep()) return false;
        const temp = `${file()}.${process.pid}.tmp`;
        writeFileSync(temp, safeStorage.encryptString(JSON.stringify(saved)), { mode: 0o600 });
        renameSync(temp, file());
        return true;
    } catch {
        return false;
    }
}
