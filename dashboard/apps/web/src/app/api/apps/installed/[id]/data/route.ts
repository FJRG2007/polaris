/**
 * An installed app's own data as a file: downloaded from the uninstall dialog
 * before the data goes (GET), and read back into the app once it is installed
 * again (POST). Only whoever may uninstall the install may take its data out or
 * put it back (`uninstallAccess`).
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { apiUser } from "@/lib/api-session";
import { readerWords } from "@/lib/i18n/reader-words";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { uninstallAccess } from "@/lib/apps/install-access";
import { AppDataTooLarge, MAX_IMPORT_BYTES, exportAppData, importAppData } from "@/lib/apps/app-data-export";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const IdSchema = z.string().uuid();

async function installOf(request: { id: string }): Promise<{ catalogId: string } | Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const t = await readerWords("api");
    const id = IdSchema.safeParse(request.id);
    const access = id.success ? await uninstallAccess(user, id.data) : null;
    const row = access && id.success
        ? await prisma.installedApp.findUnique({ where: { id: id.data }, select: { catalogId: true } })
        : null;
    return row ?? Response.json({ error: t("errors.notFound") }, { status: 404 });
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
    const install = await installOf(await context.params);
    if (install instanceof Response) return install;
    const t = await readerWords("api");
    try {
        const { loadedBundle } = await import("@/lib/app-bundles/loader");
        const file = await exportAppData(install.catalogId, loadedBundle(install.catalogId)?.manifest.version);
        const day = file.exportedAt.slice(0, 10);
        return new Response(JSON.stringify(file), {
            headers: {
                "content-type": "application/json; charset=utf-8",
                "content-disposition": `attachment; filename="${install.catalogId}-data-${day}.json"`,
                "cache-control": "no-store",
                ...downloadTicketHeaders(request)
            }
        });
    } catch (error) {
        if (error instanceof AppDataTooLarge) return Response.json({ error: t("errors.fileTooLarge") }, { status: 413 });
        console.error(`polaris: ${install.catalogId}'s data could not be exported:`, error);
        return Response.json({ error: t("errors.exportFailed") }, { status: 500 });
    }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
    const install = await installOf(await context.params);
    if (install instanceof Response) return install;
    const t = await readerWords("api");
    const length = Number(request.headers.get("content-length") ?? 0);
    if (length > MAX_IMPORT_BYTES) return Response.json({ error: t("errors.fileTooLarge") }, { status: 413 });
    const text = await request.text();
    if (text.length > MAX_IMPORT_BYTES) return Response.json({ error: t("errors.fileTooLarge") }, { status: 413 });
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return Response.json({ error: t("errors.unreadable") }, { status: 400 });
    }
    try {
        return Response.json(await importAppData(install.catalogId, raw));
    } catch (error) {
        if (error instanceof z.ZodError || (error instanceof Error && error.message.includes("another app")))
            return Response.json({ error: t("errors.unreadable") }, { status: 400 });
        console.error(`polaris: ${install.catalogId}'s data could not be imported:`, error);
        return Response.json({ error: t("errors.fileReadFailed") }, { status: 500 });
    }
}
