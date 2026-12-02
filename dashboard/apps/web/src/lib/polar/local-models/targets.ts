/**
 * Where the local models screen runs models: one of the deployment's servers
 * (`local` or a host's id, as every servers screen names them) or one of the
 * reader's own computers - a PC paired through the Polaris desktop app, whose
 * runner installs and serves models there (`local-install`). A computer is
 * addressed as `computer:<its runner id>` so one field carries either. Pure.
 */

import { z } from "zod";
import * as core from "@polaris/core";

export const COMPUTER_PREFIX = "computer:";

export type Target = { readonly kind: "server"; readonly id: string } | { readonly kind: "computer"; readonly id: string };

const computerSchema = z
    .string()
    .max(COMPUTER_PREFIX.length + 36)
    .refine((value) => value.startsWith(COMPUTER_PREFIX) && z.string().uuid().safeParse(value.slice(COMPUTER_PREFIX.length)).success);

/** A server's id or `computer:<uuid>`. */
export const targetIdSchema = z.union([core.serverIdSchema, computerSchema]);

export const computerTargetId = (runnerId: string): string => `${COMPUTER_PREFIX}${runnerId}`;

/** The target an id names, or null for anything else. */
export function readTarget(value: unknown): Target | null {
    const parsed = targetIdSchema.safeParse(value);
    if (!parsed.success) return null;
    return parsed.data.startsWith(COMPUTER_PREFIX) ? { kind: "computer", id: parsed.data.slice(COMPUTER_PREFIX.length) } : { kind: "server", id: parsed.data };
}
