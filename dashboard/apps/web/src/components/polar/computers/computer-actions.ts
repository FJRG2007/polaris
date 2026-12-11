"use server";

/**
 * Your computers, inside Polar: a desktop app pairing itself, and renaming,
 * turning off and forgetting the computers Polar Code sessions run on. Each
 * action is scoped to the caller's own runners and needs the permission that
 * starts sessions.
 */

import { z } from "zod";
import * as core from "@polaris/core";
import { randomUUID } from "node:crypto";
import { getTranslations } from "@/lib/i18n/request";
import { lanHostsSchema } from "@/lib/computers/lan-hosts";
import * as computers from "@/lib/computers/computer-service";
import { sendToRunner } from "@/lib/computers/computer-commands";
import { modelCatalogue } from "@/lib/polar/local-models/model-catalogue";
import { requirePermission, requireUser, sessionCan } from "@/lib/session";

const idSchema = z.string().uuid();

export async function listComputersAction(): Promise<computers.ComputerView[]> {
    const user = await requirePermission("agents.manage");
    return computers.listComputers(user.id);
}

/**
 * A pairing code for the desktop app this page is open in, which hands it to
 * its runner at once. Null when there is nothing to pair: an account that may
 * not start sessions, or an administrator viewing Polaris as somebody else;
 * `off` for a computer its owner turned off.
 */
export async function autoPairAction(deviceKey: unknown): Promise<{ code: string } | { off: true } | null> {
    const user = await requireUser();
    if (user.viewingAs) return null;
    const key = computers.deviceKeySchema.safeParse(deviceKey);
    if (!key.success || !(await sessionCan(user, "agents.manage"))) return null;
    if (!(await computers.mayAutoPair(user.id, key.data))) return { off: true };
    const opened = await computers.openPairing(user.id, { deviceKey: key.data });
    return opened ? { code: opened.code } : null;
}

/** Note this app's key on the computer it paired before keys were kept. */
export async function adoptComputerAction(runnerId: unknown, deviceKey: unknown): Promise<void> {
    const user = await requireUser();
    if (user.viewingAs) return;
    const id = idSchema.safeParse(runnerId);
    const key = computers.deviceKeySchema.safeParse(deviceKey);
    if (!id.success || !key.success || !(await sessionCan(user, "agents.manage"))) return;
    await computers.adoptDeviceKey(user.id, id.data, key.data);
}

export async function renameComputerAction(id: unknown, name: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const t = await getTranslations("polar");
    const parsedId = idSchema.safeParse(id);
    const parsedName = computers.computerNameSchema.safeParse(typeof name === "string" ? name.replace(/\s+/g, " ") : name);
    if (!parsedId.success) return { error: t("computers.errors.gone") };
    if (!parsedName.success) return { error: t("computers.errors.name") };
    return (await computers.renameComputer(user.id, parsedId.data, parsedName.data)) ? {} : { error: t("computers.errors.gone") };
}

/** Turn a computer off, or back on. */
export async function setComputerOffAction(id: unknown, off: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = idSchema.safeParse(id);
    if (!parsed.success || typeof off !== "boolean" || !(await computers.setComputerOff(user.id, parsed.data, off)))
        return { error: (await getTranslations("polar"))("computers.errors.gone") };
    return {};
}

export async function revokeComputerAction(id: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = idSchema.safeParse(id);
    if (!parsed.success || !(await computers.revokeComputer(user.id, parsed.data)))
        return { error: (await getTranslations("polar"))("computers.errors.gone") };
    return {};
}

/** The private addresses this computer may look for model servers on. Only
 *  for an online computer of the caller's that has local models; the runner
 *  keeps the list and checks every address again. */
export async function setLanHostsAction(id: unknown, hosts: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const t = await getTranslations("polar");
    const parsedId = idSchema.safeParse(id);
    const parsedHosts = lanHostsSchema.safeParse(hosts);
    if (!parsedId.success) return { error: t("computers.errors.gone") };
    if (!parsedHosts.success) return { error: t("computers.local.invalid") };
    const computer = (await computers.listComputers(user.id)).find((one) => one.id === parsedId.data);
    if (!computer) return { error: t("computers.errors.gone") };
    if (!computer.online || !computer.localModels) return { error: t("computers.local.offline") };
    const sent = await sendToRunner(computer.id, { type: "local.config", lanHosts: parsedHosts.data });
    return sent ? {} : { error: t("computers.local.offline") };
}

/** The models Polaris offers to install: the published catalog, or the copy
 *  in this build while that cannot be read. */
export async function modelCatalogueAction(): Promise<core.ModelCatalogue> {
    await requirePermission("agents.manage");
    return modelCatalogue();
}

/** One step on a computer's own models: install the runtime, pull, pause,
 *  cancel or remove a model, or remove the runtime. Only for an online
 *  computer of the caller's whose runner installs models; it answers through
 *  its capabilities, which the list reads again. */
export async function localInstallAction(id: unknown, action: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const t = await getTranslations("polar");
    const parsedId = idSchema.safeParse(id);
    const parsedAction = core.localInstallActionSchema.safeParse(action);
    if (!parsedId.success) return { error: t("computers.errors.gone") };
    if (!parsedAction.success) return { error: t("computers.install.invalid") };
    const computer = (await computers.listComputers(user.id)).find((one) => one.id === parsedId.data);
    if (!computer) return { error: t("computers.errors.gone") };
    if (!computer.online || !computer.localModels?.install) return { error: t("computers.local.offline") };
    const sent = await sendToRunner(computer.id, { type: "local.install", requestId: randomUUID(), action: parsedAction.data });
    return sent ? {} : { error: t("computers.local.offline") };
}
