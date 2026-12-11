/**
 * `POST /api/hospitality/v1/stock/movements`: a purchase received, an
 * adjustment or waste, recorded as the stock screen records it (the venue's
 * stock lock, the average cost moved by a purchase, the low-stock bell and
 * sold-out-by-stock after it). Idempotent by the caller's `id`: the same id
 * again records nothing and answers 200; an id already used for another
 * venue or item answers 409. Needs `hospitality.manage`.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { recordMovement } from "../../../../../../lib/stock";
import { ApiProblem, apiRoute, parseBody } from "../../../../../../lib/api";
import { movementInput } from "../../../../../../model/stock-schemas";
import { API_MOVEMENT_KINDS, type ApiMovementKind } from "../../../../../../model/api";

const body = z
    .object({
        id: z.string().uuid(),
        venueId: z.string().uuid(),
        itemId: z.string().uuid(),
        kind: z.enum(Object.keys(API_MOVEMENT_KINDS) as [ApiMovementKind, ...ApiMovementKind[]]),
        quantity: z.number(),
        reason: z.string().optional(),
        unitCost: z.number().int().nullable().optional()
    })
    .strict();

export const POST = apiRoute({ scope: "hospitality.stock.write", weight: "write" }, async (call) => {
    const raw = await parseBody(call.request, body);
    // The screen's own schema and its rules (waste needs a reason, only an adjustment may be negative).
    const input = movementInput.parse({ ...raw, kind: API_MOVEMENT_KINDS[raw.kind] });
    const stored = await prisma.hospitalityStockMovement.findUnique({ where: { id: input.id }, select: { venueId: true, itemId: true } });
    if (stored) {
        if (stored.venueId !== input.venueId || stored.itemId !== input.itemId) throw new ApiProblem("conflict", "api.idTaken");
        return { body: { id: input.id, created: false } };
    }
    await recordMovement(input, call.caller.actor);
    return { status: 201, body: { id: input.id, created: true } };
});
