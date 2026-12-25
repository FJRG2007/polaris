/**
 * One network device's live state, read again on a timer while its card is open.
 *
 * A route rather than a server action: an update renames every action under an
 * open tab, and a timer that called one would fail on every tick until reload.
 * An administrator's alone, like the rest of the Router app.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { backgroundUser } from "@/lib/session";
import { routerLockRefusal } from "@/lib/router/app-lock-gate";
import { readerWords } from "@/lib/i18n/reader-words";
import { readEquipmentInTime } from "@/lib/router/equipment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const idSchema = z.string().uuid();

export async function GET(
    _request: Request,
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
    const id = idSchema.safeParse((await params).id);
    if (!id.success) {
        const t = await readerWords("router");
        return NextResponse.json({ error: t("equipment.errors.invalid") }, { status: 400 });
    }
    try {
        const started = Date.now();
        const reading = await readEquipmentInTime(id.data);
        const took = Date.now() - started;
        if (took >= 250) console.info(`polaris: a network device was read in ${took} ms`);
        const t = await readerWords("router");
        return NextResponse.json(
            { reading, message: reading.ok ? null : t(`equipment.errors.${reading.code}`) },
            { headers: { "cache-control": "no-store" } }
        );
    } catch (error) {
        console.error("polaris: a network device could not be read:", error);
        return NextResponse.json(
            { error: (await readerWords("router"))("errors.generic") },
            { status: 500 }
        );
    }
}
