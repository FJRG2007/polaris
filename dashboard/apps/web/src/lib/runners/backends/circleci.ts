/**
 * Booting a one-job runner on CircleCI.
 *
 * API v2: circleci.com/docs/api/v2. A pipeline is triggered with the sealed start
 * script cut into pipeline parameters (100 of them at most, 512 characters each,
 * and documented as not secret, hence sealed).
 *
 * The run endpoint takes no inline configuration, only a branch of a repository
 * to read it from, so every install points at the same file in Polaris's public
 * repository. It holds no secret: the start script arrives sealed, per job.
 * Nothing is created in the person's GitHub account.
 */

import type { CircleciConfig } from "@polaris/core";
import type { CiDriver, CiRunState } from "./driver";
import { CiProviderError, providerRequest } from "./http";
import { PAYLOAD_DECRYPT, PAYLOAD_KEY_VARIABLE } from "./payload";

const API = "https://circleci.com/api/v2";
const CHUNK = 512;
const CHUNKS = 40;

/** Where the configuration is read from: FJRG2007/polaris, by GitHub's id. A
 *  test holds the file there to what `circleciConfigFile` renders. */
export const CIRCLECI_CONFIG_SOURCE = {
    repoId: "1304430440",
    path: "runner/circleci.yml",
    branch: "main"
} as const;
const PROJECT = "polaris-runner";

export function circleciConfigFile(): string {
    const names = Array.from({ length: CHUNKS }, (_, index) => `p${index}`);
    const parameters = names.map((name) => `  ${name}:\n    type: string\n    default: ""`).join("\n");
    const joined = names.map((name) => `<< pipeline.parameters.${name} >>`).join("");
    return `# Read by the CircleCI project Polaris sets up. It boots one GitHub Actions
# runner for one job. Generated: see lib/runners/backends/circleci.ts.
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

interface Organization {
    name: string;
    slug: string;
    "vcs-type": string;
}

interface Project {
    id?: string;
    slug?: string;
}

/** Only an organization of CircleCI's own has projects tied to no repository;
 *  one signed in through GitHub or Bitbucket names a repository per project. */
export function pickOrganization(all: readonly Organization[]): Organization | null {
    return all.find((org) => org["vcs-type"] === "circleci") ?? null;
}

const refused = (caught: unknown): boolean =>
    caught instanceof CiProviderError && caught.status !== null && caught.status < 500;

/** The project the runs go in: the one made before, or a new one. */
async function ownProject(
    token: string,
    held: string | undefined,
    taken: readonly string[]
): Promise<Required<Project>> {
    const read = async (slug: string): Promise<Required<Project> | null> => {
        if (taken.includes(slug)) return null;
        try {
            const found = await providerRequest<Project>(`${API}/project/${slug}`, headers(token));
            return found?.id ? { id: found.id, slug: found.slug ?? slug } : null;
        } catch (caught) {
            if (refused(caught)) return null;
            throw caught;
        }
    };
    const before = held ? await read(held) : null;
    if (before) return before;

    const all = await providerRequest<Organization[]>(`${API}/me/collaborations`, headers(token));
    const organization = pickOrganization(all ?? []);
    if (!organization) {
        throw new CiProviderError(
            "setup",
            null,
            "This CircleCI token has no CircleCI organization (one not tied to GitHub or Bitbucket). Create one at app.circleci.com, then save again"
        );
    }
    // A name already in use is read back; failing that, another one is taken.
    for (const name of [PROJECT, `${PROJECT}-${taken.length + 2}`]) {
        try {
            const made = await providerRequest<Project>(
                `${API}/organization/${organization.slug}/project`,
                headers(token),
                { method: "POST", body: { name } }
            );
            if (made?.id && made.slug) return { id: made.id, slug: made.slug };
        } catch (caught) {
            if (!refused(caught)) throw caught;
            const there = await read(`${organization.slug}/${name}`);
            if (there) return there;
        }
    }
    throw new CiProviderError("setup", null, "CircleCI would not create the project");
}

interface Definition {
    id: string;
    config_source?: { file_path?: string; repo?: { external_id?: string } };
}

/** The pipeline definition that reads Polaris's file. Only that one: any other
 *  would run somebody's own pipeline. */
async function ownDefinition(token: string, projectId: string): Promise<string> {
    const url = `${API}/projects/${encodeURIComponent(projectId)}/pipeline-definitions`;
    const found = await providerRequest<{ items?: Definition[] }>(url, headers(token));
    const { repoId, path } = CIRCLECI_CONFIG_SOURCE;
    const existing = (found?.items ?? []).find(
        (entry) =>
            entry.config_source?.repo?.external_id === repoId &&
            entry.config_source.file_path === path
    );
    if (existing) return existing.id;
    const source = { provider: "github_app", repo: { external_id: repoId } };
    try {
        const made = await providerRequest<{ id?: string }>(url, headers(token), {
            method: "POST",
            body: {
                name: PROJECT,
                config_source: { ...source, file_path: path },
                // Required by the API; the job has no checkout step.
                checkout_source: source
            }
        });
        if (made?.id) return made.id;
    } catch (caught) {
        if (!refused(caught)) throw caught;
    }
    throw new CiProviderError(
        "setup",
        null,
        "CircleCI would not read the runner configuration from Polaris's repository, so this account cannot run jobs. Nothing was added to your repositories"
    );
}

export const circleciDriver: CiDriver<CircleciConfig> = {
    async setup({ token, config, key, taken, remember }) {
        const project = await ownProject(token, config.projectSlug, taken);
        const placed = { ...config, projectSlug: project.slug };
        await remember(placed);
        const definitionId = await ownDefinition(token, project.id);
        await providerRequest(`${API}/project/${project.slug}/envvar`, headers(token), {
            method: "POST",
            body: { name: PAYLOAD_KEY_VARIABLE, value: key }
        });
        return { ...placed, definitionId, source: "polaris" as const };
    },

    async start({ token, config, sealed }) {
        const { definitionId, projectSlug, source } = config;
        const { branch } = CIRCLECI_CONFIG_SOURCE;
        if (!definitionId || !projectSlug || source !== "polaris")
            throw new CiProviderError("setup", null, "CircleCI is not set up yet");
        const run = await providerRequest<{ id?: string; number?: number; message?: string }>(
            `${API}/project/${projectSlug}/pipeline/run`,
            headers(token),
            {
                method: "POST",
                body: {
                    definition_id: definitionId,
                    config: { branch },
                    checkout: { branch },
                    parameters: { size: config.resourceClass, ...chunkPayload(sealed) }
                }
            }
        );
        // A 200 with no id is CircleCI accepting the call and creating nothing.
        if (!run?.id) throw new CiProviderError("setup", 200, run?.message ?? "CircleCI created no pipeline");
        return {
            externalId: run.id,
            externalUrl: `https://app.circleci.com/pipelines/${projectSlug}/${run.number ?? ""}`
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
