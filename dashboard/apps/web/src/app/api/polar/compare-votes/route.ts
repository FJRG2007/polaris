/**
 * The signed-in person's own picks in model comparisons: POST keeps which
 * answer they chose, GET counts them by model. One vote per answer: a second
 * one for the same thread is ignored.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";

export const dynamic = "force-dynamic";

const VOTES_PER_MINUTE = 30;
/** The newest votes counted. */
const COUNTED = 1000;

const voteSchema = z
    .object({
        columns: z
            .array(
                z.object({ threadId: z.string().uuid(), model: z.string().min(3).max(300) }).strict()
            )
            .min(2)
            .max(4),
        winner: z.string().uuid()
    })
    .strict()
    .refine((vote) => vote.columns.some((column) => column.threadId === vote.winner));

/** The table of this migration, typed here until the client is generated. */
const votes = () =>
    (
        prisma as unknown as {
            polarCompareVote: {
                createMany(args: object): Promise<unknown>;
                findMany(args: object): Promise<{ model: string; won: boolean }[]>;
            };
        }
    ).polarCompareVote;

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const rows = await votes().findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        select: { model: true, won: true },
        take: COUNTED
    });
    const tally = new Map<string, { wins: number; shown: number }>();
    for (const row of rows) {
        const held = tally.get(row.model) ?? { wins: 0, shown: 0 };
        tally.set(row.model, { wins: held.wins + (row.won ? 1 : 0), shown: held.shown + 1 });
    }
    const models = [...tally]
        .map(([model, counts]) => ({ model, ...counts }))
        .sort((a, b) => b.wins - a.wins || a.shown - b.shown);
    return NextResponse.json({ models });
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const limited = await rateLimit(`polar-compare-vote:${user.id}`, VOTES_PER_MINUTE, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = voteSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    await votes().createMany({
        data: body.data.columns.map((column) => ({
            userId: user.id,
            threadId: column.threadId,
            model: column.model,
            won: column.threadId === body.data.winner
        })),
        skipDuplicates: true
    });
    return NextResponse.json({ ok: true });
}
