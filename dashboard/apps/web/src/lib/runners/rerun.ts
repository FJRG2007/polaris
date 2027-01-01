/**
 * What a run can be asked to do on GitHub. The repository is one of the owner's
 * own, resolved by the caller, and the run id is a number by the time it is
 * here, so neither can be used to name anything else.
 */

import { github } from "./ci-repos";
import { recordAudit } from "@/lib/audit-service";
import { forgetReads, type Repo } from "./actions-api";
import { RUN_ACTIONS, type RunAction } from "./run-actions-list";

export { RUN_ACTIONS, type RunAction };

export type RunActionResult = "done" | "refused" | "github";

const DEBUG = JSON.stringify({ enable_debug_logging: true });

const CALLS: Record<RunAction, { method: "POST" | "DELETE"; path: string; ok: number; body?: string }> = {
    rerun: { method: "POST", path: "/rerun", ok: 201 },
    rerunFailed: { method: "POST", path: "/rerun-failed-jobs", ok: 201 },
    rerunDebug: { method: "POST", path: "/rerun", ok: 201, body: DEBUG },
    rerunFailedDebug: { method: "POST", path: "/rerun-failed-jobs", ok: 201, body: DEBUG },
    cancel: { method: "POST", path: "/cancel", ok: 202 },
    forceCancel: { method: "POST", path: "/force-cancel", ok: 202 },
    deleteLogs: { method: "DELETE", path: "/logs", ok: 204 },
    delete: { method: "DELETE", path: "", ok: 204 }
};

export async function actOnRun(actorId: string, repo: Repo, runId: number, action: RunAction): Promise<RunActionResult> {
    const call = CALLS[action];
    let status: number;
    try {
        const res = await github(repo, `/actions/runs/${runId}${call.path}`, {
            method: call.method,
            body: call.body,
            signal: AbortSignal.timeout(15_000)
        });
        status = res.status;
    } catch {
        return "github";
    }
    // 409 is a run that can no longer be canceled, 422 one too old to run again.
    if (status !== call.ok) return [403, 409, 422].includes(status) ? "refused" : "github";
    forgetReads(repo);
    await recordAudit({
        actorId,
        action: `runner.run.${action}`,
        targetType: "repository",
        targetId: `${repo.owner}/${repo.repo}`,
        metadata: { run: runId }
    });
    return "done";
}
