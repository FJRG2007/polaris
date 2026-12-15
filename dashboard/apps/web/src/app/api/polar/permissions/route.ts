/**
 * The signed-in person's Polar permissions: GET answers the mode in force (held
 * under the cap), the cap, the auto-approved kinds and the site rules; PATCH
 * changes the mode and/or the kinds. A mode above the cap is refused here, so
 * no client can raise what Polar may do on its own.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";
import { autoCategorySchema, permissionModeSchema } from "@/lib/polar/permission-mode";
import { permissionView, setPermissions, type PermissionView } from "@/lib/polar/permission-store";

export const dynamic = "force-dynamic";

const patchSchema = z
    .object({
        mode: permissionModeSchema.optional(),
        categories: z.array(autoCategorySchema).max(20).optional()
    })
    .strict();

function viewJson(view: PermissionView) {
    return {
        mode: view.mode,
        cap: view.cap,
        categories: view.categories,
        rules: view.rules.map((rule) => ({
            id: rule.id,
            pattern: rule.pattern,
            effect: rule.effect
        }))
    };
}

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    return NextResponse.json(viewJson(await permissionView(user.id)));
}

export async function PATCH(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const limited = await rateLimit(`polar-permissions:${user.id}`, 60, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = patchSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const saved = await setPermissions(user.id, body.data);
    if (saved === "above_cap") return NextResponse.json({ error: "above_cap" }, { status: 403 });
    return NextResponse.json(viewJson(saved));
}
