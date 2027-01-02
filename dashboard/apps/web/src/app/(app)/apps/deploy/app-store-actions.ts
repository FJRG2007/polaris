"use server";

/**
 * What a project's apps keep in Polaris: turning it on, looking through it, and
 * the key they use. All of it takes changing the project's settings in every one
 * of its environments: the values are the apps' own data, secrets included.
 */

import { z } from "zod";
import { reply } from "./reply";
import { prisma } from "@polaris/db";
import { requirePermission } from "@/lib/session";
import { appBaseUrl } from "@/lib/domain-service";
import { recordDeployAudit } from "@/lib/deploy-audit";
import type { NamespaceKey } from "@/lib/i18n/types";
import * as files from "@/lib/deploy/app-store/files";
import { publicApiUrl } from "@/lib/api-addresses";
import { workingApiUrl } from "@/lib/api-host-status";
import { runOperation } from "@/lib/deploy/app-store/entries";
import { StoreRefusal } from "@/lib/deploy/app-store/refusal";
import { forgetStoreKeys, storeKeyOf } from "@/lib/deploy/app-store/keys";
import { KEY_MOST, type StoredFile } from "@/lib/deploy/app-store/schema";
import { accessCan, requireProjectAccess, type ProjectAccess } from "@/lib/deploy-project-access";

const PAGE = 50;
/** A longer value is shown up to here. */
const SHOWN_CHARACTERS = 100_000;

const projectSchema = z.object({ projectId: z.string().uuid() });
const placeSchema = projectSchema.extend({ environmentId: z.string().uuid() });
const nameSchema = placeSchema.extend({ name: z.string().min(1).max(KEY_MOST) });
const listSchema = placeSchema.extend({
    prefix: z.string().max(KEY_MOST).default(""),
    after: z.string().max(KEY_MOST).optional()
});

class NotHere extends Error {}

async function failure(caught: unknown, fallback: NamespaceKey<"deployServer">) {
    if (caught instanceof NotHere) return { error: await reply("appStore.notFound") };
    if (!(caught instanceof StoreRefusal)) console.error("polaris: an app store action failed:", caught);
    return { error: await reply(fallback) };
}

async function editor(projectId: string): Promise<{ access: ProjectAccess; userId: string }> {
    const user = await requirePermission("deploy.manage");
    const access = await requireProjectAccess(projectId, user.id, "project.settings");
    if (!accessCan(access, "project.settings") || access.environmentIds !== null) throw new NotHere();
    return { access, userId: user.id };
}

/** The same, for one of the project's environments. */
async function editorIn(place: { projectId: string; environmentId: string }) {
    const found = await editor(place.projectId);
    const environment = await prisma.environment.findFirst({
        where: { id: place.environmentId, projectId: place.projectId },
        select: { id: true, storeKeyVersion: true }
    });
    if (!environment) throw new NotHere();
    return { ...found, environment };
}

const audit = (
    { access, userId }: { access: ProjectAccess; userId: string },
    action: string,
    metadata: Record<string, string> = {}
) =>
    recordDeployAudit({
        actorId: userId,
        action,
        orgId: access.orgId ?? undefined,
        targetType: "project",
        targetId: access.projectId,
        metadata
    });

export interface StoreUse {
    readonly environmentId: string;
    readonly values: number;
    readonly valueBytes: number;
    readonly files: number;
    readonly fileBytes: number;
}

export async function appStoreAction(
    projectId: string
): Promise<{ error?: string; data?: { on: boolean; use: StoreUse[] } }> {
    try {
        const id = z.string().uuid().parse(projectId);
        await editor(id);
        const project = await prisma.project.findUniqueOrThrow({
            where: { id },
            select: { appStore: true, environments: { select: { id: true } } }
        });
        const here = { environmentId: { in: project.environments.map((one) => one.id) } };
        const [values, stored] = await Promise.all([
            prisma.appStoreEntry.groupBy({
                by: ["environmentId"],
                where: { ...here, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
                _count: true,
                _sum: { size: true }
            }),
            prisma.appStoreFile.groupBy({ by: ["environmentId"], where: here, _count: true, _sum: { size: true } })
        ]);
        const use = project.environments.map(({ id: environmentId }) => {
            const value = values.find((row) => row.environmentId === environmentId);
            const file = stored.find((row) => row.environmentId === environmentId);
            return {
                environmentId,
                values: value?._count ?? 0,
                valueBytes: value?._sum.size ?? 0,
                files: file?._count ?? 0,
                fileBytes: Number(file?._sum.size ?? 0)
            };
        });
        return { data: { on: project.appStore, use } };
    } catch (caught) {
        return failure(caught, "appStore.loadFailed");
    }
}

export async function setAppStoreAction(input: unknown): Promise<{ error?: string }> {
    const parsed = projectSchema.extend({ on: z.boolean() }).safeParse(input);
    if (!parsed.success) return { error: await reply("appStore.checkDetails") };
    try {
        const who = await editor(parsed.data.projectId);
        await prisma.project.update({
            where: { id: parsed.data.projectId },
            data: { appStore: parsed.data.on }
        });
        forgetStoreKeys();
        await audit(who, parsed.data.on ? "deploy.appStore.enable" : "deploy.appStore.disable");
        return {};
    } catch (caught) {
        return failure(caught, "appStore.saveFailed");
    }
}

export interface StoredValueView {
    readonly key: string;
    readonly size: number;
    readonly expiresAt: string | null;
}

export async function storedValuesAction(
    input: unknown
): Promise<{ error?: string; page?: { rows: StoredValueView[]; next: string | null } }> {
    const parsed = listSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("appStore.checkDetails") };
    try {
        const { environment } = await editorIn(parsed.data);
        const { prefix, after } = parsed.data;
        const result = await runOperation(environment.id, { op: "list", prefix, after, limit: PAGE });
        return { page: "keys" in result ? { rows: result.keys, next: result.next } : { rows: [], next: null } };
    } catch (caught) {
        return failure(caught, "appStore.loadFailed");
    }
}

/** One value, written out for reading. */
export async function storedValueAction(
    input: unknown
): Promise<{ error?: string; value?: { text: string; cut: boolean } }> {
    const parsed = nameSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("appStore.checkDetails") };
    try {
        const { environment } = await editorIn(parsed.data);
        const result = await runOperation(environment.id, { op: "get", key: parsed.data.name });
        if (!("found" in result) || !result.found || !("value" in result)) throw new NotHere();
        const text = JSON.stringify(result.value, null, 2);
        return { value: { text: text.slice(0, SHOWN_CHARACTERS), cut: text.length > SHOWN_CHARACTERS } };
    } catch (caught) {
        return failure(caught, "appStore.loadFailed");
    }
}

export async function storedFilesAction(
    input: unknown
): Promise<{ error?: string; page?: { rows: StoredFile[]; next: string | null } }> {
    const parsed = listSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("appStore.checkDetails") };
    try {
        const { environment } = await editorIn(parsed.data);
        const { rows, next } = await files.listFiles(environment.id, { ...parsed.data, limit: PAGE });
        const baseUrl = (await appBaseUrl()).replace(/\/$/, "");
        return { page: { rows: rows.map((row) => files.view(row, baseUrl)), next } };
    } catch (caught) {
        return failure(caught, "appStore.loadFailed");
    }
}

/** An address that opens a file for a few minutes, whoever may read it. */
export async function storedFileLinkAction(input: unknown): Promise<{ error?: string; url?: string }> {
    const parsed = nameSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("appStore.checkDetails") };
    try {
        const { environment } = await editorIn(parsed.data);
        await files.fileNamed(environment.id, parsed.data.name);
        const link = files.temporaryLink(environment.id, parsed.data.name, 300, "");
        return { url: link.url };
    } catch (caught) {
        return failure(caught, "appStore.loadFailed");
    }
}

export async function removeStoredAction(input: unknown): Promise<{ error?: string }> {
    const parsed = nameSchema.extend({ kind: z.enum(["values", "files"]) }).safeParse(input);
    if (!parsed.success) return { error: await reply("appStore.checkDetails") };
    const { kind, name, environmentId } = parsed.data;
    try {
        const who = await editorIn(parsed.data);
        if (kind === "values") await runOperation(environmentId, { op: "delete", keys: [name] });
        else await files.removeFile(environmentId, name);
        await audit(who, "deploy.appStore.remove", { name, environmentId });
        return {};
    } catch (caught) {
        return failure(caught, "appStore.removeFailed");
    }
}

export interface StoreConnection {
    readonly address: string;
    readonly key: string;
}

const connection = async (environmentId: string, version: number): Promise<StoreConnection> => ({
    address: publicApiUrl("/api/v1/store", await workingApiUrl(), await appBaseUrl()),
    key: storeKeyOf(environmentId, version)
});

export async function storeConnectionAction(
    input: unknown
): Promise<{ error?: string; connection?: StoreConnection }> {
    const parsed = placeSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("appStore.checkDetails") };
    try {
        const { environment } = await editorIn(parsed.data);
        return { connection: await connection(environment.id, environment.storeKeyVersion) };
    } catch (caught) {
        return failure(caught, "appStore.loadFailed");
    }
}

/** Replace an environment's key. The old one answers for a day more. */
export async function renewStoreKeyAction(
    input: unknown
): Promise<{ error?: string; connection?: StoreConnection }> {
    const parsed = placeSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("appStore.checkDetails") };
    try {
        const who = await editorIn(parsed.data);
        const { storeKeyVersion } = await prisma.environment.update({
            where: { id: who.environment.id },
            data: { storeKeyVersion: { increment: 1 }, storeKeyRotatedAt: new Date() },
            select: { storeKeyVersion: true }
        });
        forgetStoreKeys();
        await audit(who, "deploy.appStore.renewKey", { environmentId: who.environment.id });
        return { connection: await connection(who.environment.id, storeKeyVersion) };
    } catch (caught) {
        return failure(caught, "appStore.saveFailed");
    }
}
