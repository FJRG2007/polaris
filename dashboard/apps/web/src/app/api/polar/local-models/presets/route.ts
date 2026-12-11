/**
 * POST /api/polar/local-models/presets - the reader's own inference presets:
 * create, change or delete one, or choose one for a model. Every step names
 * its owner; somebody viewing as another person cannot write.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { localModelsCaller, readJsonBody, refuse } from "@/lib/polar/local-models/caller";
import { deletePreset, pickPreset, savePreset } from "@/lib/polar/local-models/presets";

export const dynamic = "force-dynamic";

const id = z.string().uuid();

const bodySchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("create"), preset: z.unknown() }).strict(),
    z.object({ kind: z.literal("update"), id, preset: z.unknown() }).strict(),
    z.object({ kind: z.literal("delete"), id }).strict(),
    z.object({ kind: z.literal("pick"), model: z.string().max(400), presetId: id.nullable() }).strict()
]);

const statusOf = (refusal: string): number => (refusal === "missing" ? 404 : refusal === "invalid" ? 400 : 409);

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const caller = await localModelsCaller(user, "use");
    if (caller instanceof NextResponse) return caller;
    if (!caller.writes) return refuse("view-as", 403);
    const raw = await readJsonBody(request, caller.user.id, "presets");
    if (raw instanceof NextResponse) return raw;
    const body = bodySchema.safeParse(raw);
    if (!body.success) return refuse("invalid", 400);
    const owner = caller.user.id;
    switch (body.data.kind) {
        case "create":
        case "update": {
            const saved = await savePreset(owner, body.data.preset, body.data.kind === "update" ? body.data.id : undefined);
            return typeof saved === "string" ? refuse(saved, statusOf(saved)) : NextResponse.json(saved);
        }
        case "delete":
            return (await deletePreset(owner, body.data.id)) ? NextResponse.json({}) : refuse("missing", 404);
        case "pick": {
            const refusal = await pickPreset(owner, body.data.model, body.data.presetId);
            return refusal ? refuse(refusal, statusOf(refusal)) : NextResponse.json({});
        }
    }
}
