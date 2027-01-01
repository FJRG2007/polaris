/**
 * Pause, resume or stop Polar on the person's own computer, from the floating
 * bar, the chat's card or a phone. It can only ever take control away or give
 * back what the person themselves held; allowing anything happens at the
 * computer.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";
import { controllableComputers } from "@/lib/polar/computer-tools";
import { runComputerStep } from "@/lib/computers/computer-workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ threadId: z.string().uuid(), action: z.enum(["pause", "resume", "stop"]) }).strict();

const OPS = {
    pause: { kind: "hold", held: true },
    resume: { kind: "hold", held: false },
    stop: { kind: "stop" }
} as const;

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const limited = await rateLimit(`polar-computer:${user.id}`, 60, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    // Only this person's computers; a task is named by their own chat.
    const computers = await controllableComputers(user.id);
    const answers = await Promise.all(
        computers.map((computer) => runComputerStep(computer.id, body.data.threadId, OPS[body.data.action]))
    );
    return NextResponse.json({ ok: answers.some((answer) => answer?.ok) });
}
