"use server";

/** The Polaris TV behind a television of Places, for its "Share screen" and "Show a file". */

import { z } from "zod";
import { requireUser } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { polarisTvOf, type PlaceTv } from "@/lib/tv/show/place-tv";

const inputSchema = z.object({ device: z.string().trim().min(1).max(200) });

/** `busy` when asked too often: the screen keeps what it last knew rather than say there is no TV. */
export type PlaceTvAnswer = { readonly tv: PlaceTv | null } | { readonly busy: true };

export async function placeTvAction(input: unknown): Promise<PlaceTvAnswer> {
    const user = await requireUser();
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return { tv: null };
    const throttle = await rateLimit(`place-tv:${user.id}`, 60, 60_000);
    if (!throttle.ok) return { busy: true };
    return { tv: await polarisTvOf(user, parsed.data.device) };
}
