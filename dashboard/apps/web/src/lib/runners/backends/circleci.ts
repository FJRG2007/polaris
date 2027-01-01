/**
 * Booting a one-job runner on CircleCI.
 *
 * API v2: circleci.com/docs/api/v2. A pipeline is triggered with the sealed start
 * script cut into pipeline parameters (100 of them at most, 512 characters each,
 * and documented as not secret, hence sealed).
 */

import type { CircleciConfig } from "@polaris/core";
import type { CiDriver, CiRunState } from "./driver";
import { CiProviderError, providerRequest } from "./http";
import { PAYLOAD_DECRYPT, PAYLOAD_KEY_VARIABLE } from "./payload";

const API = "https://circleci.com/api/v2";
const CHUNK = 512;
const CHUNKS = 40;

export const CIRCLECI_CONFIG_PATH = ".circleci/config.yml";

export function circleciConfigFile(): string {
    const names = Array.from({ length: CHUNKS }, (_, index) => `p${index}`);
    const parameters = names.map((name) => `  ${name}:\n    type: string\n    default: ""`).join("\n");
    const joined = names.map((name) => `<< pipeline.parameters.${name} >>`).join("");
    return `# Written by Polaris. It boots one GitHub Actions runner for one job.
# Changes made here are overwritten the next time Polaris sets CircleCI up.
version: 2.1
parameters:
  size:
    type: string
    default: medium
${parameters}
jobs:
  runner:
    machine:
      image: ubuntu-2404:current
    resource_class: << pipeline.parameters.size >>
    steps:
      - run:
          name: Polaris runner
          no_output_timeout: 5h
          command: |
            printf '%s' "${joined}" | ${PAYLOAD_DECRYPT}
workflows:
  polaris:
    when: << pipeline.parameters.p0 >>
    jobs:
      - runner
`;
}

export function chunkPayload(sealed: string): Record<string, string> {
    if (sealed.length > CHUNK * CHUNKS) throw new CiProviderError("setup", null, "The runner start script is too large");
    const parameters: Record<string, string> = {};
    for (let index = 0; index * CHUNK < sealed.length; index += 1) {
        parameters[`p${index}`] = sealed.slice(index * CHUNK, (index + 1) * CHUNK);
    }
    return parameters;
}

const headers = (token: string) => ({ "Circle-Token": token });

export async function circleciAccount(token: string): Promise<{ accountId: string; label: string }> {
    const me = await providerRequest<{ id?: string; login?: string; name?: string }>(`${API}/me`, headers(token));
    if (!me?.id) throw new CiProviderError("credentials", null, "CircleCI did not say whose token this is");
    return { accountId: me.id, label: me.login || me.name || "CircleCI" };
}

export const circleciDriver: CiDriver<CircleciConfig> = {
    async setup({ token, config, key, writeFile }) {
        const project = await providerRequest<{ id?: string }>(`${API}/project/${config.projectSlug}`, headers(token));
        if (!project?.id) throw new CiProviderError("setup", null, "CircleCI did not find that project");
        const definitions = await providerRequest<{
            items?: Array<{ id: string; config_source?: { provider?: string } }>;
        }>(`${API}/projects/${encodeURIComponent(project.id)}/pipeline-definitions`, headers(token));
        const items = definitions?.items ?? [];
        const definition =
            items.find((entry) => entry.id === config.definitionId) ??
            items.find((entry) => entry.config_source?.provider?.startsWith("github")) ??
            items[0];
        if (!definition) throw new CiProviderError("setup", null, "That CircleCI project has no pipeline yet");
        await providerRequest(`${API}/project/${config.projectSlug}/envvar`, headers(token), {
            method: "POST",
            body: { name: PAYLOAD_KEY_VARIABLE, value: key }
        });
        await writeFile(config.repo, config.branch, CIRCLECI_CONFIG_PATH, circleciConfigFile());
        return { ...config, definitionId: definition.id };
    },

    async start({ token, config, sealed }) {
        if (!config.definitionId) throw new CiProviderError("setup", null, "CircleCI is not set up yet");
        const run = await providerRequest<{ id?: string; number?: number; message?: string }>(
            `${API}/project/${config.projectSlug}/pipeline/run`,
            headers(token),
            {
                method: "POST",
                body: {
                    definition_id: config.definitionId,
                    config: { branch: config.branch },
                    checkout: { branch: config.branch },
                    parameters: { size: config.resourceClass, ...chunkPayload(sealed) }
                }
            }
        );
        // A 200 with no id is CircleCI accepting the call and creating nothing.
        if (!run?.id) throw new CiProviderError("setup", 200, run?.message ?? "CircleCI created no pipeline");
        return {
            externalId: run.id,
            externalUrl: `https://app.circleci.com/pipelines/${config.projectSlug}/${run.number ?? ""}`
        };
    },

    async state({ token, externalId }): Promise<CiRunState> {
        const id = encodeURIComponent(externalId);
        const pipeline = await providerRequest<{ state?: string; errors?: Array<{ message?: string }> }>(
            `${API}/pipeline/${id}`,
            headers(token)
        );
        if (pipeline?.state === "errored") {
            return { phase: "failed", detail: pipeline.errors?.[0]?.message ?? "The pipeline errored" };
        }
        const workflows = await providerRequest<{ items?: Array<{ id: string; status: string }> }>(
            `${API}/pipeline/${id}/workflow`,
            headers(token)
        );
        const statuses = (workflows?.items ?? []).map((entry) => entry.status);
        const bad = statuses.find((status) => ["failed", "error", "canceled", "unauthorized"].includes(status));
        // CircleCI reports a plan out of credits as an unauthorized workflow.
        if (bad) return { phase: "failed", detail: bad === "unauthorized" ? "unauthorized: plan limit" : bad };
        if (statuses.includes("success")) return { phase: "done" };
        return { phase: statuses.includes("running") ? "running" : "pending" };
    },

    async cancel({ token, externalId }) {
        const workflows = await providerRequest<{ items?: Array<{ id: string; status: string }> }>(
            `${API}/pipeline/${encodeURIComponent(externalId)}/workflow`,
            headers(token)
        );
        for (const workflow of workflows?.items ?? []) {
            if (workflow.status !== "running" && workflow.status !== "on_hold") continue;
            await providerRequest(`${API}/workflow/${encodeURIComponent(workflow.id)}/cancel`, headers(token), {
                method: "POST"
            });
        }
    }
};
