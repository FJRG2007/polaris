/**
 * Booting a one-job runner on a Buildkite hosted agent.
 *
 * REST API v2: buildkite.com/docs/apis/rest-api. Polaris writes its own pipeline
 * and cluster secret, then creates one build per job with the sealed start script
 * in the build environment.
 */

import type { BuildkiteConfig } from "@polaris/core";
import type { CiDriver, CiRunState } from "./driver";
import { CiProviderError, providerRequest } from "./http";
import { PAYLOAD_DECRYPT, PAYLOAD_KEY_VARIABLE } from "./payload";

const API = "https://api.buildkite.com/v2";
const PIPELINE = "polaris-runner";
/** The API requires a repository on a pipeline. The step skips the checkout, so
 *  this public one is never read, and none of the person's is named. */
const UNUSED_REPOSITORY = "https://github.com/actions/runner.git";

const headers = (token: string) => ({ Authorization: `Bearer ${token}` });
const org = (config: BuildkiteConfig) => `${API}/organizations/${encodeURIComponent(config.organization)}`;

export function buildkiteSteps(queue: string): string {
    // `$$` is Buildkite's escape: the variable is read by the shell on the agent,
    // not substituted when the pipeline is uploaded.
    return `# Written by Polaris. It boots one GitHub Actions runner for one job.
agents:
  queue: "${queue}"
steps:
  - label: "Polaris runner"
    checkout:
      skip: true
    secrets:
      - ${PAYLOAD_KEY_VARIABLE}
    command: |
      printf '%s' "$$POLARIS_PAYLOAD" | ${PAYLOAD_DECRYPT}
`;
}

export async function buildkiteAccount(token: string): Promise<{ accountId: string; label: string }> {
    const me = await providerRequest<{ id?: string; name?: string; email?: string }>(`${API}/user`, headers(token));
    if (!me?.id) throw new CiProviderError("credentials", null, "Buildkite did not say whose token this is");
    return { accountId: me.id, label: me.name || me.email || "Buildkite" };
}

/** A create that may find the thing already there. */
async function exists(run: () => Promise<unknown>): Promise<boolean> {
    try {
        await run();
        return false;
    } catch (caught) {
        if (caught instanceof CiProviderError && caught.status === 422) return true;
        throw caught;
    }
}

export const buildkiteDriver: CiDriver<BuildkiteConfig> = {
    async setup({ token, config, key }) {
        const pipeline = {
            name: PIPELINE,
            repository: UNUSED_REPOSITORY,
            cluster_id: config.clusterId,
            configuration: buildkiteSteps(config.queue)
        };
        const created = await exists(() =>
            providerRequest(`${org(config)}/pipelines`, headers(token), { method: "POST", body: pipeline })
        );
        if (created) {
            await providerRequest(`${org(config)}/pipelines/${PIPELINE}`, headers(token), {
                method: "PATCH",
                body: {
                    repository: pipeline.repository,
                    configuration: pipeline.configuration,
                    cluster_id: config.clusterId
                }
            });
        }

        const secrets = `${org(config)}/clusters/${config.clusterId}/secrets`;
        const already = await exists(() =>
            providerRequest(secrets, headers(token), {
                method: "POST",
                body: { key: PAYLOAD_KEY_VARIABLE, value: key }
            })
        );
        if (already) {
            const list = await providerRequest<Array<{ id: string; key: string }>>(
                `${secrets}?per_page=100`,
                headers(token)
            );
            const held = (list ?? []).find((entry) => entry.key === PAYLOAD_KEY_VARIABLE);
            if (!held) throw new CiProviderError("setup", 422, "Buildkite refused the cluster secret");
            await providerRequest(`${secrets}/${encodeURIComponent(held.id)}/value`, headers(token), {
                method: "PUT",
                body: { value: key }
            });
        }
        return { ...config, pipeline: PIPELINE };
    },

    async start({ token, config, sealed }) {
        if (!config.pipeline) throw new CiProviderError("setup", null, "Buildkite is not set up yet");
        const build = await providerRequest<{ number?: number; web_url?: string }>(
            `${org(config)}/pipelines/${config.pipeline}/builds`,
            headers(token),
            {
                method: "POST",
                body: {
                    commit: "HEAD",
                    branch: "main",
                    message: "Polaris runner",
                    ignore_pipeline_branch_filters: true,
                    env: { POLARIS_PAYLOAD: sealed, BUILDKITE_SKIP_CHECKOUT: "true" }
                }
            }
        );
        if (!build?.number) throw new CiProviderError("setup", null, "Buildkite created no build");
        return { externalId: String(build.number), externalUrl: build.web_url ?? null };
    },

    async state({ token, config, externalId }): Promise<CiRunState> {
        const build = await providerRequest<{ state?: string }>(
            `${org(config)}/pipelines/${config.pipeline}/builds/${encodeURIComponent(externalId)}`,
            headers(token)
        );
        const state = build?.state ?? "";
        if (state === "passed") return { phase: "done" };
        if (["failed", "canceled", "skipped", "not_run", "blocked"].includes(state)) {
            return { phase: "failed", detail: state };
        }
        return { phase: state === "running" || state === "canceling" ? "running" : "pending" };
    },

    async cancel({ token, config, externalId }) {
        await providerRequest(
            `${org(config)}/pipelines/${config.pipeline}/builds/${encodeURIComponent(externalId)}/cancel`,
            headers(token),
            { method: "PUT" }
        );
    }
};
