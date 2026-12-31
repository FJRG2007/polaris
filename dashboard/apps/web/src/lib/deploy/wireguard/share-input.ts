/**
 * What the dialog that shares a port sends, whoever's port it is: a server's or a
 * machine's. Parsed on the server before anything is opened.
 */

import { z } from "zod";
import {
    SHARE_ACCESS,
    SHARE_MAX_SECONDS,
    SHARE_PROTOCOLS,
    shareNameSchema,
    sharePortSchema
} from "@polaris/core";

const fields = z.object({
    port: sharePortSchema,
    protocol: z.enum(SHARE_PROTOCOLS),
    name: z.union([z.literal(""), shareNameSchema]).optional(),
    access: z.enum(SHARE_ACCESS),
    password: z.string().max(200).optional(),
    orgId: z.string().uuid().optional(),
    /** Seconds, or absent to keep it until stopped. */
    expiresIn: z.number().int().min(60).max(SHARE_MAX_SECONDS).optional(),
    confirmPublic: z.boolean()
});

type PortShareInput = z.infer<typeof fields>;

function whole(input: PortShareInput, ctx: z.RefinementCtx): void {
    if (input.access === "password" && (input.password ?? "").length < 8)
        ctx.addIssue({ code: "custom", path: ["password"], message: "password" });
    if (input.access === "org" && !input.orgId)
        ctx.addIssue({ code: "custom", path: ["orgId"], message: "org" });
    if (input.access !== "public" && input.protocol !== "http")
        ctx.addIssue({ code: "custom", path: ["access"], message: "access" });
    if (input.protocol === "http" && input.access === "public" && !input.confirmPublic)
        ctx.addIssue({ code: "custom", path: ["confirmPublic"], message: "confirm" });
}

export const machineShareSchema = fields.superRefine(whole);
export const serverShareSchema = fields
    .extend({ originServerId: z.string().uuid() })
    .superRefine(whole);

/** The part of a share that is the reader's choice, as `openShare` takes it. */
export function chosen(data: PortShareInput) {
    return {
        port: data.port,
        protocol: data.protocol,
        name: data.name ? data.name : undefined,
        access: data.access,
        password: data.access === "password" ? data.password : undefined,
        orgId: data.access === "org" ? data.orgId : undefined,
        expiresIn: data.expiresIn
    };
}
