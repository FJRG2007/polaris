/**
 * GET /api/finance/v1/movements[?org=<id>&search=&accountId=&limit=]: recent
 * movements, newest first, amounts signed in cents (negative is money out).
 * Scope `finance.view`.
 *
 * POST /api/finance/v1/movements[?org=<id>]: records income or an expense,
 * the same input the screen sends (`movementInput`). Scope `finance.manage`.
 */

import { z } from "zod";
import { apiRoute, body } from "../../../../../lib/api";
import { listMovements, saveMovement } from "../../../../../lib/movements";
import { movementInput, movementListInput } from "../../../../../model/schemas";

const query = z.object({
    search: z.string().max(120).default(""),
    accountId: z.string().uuid().nullable().default(null),
    limit: z.coerce.number().int().min(1).max(100).default(50)
});

const signed = (row: { type: string; transferDirection: string | null; amountCents: number }) => (row.type === "expense" || row.transferDirection === "out" ? -row.amountCents : row.amountCents);

export const GET = apiRoute({ scope: "finance.view", write: false }, async ({ actor, url }) => {
    const asked = query.parse({ search: url.searchParams.get("search") ?? undefined, accountId: url.searchParams.get("accountId"), limit: url.searchParams.get("limit") ?? undefined });
    const page = await listMovements(actor, movementListInput.parse(asked));
    return {
        movements: page.rows.map((row) => ({
            id: row.id,
            date: row.date,
            concept: row.concept,
            amountCents: signed(row),
            currency: row.currency,
            accountId: row.accountId,
            category: row.categoryName,
            contact: row.contactName || row.counterparty
        }))
    };
});

export const POST = apiRoute({ scope: "finance.manage", write: true }, async ({ actor, request }) => {
    const input = movementInput.parse({ ...(await body(request, movementInput.omit({ id: true }))), id: undefined });
    const saved = await saveMovement(actor, input);
    return { movement: { id: saved.id, date: saved.date, concept: saved.concept, amountCents: signed(saved), currency: saved.currency } };
});
