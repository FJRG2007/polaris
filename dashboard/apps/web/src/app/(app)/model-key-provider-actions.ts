"use server";

/**
 * The provider picker's pages. One action for the account's keys and the
 * deployment's: both pick from the same catalog, and a signed-in person may
 * see which providers exist whichever screen they are on.
 */

import { z } from "zod";
import { requireUser } from "@/lib/session";
import { providerRow, type ProviderRow } from "@/lib/agents/model-key-providers";
import { prisma } from "@polaris/db";
import {
    ensureProviderCatalog,
    providerHits,
    searchProviderCatalog,
    type ProviderHit
} from "@/lib/integrations/provider-catalog";

/** Rows on one page of the picker. */
const PAGE = 24;

/** Most of a person's own providers pinned above the list. */
const CONNECTED_MAX = 50;

const inputSchema = z.object({
    query: z.string().max(200).default(""),
    kind: z.enum(["lab", "host", "gateway", "listed", "custom"]).nullish(),
    free: z.enum(["any", "free", "trial"]).nullish(),
    wire: z.enum(["openai", "anthropic"]).nullish(),
    /** The keyset cursor the last page ended on (`encodeProviderCursor`). */
    cursor: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,400}$/)
        .nullish(),
    /** Read these back by slug instead of searching: the picker naming a value. */
    ids: z.array(z.string().min(1).max(80)).max(10).optional()
});

export async function searchKeyProvidersAction(
    input: unknown
): Promise<{ items: ProviderRow[]; next: string | null } | { error: string }> {
    const user = await requireUser();
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return { items: [], next: null };
    const { query, kind, free, wire, cursor, ids } = parsed.data;
    await ensureProviderCatalog();
    const row = (hit: ProviderHit) =>
        providerRow(hit.slug, {
            name: hit.name,
            freeTier: hit.freeTier,
            logo: hit.logo,
            status: hit.status,
            connected: hit.connected
        });
    if (ids) return { items: (await providerHits(ids)).map(row), next: null };
    // The providers this person already holds a key for come first, and are
    // the only way a deprecated one is still listed. Only on the first page.
    const connected = cursor
        ? []
        : (
              await prisma.userModelKey.findMany({
                  where: { userId: user.id },
                  select: { provider: true },
                  distinct: ["provider"],
                  take: CONNECTED_MAX
              })
          ).map((key) => key.provider);
    const page = await searchProviderCatalog({
        query: query.trim().slice(0, 80),
        kind,
        free,
        wire,
        cursor,
        connected,
        take: PAGE
    });
    return { items: page.hits.map(row), next: page.next };
}
