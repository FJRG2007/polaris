/** What running a workflow by hand asks, at one branch of one repository. */

import * as api from "./actions-api";
import { listBranches, listEnvironments } from "./run-extras";
import { parseDispatchInputs } from "./dispatch-inputs";
import type { DispatchForm } from "@/app/(app)/apps/runners/reads";

export async function dispatchForm(repo: api.Repo, workflow: number, ref?: string): Promise<api.Read<DispatchForm>> {
    const [workflows, { branches, main }] = await Promise.all([api.listRepoWorkflows(repo), listBranches(repo)]);
    const path = workflows.data?.find((entry) => entry.id === workflow)?.path;
    const chosen = ref ?? main;
    if (!path || !chosen) return { problem: workflows.problem ?? "missing" };
    const file = await api.workflowFile(repo, path, chosen);
    const inputs = file === null ? null : parseDispatchInputs(file);
    const environments = inputs?.some((input) => input.type === "environment") ? await listEnvironments(repo) : null;
    return { data: { ref: chosen, branches, inputs, environments } };
}
