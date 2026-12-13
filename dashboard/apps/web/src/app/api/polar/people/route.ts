/**
 * GET /api/polar/people?q=<name> - people the signed-in person may send a Polar
 * chat to. The same search every people picker uses, so whoever has taken
 * themselves out of it, or blocked the searcher, is not offered here either -
 * nor is anybody who could not open Polar to read it.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller, polarUsersAmong } from "@/lib/polar/access";
import { findPeople } from "@/lib/people-search";
import { rateLimit } from "@/lib/rate-limit-service";
import { LookupThrottled } from "@/lib/people/lookup-guard";
import { throttledMessage } from "@/lib/people/lookup-refusal";

export const dynamic = "force-dynamic";

const querySchema = z.string().trim().min(2).max(100);

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const query = querySchema.safeParse(new URL(request.url).searchParams.get("q"));
    if (!query.success) return NextResponse.json({ results: [], withheld: 0 });
    const limited = await rateLimit(`polar-people:${user.id}`, 60, 60_000);
    if (!limited.ok) return throttled(new LookupThrottled(limited.retryAfterMs));
    // Reachable means able to open Polar, not the chat: somebody with the chat
    // switched off can still be sent a Polar conversation, somebody barred from
    // Polar cannot, and the send refuses them.
    try {
        const found = await findPeople({ id: user.id }, query.data, {
            reachableOnly: true,
            reachable: polarUsersAmong
        });
        return NextResponse.json({ results: found.people, withheld: found.withheld });
    } catch (caught) {
        if (!(caught instanceof LookupThrottled)) throw caught;
        return throttled(caught);
    }
}

async function throttled(caught: LookupThrottled): Promise<Response> {
    return NextResponse.json(
        { error: await throttledMessage(caught), results: [], withheld: 0 },
        {
            status: 429,
            headers: { "Retry-After": String(Math.max(1, Math.ceil(caught.retryAfterMs / 1000))) }
        }
    );
}
