/**
 * GET /api/polar/local-models/canirun?server=<id> - every model of the
 * CanIRun.ai list graded for one machine: one of the deployment's servers, or
 * one of the caller's own computers (`computer:<id>`), at every size, with the
 * runtime that runs it there. Read from what the machine reported of itself;
 * nothing about it leaves Polaris.
 */

import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { readTarget } from "@/lib/polar/local-models/targets";
import { localModelsCaller, refuse } from "@/lib/polar/local-models/caller";
import { machineVerdicts } from "@/lib/polar/local-models/canirun/verdicts";
import { INSTALLED_BY_POLARIS } from "@/lib/polar/local-models/canirun/runtimes";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const caller = await localModelsCaller(user, "use");
    if (caller instanceof NextResponse) return caller;
    const target = readTarget(new URL(request.url).searchParams.get("server"));
    if (!target) return refuse("invalid", 400);
    if (target.kind === "computer") {
        if (!caller.computers) return refuse("forbidden", 403);
        const { listComputers } = await import("@/lib/computers/computer-service");
        const computer = (await listComputers(caller.user.id)).find((one) => one.id === target.id);
        if (!computer) return refuse("gone", 404);
        const install = computer.localModels?.install ?? null;
        const verdicts = machineVerdicts(install?.hardware ?? null, install?.runtimeFeature ? INSTALLED_BY_POLARIS.computerRuntime : INSTALLED_BY_POLARIS.computer);
        return NextResponse.json(verdicts, { headers: { "cache-control": "no-store" } });
    }
    if (!caller.admin) {
        // Anybody else reads only the servers an administrator offers models on.
        const { engineOn } = await import("@/lib/polar/server-models/service");
        const engine = await engineOn(target.id);
        if (!engine || engine.status !== "running") return refuse("forbidden", 403);
    }
    const { engineOn, serverHardwareOf } = await import("@/lib/polar/server-models/service");
    const { servingMachineOf } = await import("@/lib/polar/local-models/serving");
    const [hardware, engine] = await Promise.all([serverHardwareOf(target.id).catch(() => null), engineOn(target.id).catch(() => null)]);
    // vLLM and SGLang count only where the server's NVIDIA cards can run them.
    const machine = engine ? await servingMachineOf(engine.id).catch(() => null) : null;
    const eligible = machine !== null && machine.refusal === null;
    const installed = INSTALLED_BY_POLARIS.server.filter((engineName) => eligible || (engineName !== "vllm" && engineName !== "sglang"));
    return NextResponse.json(machineVerdicts(hardware, installed, eligible), { headers: { "cache-control": "no-store" } });
}
