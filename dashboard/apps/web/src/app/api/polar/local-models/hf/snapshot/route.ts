/**
 * GET /api/polar/local-models/hf/snapshot?id=<owner/name>&server=<id>&context=<tokens>
 *
 * One Hugging Face model as the safetensors versions vLLM and SGLang run on a
 * server - the repository, the model it was quantized from, and its AWQ,
 * GPTQ and FP8 versions - each rated on that server's NVIDIA cards, with the
 * one that fits best picked, the engine that runs it fastest, and why the
 * server cannot run either when it cannot. For an administrator.
 */

import * as core from "@polaris/core";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import * as snapshot from "@/lib/polar/local-models/snapshot";
import * as runtimes from "@/lib/polar/local-models/canirun/runtimes";
import { hfSnapshotVariants } from "@/lib/polar/local-models/hf-service";
import { MAX_CONTEXT, MIN_CONTEXT } from "@/lib/polar/local-models/params";
import { localModelsCaller, refuse } from "@/lib/polar/local-models/caller";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const caller = await localModelsCaller(user, "admin");
    if (caller instanceof NextResponse) return caller;
    const params = new URL(request.url).searchParams;
    const server = core.serverIdSchema.safeParse(params.get("server"));
    if (!server.success) return refuse("invalid", 400);
    const found = await hfSnapshotVariants(caller.user.id, params.get("id"));
    if (typeof found === "string") return refuse(found, found === "not-found" ? 404 : found === "rate-limited" ? 429 : 502);
    const asked = Number(params.get("context"));
    const context = Number.isFinite(asked) && asked > 0 ? Math.max(MIN_CONTEXT, Math.min(MAX_CONTEXT, Math.floor(asked))) : core.PLANNED_CONTEXT_TOKENS;
    const [{ engineOn, serverHardwareOf }, { servingMachineOf }] = await Promise.all([
        import("@/lib/polar/server-models/service"),
        import("@/lib/polar/local-models/serving")
    ]);
    const [hardware, engine] = await Promise.all([serverHardwareOf(server.data).catch(() => null), engineOn(server.data).catch(() => null)]);
    const machine = engine ? await servingMachineOf(engine.id).catch(() => null) : null;
    const computeCapability = machine?.computeCapability ?? null;
    const ratings = snapshot.rateVariants(found.variants, hardware, context, computeCapability);
    const publisher = found.base.split("/")[0] ?? null;
    const chosen = machine?.refusal ? null : snapshot.chooseVariant(found.variants, hardware, context, computeCapability, publisher);
    const uses = found.variants.find((variant) => variant.id === found.base)?.uses ?? found.variants[0]?.uses ?? [];
    const runtime = runtimes.chooseRuntime("text", runtimes.hardwareClass(hardware), ["vllm", "sglang"], {
        eligible: machine?.refusal === null,
        fitsWhole: chosen !== null,
        agentic: runtimes.isAgentic(uses)
    });
    return NextResponse.json({
        base: found.base,
        context,
        refusal: machine ? machine.refusal : "no-nvidia",
        engine: runtime.here === "vllm" || runtime.here === "sglang" ? runtime.here : "vllm",
        chosen,
        variants: found.variants.map((variant) => {
            const rating = ratings.find((entry) => entry.id === variant.id);
            return {
                id: variant.id,
                format: variant.format,
                bits: variant.bits,
                gated: variant.gated,
                totalBytes: variant.totalBytes,
                files: variant.files.length,
                blocked: variant.blocked,
                estimate: rating?.estimate ?? null,
                refusal: rating?.refusal ?? null
            };
        })
    });
}
