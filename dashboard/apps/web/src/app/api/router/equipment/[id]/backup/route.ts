/**
 * A text export kept on a router, handed to the administrator who asks. A route
 * rather than an action: the answer is a file. Only Polaris' own export names are
 * served, and only when the router returns the whole file.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { backgroundUser } from "@/lib/session";
import { routerLockRefusal } from "@/lib/router/app-lock-gate";
import { recordAudit } from "@/lib/audit-service";
import { readerWords } from "@/lib/i18n/reader-words";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { refusalFrom } from "@/lib/router/equipment/service";
import { readBackupText, SystemRefusal } from "@/lib/router/equipment/system-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
    const user = await backgroundUser();
    if (!user?.isAdmin)
        return NextResponse.json(
            { error: (await readerWords("api"))("errors.forbidden") },
            { status: 403 }
        );
    const locked = await routerLockRefusal();
    if (locked) return locked;
    const t = await readerWords("router");
    const routerId = (await params).id;
    const name = new URL(request.url).searchParams.get("name");
    try {
        const file = await readBackupText({ routerId, name });
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.system.backup.download",
            targetType: "network-equipment",
            targetId: routerId
        });
        return new Response(file.text, {
            headers: {
                "content-type": "text/plain; charset=utf-8",
                "content-disposition": `attachment; filename="${file.name}"`,
                "cache-control": "no-store",
                "x-content-type-options": "nosniff",
                ...downloadTicketHeaders(request)
            }
        });
    } catch (error) {
        if (error instanceof SystemRefusal)
            return NextResponse.json(
                { error: t(`equipment.system.errors.${error.code}`) },
                { status: 404 }
            );
        if (error instanceof z.ZodError)
            return NextResponse.json({ error: t("equipment.errors.invalid") }, { status: 400 });
        try {
            const refusal = refusalFrom(error);
            return NextResponse.json(
                { error: t(`equipment.errors.${refusal.code}`) },
                { status: 502 }
            );
        } catch {
            console.error("polaris: a router backup download failed:", error);
            return NextResponse.json({ error: t("errors.generic") }, { status: 500 });
        }
    }
}
