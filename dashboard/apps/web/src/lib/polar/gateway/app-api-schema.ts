/**
 * What `/api/v1/apps` and its MCP tools take. Apart from the store, so the API
 * reference can describe it without a database.
 *
 * Pure.
 */

import { z } from "zod";
import { appRulesSchema } from "@/lib/polar/gateway/app-rules";

const name = z.string().trim().min(1).max(60);

/** Every field optional: one left out keeps what is stored. */
export const appChangeSchema = z
    .object({
        name,
        systemPrompt: z.string().max(20_000),
        model: z.string().trim().max(300).nullable(),
        monthlyTokens: z.number().int().min(1).max(2_147_483_647).nullable(),
        monthlyRequests: z.number().int().min(1).max(1e9).nullable(),
        monthlyUsd: z.number().min(0.01).max(1e7).multipleOf(0.01).nullable(),
        rules: appRulesSchema.nullable()
    })
    .partial()
    .strict();

export const appCreateSchema = appChangeSchema.extend({ name });
