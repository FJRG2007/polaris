/**
 * One router's devices, a page at a time, searched and filtered here.
 *
 * A route rather than a server action: an update renames every action under an
 * open tab, and the list is read again on a timer. An administrator's alone,
 * like the rest of the Router app.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { backgroundUser } from "@/lib/session";
import { routerLockRefusal } from "@/lib/router/app-lock-gate";
import { readerWords } from "@/lib/i18n/reader-words";
import { clientIp } from "@/lib/request-context";
import * as service from "@/lib/router/equipment/service";
import * as clients from "@/lib/router/equipment/clients/service";
import { syncAddresses } from "@/lib/router/equipment/clients/policies";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const idSchema = z.string().uuid();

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
    const id = idSchema.safeParse((await params).id);
    if (!id.success)
        return NextResponse.json({ error: t("equipment.errors.invalid") }, { status: 400 });
    const query = Object.fromEntries(new URL(request.url).searchParams);
    try {
        const list = await clients.listClients(id.data, query, {
            fresh: query.fresh === "1",
            // The machine the operator is on, so the screen can say "this device".
            selfIp: (await clientIp()) ?? null
        });
        // A lease that moved would leave a policy missing its device: repair the list.
        void clients
            .readClients(id.data, {})
            .then((read) => syncAddresses(id.data, read))
            .catch(() => undefined);
        return NextResponse.json(list, { headers: { "cache-control": "no-store" } });
    } catch (error) {
        if (error instanceof z.ZodError)
            return NextResponse.json({ error: t("equipment.errors.invalid") }, { status: 400 });
        try {
            const refusal = service.refusalFrom(error);
            return NextResponse.json(
                { error: t(`equipment.errors.${refusal.code}`) },
                { status: 502 }
            );
        } catch {
            console.error("polaris: the devices of a router could not be read:", error);
            return NextResponse.json({ error: t("errors.generic") }, { status: 500 });
        }
    }
}
