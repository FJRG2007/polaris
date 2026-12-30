/**
 * The System menu of a RouterOS router: reads and changes, over the one REST
 * client the rest of the Router app uses. Every call is an administrator's, checked
 * by the action that calls in.
 *
 * Server-only.
 */

import * as system from "./system";
import { passwordIsBreached } from "@/lib/pwned-passwords";
import { findRouter, routerOf } from "./service";
import type { RouterOs, RosRecord } from "./routeros";
import { UnreachableError, type Transport } from "./transport";

/** A reason the screen says in the reader's words. */
export type SystemRefusalCode =
    | "self"
    | "missing"
    | "noGroup"
    | "exists"
    | "unknownFile"
    | "tooBig"
    | "breached"
    | "echoesName";

export class SystemRefusal extends Error {
    constructor(readonly code: SystemRefusalCode) {
        super(code);
        this.name = "SystemRefusal";
    }
}

async function open(routerId: string, transport?: Transport) {
    const stored = await findRouter(routerId);
    return { router: routerOf(stored, transport), own: stored.username };
}

/**
 * A command that ends with the router going away (an install, a reboot): the
 * connection dropping is the expected answer, anything else is a real one. The
 * router is read first, so one that was never reachable still reads as down.
 */
async function endsConnection(router: RouterOs, menu: string): Promise<void> {
    await router.one("/system/identity");
    try {
        await router.command(menu, {});
    } catch (error) {
        if (!(error instanceof UnreachableError)) throw error;
    }
}

/** A read the screen can do without: a board with no sensors answers nothing here. */
const optional = (read: Promise<RosRecord[]>) => read.catch(() => []);

/* ------------------------------------------------------------- health, time */

export interface SystemView {
    readonly health: system.SystemHealth;
    readonly identity: string;
    readonly clock: system.SystemClock;
}

export async function readSystem(routerId: string, transport?: Transport): Promise<SystemView> {
    const { router } = await open(routerId, transport);
    const [resource, health, board, identity, clock, ntp] = await Promise.all([
        router.one("/system/resource"),
        optional(router.list("/system/health")),
        router.one("/system/routerboard").catch(() => ({}) as RosRecord),
        router.one("/system/identity"),
        router.one("/system/clock"),
        router.one("/system/ntp/client").catch(() => ({}) as RosRecord)
    ]);
    return {
        health: system.readHealth(resource, health, board),
        identity: identity.name ?? "",
        clock: system.readClock(clock, ntp)
    };
}

export async function setIdentity(input: unknown, transport?: Transport): Promise<string> {
    const { routerId, name } = system.identitySchema.parse(input);
    const { router } = await open(routerId, transport);
    await router.command("/system/identity/set", { name });
    return name;
}

export async function setClock(input: unknown, transport?: Transport): Promise<void> {
    const { routerId, timeZone, ntpEnabled, servers } = system.clockSchema.parse(input);
    const { router } = await open(routerId, transport);
    await router.command("/system/clock/set", {
        "time-zone-autodetect": "no",
        "time-zone-name": timeZone
    });
    await router.command("/system/ntp/client/set", {
        enabled: ntpEnabled ? "yes" : "no",
        servers: servers.join(",")
    });
}

/* ------------------------------------------------------------------- users */

export interface UsersView {
    readonly users: readonly system.SystemUser[];
    readonly groups: readonly system.SystemGroup[];
}

export async function readUsers(routerId: string, transport?: Transport): Promise<UsersView> {
    const { router, own } = await open(routerId, transport);
    return readUsersOf(router, own);
}

export async function addUser(input: unknown, transport?: Transport): Promise<void> {
    const { routerId, name, password, group } = system.addUserSchema.parse(input);
    const { router, own } = await open(routerId, transport);
    const view = await readUsersOf(router, own);
    if (!view.groups.some((one) => one.name === group)) throw new SystemRefusal("noGroup");
    if (view.users.some((one) => one.name === name)) throw new SystemRefusal("exists");
    if (await passwordIsBreached(password)) throw new SystemRefusal("breached");
    await router.add("/user", { name, password, group });
}

export async function setUserPassword(input: unknown, transport?: Transport): Promise<void> {
    const { routerId, id, password } = system.userPasswordSchema.parse(input);
    const { router, own } = await open(routerId, transport);
    const view = await readUsersOf(router, own);
    const user = guard(view, id);
    if (system.passwordEchoesName(password, user.name)) throw new SystemRefusal("echoesName");
    if (await passwordIsBreached(password)) throw new SystemRefusal("breached");
    await router.set("/user", id, { password });
}

export async function setUserGroup(input: unknown, transport?: Transport): Promise<void> {
    const { routerId, id, group } = system.userGroupSchema.parse(input);
    const { router, own } = await open(routerId, transport);
    const view = await readUsersOf(router, own);
    guard(view, id);
    if (!view.groups.some((one) => one.name === group)) throw new SystemRefusal("noGroup");
    await router.set("/user", id, { group });
}

export async function removeUser(input: unknown, transport?: Transport): Promise<void> {
    const { routerId, id } = system.userRemoveSchema.parse(input);
    const { router, own } = await open(routerId, transport);
    guard(await readUsersOf(router, own), id);
    await router.remove("/user", id);
}

async function readUsersOf(router: RouterOs, own: string): Promise<UsersView> {
    const [users, groups] = await Promise.all([router.list("/user"), router.list("/user/group")]);
    return { users: system.readUsers(users, own), groups: system.readGroups(groups) };
}

function guard(view: UsersView, id: string): system.SystemUser {
    const change = system.userChange(view.users, id);
    if (!change.ok) throw new SystemRefusal(change.refusal);
    return change.user;
}

/* ---------------------------------------------------------------- packages */

export async function readUpdate(
    routerId: string,
    transport?: Transport
): Promise<system.SystemUpdate> {
    const { router } = await open(routerId, transport);
    const [update, board] = await Promise.all([
        router.one("/system/package/update"),
        router.one("/system/routerboard").catch(() => ({}) as RosRecord)
    ]);
    return system.readUpdate(update, board);
}

/** Asks the update server what is new, then reads the answer. */
export async function checkUpdate(
    routerId: string,
    transport?: Transport
): Promise<system.SystemUpdate> {
    const { router } = await open(routerId, transport);
    await router.command("/system/package/update/check-for-updates", {});
    return readUpdate(routerId, transport);
}

/** Downloads and installs; the router reboots on its own once it has the packages. */
export async function installUpdate(routerId: string, transport?: Transport): Promise<void> {
    const { router } = await open(routerId, transport);
    await endsConnection(router, "/system/package/update/install");
}

/** Writes the newer firmware, then reboots so the board runs it. */
export async function upgradeFirmware(routerId: string, transport?: Transport): Promise<void> {
    const { router } = await open(routerId, transport);
    await router.command("/system/routerboard/upgrade", {});
    await endsConnection(router, "/system/reboot");
}

export async function reboot(routerId: string, transport?: Transport): Promise<void> {
    const { router } = await open(routerId, transport);
    await endsConnection(router, "/system/reboot");
}

/* ----------------------------------------------------------------- backups */

export async function listBackups(
    routerId: string,
    transport?: Transport
): Promise<system.BackupFile[]> {
    const { router } = await open(routerId, transport);
    return system.backupHistory(await router.list("/file"));
}

/**
 * Saves a backup or an export on the router, under a name only Polaris uses, and
 * drops the oldest of that kind past the ones kept. An export leaves out passwords
 * and keys: its text is readable to any account that can list the router's files.
 */
export async function createBackup(
    input: unknown,
    transport?: Transport,
    now = new Date()
): Promise<system.BackupFile[]> {
    const { routerId, kind } = system.backupCreateSchema.parse(input);
    const { router } = await open(routerId, transport);
    const stem = system.backupStem(now);
    if (kind === "backup")
        await router.command("/system/backup/save", { name: stem, "dont-encrypt": "yes" });
    else await router.command("/export", { file: stem });
    const files = await router.list("/file");
    const beyond = new Set(
        system.backupsBeyondKept(system.backupHistory(files)).map((one) => one.name)
    );
    for (const file of files)
        if (file[".id"] && beyond.has(file.name ?? "")) await router.remove("/file", file[".id"]);
    return system.backupHistory(files.filter((file) => !beyond.has(file.name ?? "")));
}

export async function removeBackup(input: unknown, transport?: Transport): Promise<void> {
    const { routerId, name } = system.backupFileSchema.parse(input);
    const { router } = await open(routerId, transport);
    const found = (await router.list("/file")).find((one) => one.name === name);
    if (!found?.[".id"]) throw new SystemRefusal("unknownFile");
    await router.remove("/file", found[".id"]);
}

/** The text of an export, when the router hands over all of it. */
export async function readBackupText(
    input: unknown,
    transport?: Transport
): Promise<{ name: string; text: string }> {
    const { routerId, name } = system.backupFileSchema.parse(input);
    const { router } = await open(routerId, transport);
    const found = (await router.list("/file")).find((one) => one.name === name);
    if (!found) throw new SystemRefusal("unknownFile");
    const text = system.wholeText(found);
    if (text === null) throw new SystemRefusal("tooBig");
    return { name, text };
}

/* --------------------------------------------------------------------- log */

/** How long one read of the log answers every screen watching it. */
const LOG_HELD_MS = 3_000;
const heldLogs = new Map<string, { at: number; read: Promise<RosRecord[]> }>();

export async function readLog(input: unknown, transport?: Transport): Promise<system.LogPage> {
    const query = system.logQuerySchema.parse(input);
    const { router } = await open(query.routerId, transport);
    const now = Date.now();
    for (const [one, entry] of heldLogs) if (now - entry.at >= LOG_HELD_MS) heldLogs.delete(one);
    let held = heldLogs.get(query.routerId);
    if (!held) {
        held = { at: now, read: router.list("/log", [".id", "time", "topics", "message"]) };
        heldLogs.set(query.routerId, held);
        // A failure is not an answer to keep.
        held.read.catch(() => heldLogs.delete(query.routerId));
    }
    return system.logPage(await held.read, query);
}
