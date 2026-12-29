"use server";

/**
 * What the System area of a RouterOS router asks for and changes. An
 * administrator's alone, like the rest of the Router app.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import { refusalFrom } from "@/lib/router/equipment/service";
import * as service from "@/lib/router/equipment/system-service";
import { routerActions } from "@/lib/router/equipment/action-log";

type Result<T = object> = { error: string } | ({ error?: undefined } & T);

const idSchema = z.object({ routerId: z.string().uuid() });
const idOf = (input: unknown) => idSchema.parse(input).routerId;

/** The messages a schema raises that have a sentence of their own. */
const PROBLEMS = [
    "badIdentity",
    "badTimeZone",
    "badServer",
    "badUserName",
    "badGroup",
    "shortPassword",
    "badPassword",
    "passwordIsName"
] as const;

const isProblem = (message: string): message is (typeof PROBLEMS)[number] =>
    (PROBLEMS as readonly string[]).includes(message);

async function failed(error: unknown): Promise<{ error: string }> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) {
        const message = error.issues[0]?.message ?? "";
        return {
            error: isProblem(message)
                ? t(`equipment.system.problems.${message}`)
                : t("equipment.errors.invalid")
        };
    }
    if (error instanceof service.SystemRefusal)
        return { error: t(`equipment.system.errors.${error.code}`) };
    try {
        const refusal = refusalFrom(error);
        return { error: t(`equipment.errors.${refusal.code}`) };
    } catch {
        console.error("polaris: a router system action failed:", error);
        return { error: t("errors.generic") };
    }
}

/** Runs one change, records who made it and on which router, and answers its result. */
async function change<T extends object>(
    action: string,
    input: unknown,
    run: () => Promise<T>
): Promise<Result<T>> {
    const user = await requireAdmin();
    try {
        const routerId = idOf(input);
        const result = await run();
        await recordAudit({
            actorId: user.id,
            action: `router.equipment.system.${action}`,
            targetType: "network-equipment",
            targetId: routerId
        });
        return result;
    } catch (error) {
        return failed(error);
    }
}

async function read<T extends object>(run: () => Promise<T>): Promise<Result<T>> {
    await requireAdmin();
    try {
        return await run();
    } catch (error) {
        return failed(error);
    }
}

export async function readSystemAction(input: unknown) {
    return read(async () => ({ view: await service.readSystem(idOf(input)) }));
}

export async function setIdentityAction(input: unknown) {
    return change("identity", input, async () => ({ name: await service.setIdentity(input) }));
}

export async function setClockAction(input: unknown) {
    return change("clock", input, async () => {
        await service.setClock(input);
        return {};
    });
}

export async function readUsersAction(input: unknown) {
    return read(async () => ({ view: await service.readUsers(idOf(input)) }));
}

export async function addUserAction(input: unknown) {
    return change("user.add", input, async () => {
        await service.addUser(input);
        return { view: await service.readUsers(idOf(input)) };
    });
}

export async function setUserPasswordAction(input: unknown) {
    return change("user.password", input, async () => {
        await service.setUserPassword(input);
        return {};
    });
}

export async function setUserGroupAction(input: unknown) {
    return change("user.group", input, async () => {
        await service.setUserGroup(input);
        return { view: await service.readUsers(idOf(input)) };
    });
}

export async function removeUserAction(input: unknown) {
    return change("user.remove", input, async () => {
        await service.removeUser(input);
        return { view: await service.readUsers(idOf(input)) };
    });
}

export async function readUpdateAction(input: unknown) {
    return read(async () => ({ update: await service.readUpdate(idOf(input)) }));
}

export async function checkUpdateAction(input: unknown) {
    return change("update.check", input, async () => ({
        update: await service.checkUpdate(idOf(input))
    }));
}

export async function installUpdateAction(input: unknown) {
    return change("update.install", input, async () => {
        await service.installUpdate(idOf(input));
        return {};
    });
}

export async function upgradeFirmwareAction(input: unknown) {
    return change("firmware", input, async () => {
        await service.upgradeFirmware(idOf(input));
        return {};
    });
}

export async function rebootAction(input: unknown) {
    return change("reboot", input, async () => {
        await service.reboot(idOf(input));
        return {};
    });
}

export async function listBackupsAction(input: unknown) {
    return read(async () => ({ files: await service.listBackups(idOf(input)) }));
}

export async function createBackupAction(input: unknown) {
    return change("backup.create", input, async () => ({
        files: await service.createBackup(input)
    }));
}

export async function removeBackupAction(input: unknown) {
    return change("backup.remove", input, async () => {
        await service.removeBackup(input);
        return { files: await service.listBackups(idOf(input)) };
    });
}

export async function readLogAction(input: unknown) {
    return read(async () => ({ page: await service.readLog(input) }));
}

export async function readRouterActionsAction(input: unknown) {
    return read(async () => ({ actions: await routerActions(idOf(input)) }));
}
