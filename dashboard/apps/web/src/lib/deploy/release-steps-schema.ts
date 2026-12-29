/** What happens around a release as a form, an import or an action gives it. */

import { z } from "zod";

export const MIN_DRAIN_SECONDS = 10;
export const MAX_DRAIN_SECONDS = 600;
export const MAX_PRE_DEPLOY = 2000;

export const preDeployCommandSchema = z
    .string()
    .trim()
    .max(MAX_PRE_DEPLOY)
    // One line: the server refuses a command with a line break in it.
    // eslint-disable-next-line no-control-regex
    .regex(/^[^\u0000-\u001f\u007f]*$/)
    .nullable()
    .transform((value) => value || null);

export const releaseStepsSchema = z.object({
    preDeployCommand: preDeployCommandSchema,
    drainSeconds: z.number().int().min(MIN_DRAIN_SECONDS).max(MAX_DRAIN_SECONDS)
});
export type ReleaseSteps = z.infer<typeof releaseStepsSchema>;
