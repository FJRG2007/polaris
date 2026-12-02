/**
 * GET /api/polar/local-models/hf/repo?id=<owner/name>&format=&server=&context=
 * - one Hugging Face repository's quantizations with their sizes, hashes and
 * the fit of each on the chosen server at the chosen context, for an
 * administrator.
 */

import { NextResponse } from "next/server";
import * as core from "@polaris/core";
import { polarCaller } from "@/lib/polar/access";
import { localModelsCaller, refuse } from "@/lib/polar/local-models/caller";
import { hfRepo } from "@/lib/polar/local-models/hf-service";
import { gpuBudgetFor, quantFits } from "@/lib/polar/local-models/fit";
import { MAX_CONTEXT, MIN_CONTEXT } from "@/lib/polar/local-models/params";
import { engineOn, serverHardwareOf } from "@/lib/polar/server-models/service";
import { engineSettings } from "@/lib/polar/local-models/runtime";
import { engineHardware } from "@/lib/polar/local-models/fit";
import * as canirun from "@/lib/polar/local-models/canirun/evaluate";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const caller = await localModelsCaller(user, "admin");
    if (caller instanceof NextResponse) return caller;
    const params = new URL(request.url).searchParams;
    const repo = await hfRepo(caller.user.id, params.get("id"), params.get("format"));
    if (typeof repo === "string") return refuse(repo, repo === "not-found" ? 404 : repo === "rate-limited" ? 429 : 502);
    const server = core.serverIdSchema.safeParse(params.get("server"));
    const asked = Number(params.get("context"));
    const context = Number.isFinite(asked) && asked > 0 ? Math.max(MIN_CONTEXT, Math.min(MAX_CONTEXT, Math.floor(asked))) : core.PLANNED_CONTEXT_TOKENS;
    let fits: ReturnType<typeof quantFits> = repo.quants.map((quant) => ({ quant: quant.quant, estimate: null, maxContext: null }));
    let grades: (canirun.ModelEvaluation & { name: string; bits: number; vramGB: number; diskGB: number; quality: string })[] = [];
    if (server.success) {
        const [hardware, engine] = await Promise.all([serverHardwareOf(server.data), engineOn(server.data)]);
        const kv = engine ? (await engineSettings(engine)).kvCacheType : "f16";
        // A Hub file runs on either engine: rated on the one that gets more of
        // the server's cards - llama.cpp where only an AMD or Intel card is there.
        const engineFit = hardware && gpuBudgetFor(hardware, "llamacpp").bytes > gpuBudgetFor(hardware, "ollama").bytes ? "llamacpp" : "ollama";
        fits = quantFits(repo, hardware, context, kv, engineFit);
        if (hardware) {
            // CanIRun.ai's grade too, sizing each file as they size a quantization.
            const machine = canirun.canIRunHardware(engineHardware(hardware, engineFit));
            grades = repo.quants.map((quant) => {
                const vramGB = canirun.vramForFile(quant.sizeBytes);
                return { name: quant.quant, bits: 0, vramGB, diskGB: Math.round((quant.sizeBytes / 1024 ** 3) * 10) / 10, quality: "", ...canirun.evaluate(vramGB, machine, repo.paramsB ?? 0) };
            });
        }
    }
    return NextResponse.json({ repo, fits, grades, context });
}
