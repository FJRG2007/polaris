/**
 * Translates again from a translation card: the person edited the text, or
 * picked other languages. The same path as a translation asked in the chat
 * (`lib/polar/intents/run.ts`): a stored DeepL or Google key first, the quick
 * model otherwise. Nothing is saved; the card keeps what it shows.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { getLocale } from "@/lib/i18n/request";
import { polarCaller } from "@/lib/polar/access";
import { sessionCan } from "@/lib/session";
import { readCappedBody } from "@/lib/request-body";
import { rateLimit } from "@/lib/rate-limit-service";
import { translateText } from "@/lib/polar/intents/run";
import { INTENT_TRANSLATE_MAX } from "@/lib/polar/intents/detect";

export const dynamic = "force-dynamic";

const tag = z
    .string()
    .min(2)
    .max(35)
    .regex(/^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/);

const bodySchema = z.object({
    text: z.string().trim().min(1).max(INTENT_TRANSLATE_MAX),
    from: tag.nullable().default(null),
    to: tag
});

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const limited = await rateLimit(`polar-widget-translate:${user.id}`, 60, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const bytes = await readCappedBody(request, 16 * 1024);
    if (!bytes) return NextResponse.json({ error: "too_large" }, { status: 413 });
    let raw: unknown;
    try {
        raw = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return NextResponse.json({ error: "invalid" }, { status: 400 });
    }
    const body = bodySchema.safeParse(raw);
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const keyed = await sessionCan(user, "translate.use").catch(() => false);
    const answer = await translateText(
        user.id,
        body.data.text,
        body.data.from,
        body.data.to,
        await getLocale(),
        keyed
    ).catch(() => null);
    const view = answer?.visual.view;
    if (!view || view.kind !== "translation") {
        return NextResponse.json({ error: "unavailable" }, { status: 503 });
    }
    return NextResponse.json({ translation: view.translation, from: view.from ?? null, to: view.to });
}
