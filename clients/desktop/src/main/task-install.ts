/**
 * Puts the names on (`task-labels.ts`). Imported first by `index.ts`, so that
 * every timer, listener and blocking call made after it is covered.
 */

import fs from "node:fs";
import net from "node:net";
import childProcess from "node:child_process";
import { labelCalls, labelEvents, labelTimers, programTask } from "./task-labels";
import { app, autoUpdater, clipboard, powerMonitor, safeStorage, screen, session, shell } from "electron";

const FILE_CALLS = ["readFileSync", "writeFileSync", "appendFileSync", "renameSync", "statSync", "lstatSync", "existsSync", "readdirSync", "mkdirSync", "rmSync", "copyFileSync"];

labelTimers(globalThis);
labelCalls(fs, FILE_CALLS, (method) => `fs:${method}`);
labelCalls(childProcess, ["spawn", "execFile"], (_method, args) => programTask(args[0]), (args) => programTask(args[0], "child"));
// `exec` runs through `execFile`, which names its callback and its child.
labelCalls(childProcess, ["spawnSync", "execFileSync", "exec", "execSync"], (_method, args) => programTask(args[0]));
labelCalls(net, ["connect", "createConnection"], (method) => `net:${method}`, () => "socket");
labelCalls(shell, ["readShortcutLink", "writeShortcutLink", "openExternal", "openPath"], (method) => `shell:${method}`);
labelCalls(safeStorage, ["isEncryptionAvailable", "encryptString", "decryptString"], (method) => `safeStorage:${method}`);
labelCalls(clipboard, ["readText", "writeText", "read", "has"], (method) => `clipboard:${method}`);

labelEvents(app, "app");
labelEvents(autoUpdater, "updater");
// Registered before any other listener of these, so each new object is named before theirs are added.
app.on("web-contents-created", (_event, contents) => labelEvents(contents, "contents"));
app.on("browser-window-created", (_event, window) => labelEvents(window, "window"));
// These may only be touched once the app is ready.
void app.whenReady().then(() => {
    labelEvents(powerMonitor, "power");
    labelEvents(screen, "screen");
    labelEvents(session.defaultSession.cookies, "cookies");
});
