/**
 * The apps each of the person's computers lets Polar use, read from the
 * computer, and removing one. Removing only ever takes away: allowing an app is
 * answered at the computer and nowhere else.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";
import { controllableComputers } from "@/lib/polar/computer-tools";
import { runComputerStep } from "@/lib/computers/computer-workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const removeSchema = z.object({ computerId: z.string().uuid(), key: z.string().min(1).max(1_000) }).strict();

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const computers = await controllableComputers(user.id);
    const listed = await Promise.all(
        computers.map(async ({ id, name }) => {
            const answer = await runComputerStep(id, user.id, { kind: "grants" });
            return { id, name, apps: answer?.ok ? (answer.grants ?? []) : null };
        })
    );
    return NextResponse.json({ computers: listed });
}

export async function DELETE(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const limited = await rateLimit(`polar-computer-apps:${user.id}`, 60, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = removeSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    // The id is the reader's to send; only one of their own computers is asked.
    const computers = await controllableComputers(user.id);
    if (!computers.some((computer) => computer.id === body.data.computerId))
        return NextResponse.json({ error: "not_found" }, { status: 404 });
    const answer = await runComputerStep(body.data.computerId, user.id, { kind: "revoke", key: body.data.key });
    return answer?.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "failed" }, { status: 502 });
}
