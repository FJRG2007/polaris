/**
 * What an operator chose for a repository's CI, as it travels to the workflow:
 * the `POLARIS_CI` Actions variable. Polaris writes it, the pick action reads it
 * (`.github/actions/polaris-runner/pick.mjs`), and it is also where Polaris keeps
 * the choice, so there is one copy and GitHub shows exactly what a run will see.
 */

import { z } from "zod";

export const CI_VARIABLE = "POLARIS_CI";

/** `github`: GitHub's machines only. `failover`: GitHub first, Polaris when its
 *  queue is starved. `primary`: Polaris first. `balance`: whichever queue is
 *  shorter. */
export const CI_MODES = ["github", "failover", "primary", "balance"] as const;
export type CiMode = (typeof CI_MODES)[number];

/** How long the runners count as up after Polaris last said so. */
export const CI_LEASE_SECONDS = 15 * 60;

/** Only a label made for this reaches a workflow: never `self-hosted`, which any
 *  machine of the account may carry. */
export const CI_LABEL = /^polaris[a-z0-9._-]{0,60}$/;

export const ciWorkflowFileSchema = z.string().max(120).regex(/^[A-Za-z0-9._-]+\.ya?ml$/);

export const ciChoiceSchema = z.object({
    label: z.string().regex(CI_LABEL),
    mode: z.enum(CI_MODES),
    /** The label of the repository's virtual-machine pool, for jobs that need a
     *  container engine. Absent when no such pool serves it. */
    vm: z.string().regex(CI_LABEL).optional(),
    /** A workflow file's own choice, over the repository's. */
    workflows: z.record(ciWorkflowFileSchema, z.enum(CI_MODES)).default({}),
    /** Unix seconds until which the runners count as up. */
    until: z.number().int().min(0).default(0),
    /** GitHub's machines are not serving jobs: a repository that may move does so
     *  without waiting. Absent from choices written before this. */
    degraded: z.boolean().optional(),
    free: z.number().int().min(0).default(0),
    waiting: z.number().int().min(0).default(0)
});

export type CiChoice = z.infer<typeof ciChoiceSchema>;

export function parseCiChoice(raw: string): CiChoice | null {
    try {
        const parsed = ciChoiceSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}
