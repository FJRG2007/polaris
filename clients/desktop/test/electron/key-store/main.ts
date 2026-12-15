/**
 * The chat key's device lock under the real operating system store, in a real
 * Electron: `safeStorage` (DPAPI on Windows, the Keychain on macOS) sealing and
 * opening through `key-wrap.ts` as the app ships it. No window is opened.
 *
 * Run with `npm run test:electron:key-store` (see `run.mjs`). Exits non-zero on
 * the first case that fails.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { app, safeStorage } from "electron";
import { canWrapKeys, openKey, sealKey } from "@/main/key-wrap";

app.commandLine.appendSwitch("mute-audio");
app.setPath("userData", mkdtempSync(join(tmpdir(), "polaris-key-store-")));

const ORIGIN = "https://polaris.example.test";
const failures: string[] = [];
const check = (name: string, ok: boolean) => {
    console.log(`${ok ? "pass" : "FAIL"}  ${name}`);
    if (!ok) failures.push(name);
};

app.whenReady().then(() => {
    check("the operating system store can seal here", canWrapKeys(safeStorage));
    const lock = Buffer.from(Array.from({ length: 96 }, (_, index) => (index * 31 + 7) & 0xff)).toString("base64url");
    const sealed = sealKey(safeStorage, `${ORIGIN}/chat`, lock);
    check("seals the device lock", typeof sealed === "string" && sealed.length > 0 && !sealed.includes(lock));
    check("opens it again for the same server", openKey(safeStorage, ORIGIN, sealed) === lock);
    check("opens nothing for another server", openKey(safeStorage, "https://elsewhere.example.test", sealed) === null);
    const changed = Buffer.from(sealed ?? "", "base64url");
    changed[changed.length - 1]! ^= 1;
    check("refuses a changed byte", openKey(safeStorage, ORIGIN, changed.toString("base64url")) === null);
    const longest = "A".repeat(4096);
    const sealedLongest = sealKey(safeStorage, ORIGIN, longest);
    check("opens the longest value it seals", sealedLongest !== null && openKey(safeStorage, ORIGIN, sealedLongest) === longest);
    console.log(failures.length ? `${failures.length} case(s) failed` : "every case passed");
    app.exit(failures.length ? 1 : 0);
});
