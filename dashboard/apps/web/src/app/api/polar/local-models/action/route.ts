/**
 * POST /api/polar/local-models/action - one step on a machine's models.
 *
 * On a server, for an administrator: turn its model server on, start it again
 * when it stopped answering, download from Hugging Face (a GGUF file for
 * Ollama and llama.cpp, or a safetensors snapshot for vLLM and SGLang), install from the
 * model list (`local`), pause, resume, cancel or clear a download, load,
 * unload or remove a model, save a model's settings, or the server's own.
 *
 * On one of the caller's own computers (`computer:<id>`, `agents.manage`):
 * the steps its runner takes (`local`: install or remove the runtime, pull,
 * pause, cancel or remove a model), sent to it while it is online.
 *
 * Body: `{ server, action: { kind, ... } }`. Answers `{}` or `{ error, ... }`
 * with the code the screen words.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import * as core from "@polaris/core";
import { polarCaller } from "@/lib/polar/access";
import { localModelsCaller, readJsonBody, refuse } from "@/lib/polar/local-models/caller";
import * as params from "@/lib/polar/local-models/params";
import * as rows from "@/lib/polar/server-models/rows";
import { serverModelAction } from "@/lib/polar/server-models/service";
import { readTarget, targetIdSchema } from "@/lib/polar/local-models/targets";
import { isSnapshotRef } from "@/lib/polar/local-models/snapshot-ref";

export const dynamic = "force-dynamic";

const tag = z.string().max(240).refine((value) => rows.isModelTag(value) && !rows.isProfileTag(value));
const ref = z.string().max(240);

const actionSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("turn-on") }).strict(),
    z.object({ kind: z.literal("restart") }).strict(),
    z.object({ kind: z.literal("local"), step: core.localInstallActionSchema }).strict(),
    z.object({ kind: z.literal("download"), repo: z.string().max(192), quant: z.string().max(40) }).strict(),
    z.object({ kind: z.literal("snapshot"), repo: z.string().max(192) }).strict(),
    z.object({ kind: z.enum(["pause", "resume", "cancel", "clear"]), ref }).strict(),
    z.object({ kind: z.enum(["load", "unload", "remove"]), tag }).strict(),
    z.object({ kind: z.literal("settings"), tag, setting: params.modelSettingSchema }).strict(),
    z.object({ kind: z.literal("engine"), settings: params.engineSettingsSchema }).strict()
]);

const bodySchema = z.object({ server: targetIdSchema, action: actionSchema }).strict();

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const caller = await localModelsCaller(user, "use");
    if (caller instanceof NextResponse) return caller;
    if (!caller.writes) return refuse("forbidden", 403);
    const raw = await readJsonBody(request, caller.user.id, "action");
    if (raw instanceof NextResponse) return raw;
    const body = bodySchema.safeParse(raw);
    if (!body.success) return refuse("invalid", 400);
    const { server, action } = body.data;
    const actor = caller.user.id;
    const target = readTarget(server)!;
    if (target.kind === "computer") {
        if (!caller.computers) return refuse("forbidden", 403);
        if (action.kind !== "local") return refuse("invalid", 400);
        const { localInstallOn } = await import("@/lib/computers/computer-service");
        const refusal = await localInstallOn(actor, target.id, action.step);
        return refusal ? refuse(refusal, 409) : NextResponse.json({});
    }
    if (!caller.admin) return refuse("forbidden", 403);
    try {
        switch (action.kind) {
            case "restart": {
                const { restartEngine } = await import("@/lib/polar/local-models/runtime");
                const refusal = await restartEngine(server);
                return refusal ? refuse(refusal, 409) : NextResponse.json({});
            }
            case "local": {
                const refusal = await serverModelAction(actor, server, action.step);
                return refusal ? refuse(refusal, 409) : NextResponse.json({});
            }
            case "turn-on": {
                const refusal = await serverModelAction(actor, server, { kind: "runtime" });
                return refusal ? refuse(refusal, 409) : NextResponse.json({});
            }
            case "download": {
                const { startDownload } = await import("@/lib/polar/local-models/downloads");
                const refusal = await startDownload(actor, server, action.repo, action.quant);
                return refusal ? refuse(refusal, refusal === "rate-limited" ? 429 : 409) : NextResponse.json({});
            }
            case "snapshot": {
                const { startSnapshot } = await import("@/lib/polar/local-models/snapshots");
                const refusal = await startSnapshot(actor, server, action.repo);
                return refusal ? refuse(refusal, refusal === "rate-limited" ? 429 : 409) : NextResponse.json({});
            }
            case "pause":
            case "resume":
            case "cancel": {
                const { controlDownload } = await import("@/lib/polar/local-models/downloads");
                const refusal = await controlDownload(server, action.ref, action.kind);
                return refusal ? refuse(refusal, 409) : NextResponse.json({});
            }
            case "clear": {
                const { clearDownload } = await import("@/lib/polar/local-models/downloads");
                const refusal = await clearDownload(server, action.ref);
                return refusal ? refuse(refusal, 409) : NextResponse.json({});
            }
            case "load":
            case "unload": {
                const runtime = await import("@/lib/polar/local-models/runtime");
                const refusal = action.kind === "load" ? await runtime.loadModel(server, action.tag) : await runtime.unloadModel(server, action.tag);
                return refusal ? refuse(refusal, 409) : NextResponse.json({});
            }
            case "remove": {
                if (isSnapshotRef(action.tag)) {
                    const { removeSnapshot } = await import("@/lib/polar/local-models/snapshots");
                    const refusal = await removeSnapshot(server, action.tag);
                    return refusal ? refuse(refusal, 409) : NextResponse.json({});
                }
                // `serverModelAction` takes a catalog tag by type; a Hub model's
                // reference is checked above and removed the same way.
                const refusal = await serverModelAction(actor, server, { kind: "remove", tag: action.tag });
                return refusal ? refuse(refusal, 409) : NextResponse.json({});
            }
            case "settings": {
                const { saveModelSetting } = await import("@/lib/polar/local-models/runtime");
                const saved = await saveModelSetting(actor, server, action.tag, action.setting);
                return typeof saved === "string" ? refuse(saved, 409) : NextResponse.json(saved);
            }
            case "engine": {
                const { saveEngineSettings } = await import("@/lib/polar/local-models/runtime");
                const refusal = await saveEngineSettings(actor, server, action.settings);
                return refusal ? refuse(refusal, 409) : NextResponse.json({});
            }
        }
    } catch (error) {
        console.error("polar: a step on a server's models failed:", error);
        return refuse("unreachable", 502);
    }
}
