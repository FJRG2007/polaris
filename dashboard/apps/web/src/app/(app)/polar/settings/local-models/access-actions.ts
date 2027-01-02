"use server";

/**
 * Who may use one model of a model server (`server-models/model-access.ts`).
 * Administrators only, and never while viewing as somebody else.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import * as service from "@/lib/polar/server-models/service";
import { groupCandidates } from "@/lib/access/sharing-service";
import * as access from "@/lib/polar/server-models/model-access";

export interface PrincipalChoice {
    readonly type: "user" | "team" | "role";
    readonly id: string;
    readonly name: string;
    readonly detail: string;
}

export interface ModelAccessView {
    readonly audience: access.ModelAudience["audience"];
    readonly chosen: readonly PrincipalChoice[];
    readonly choices: readonly PrincipalChoice[];
}

const PEOPLE_LISTED = 20;
const ORGS_LISTED = 50;

const stepSchema = z.object({
    serverId: core.serverIdSchema,
    tag: z.string().min(1).max(240)
});

async function engineFor(input: unknown) {
    const user = await requirePermission("system.manage");
    const parsed = stepSchema.safeParse(input);
    if (!parsed.success || user.viewingAs) return null;
    const engine = await service.engineOn(parsed.data.serverId);
    return engine ? { engineId: engine.id, tag: parsed.data.tag } : null;
}

async function people(where: object): Promise<PrincipalChoice[]> {
    const rows = await prisma.user.findMany({
        where,
        orderBy: { name: "asc" },
        take: access.PRINCIPALS_MAX,
        select: { id: true, name: true, email: true }
    });
    return rows.map((row) => ({
        type: "user",
        id: row.id,
        name: row.name || row.email,
        detail: row.email
    }));
}

async function groups(): Promise<PrincipalChoice[]> {
    const orgs = await prisma.organization.findMany({
        select: { id: true },
        orderBy: { name: "asc" },
        take: ORGS_LISTED
    });
    if (orgs.length === 0) return [];
    const found = await groupCandidates(orgs.map((org) => org.id));
    return found.flatMap((entry) =>
        entry.type === "team" || entry.type === "role"
            ? [{ type: entry.type, id: entry.id, name: entry.name, detail: entry.orgName ?? "" }]
            : []
    );
}

/** The model's audience, and the people and groups matching `query`. Null when not theirs to manage. */
export async function modelAccessAction(
    input: unknown,
    query: unknown
): Promise<ModelAccessView | null> {
    const found = await engineFor(input);
    if (!found) return null;
    const typed = z.string().max(120).safeParse(query);
    const search = typed.success ? typed.data.trim() : "";
    const [current, teamsAndRoles, matching] = await Promise.all([
        access.audienceOf(found.engineId, found.tag),
        groups(),
        people(
            search
                ? {
                      OR: [
                          { name: { contains: search, mode: "insensitive" } },
                          { email: { contains: search, mode: "insensitive" } }
                      ]
                  }
                : {}
        )
    ]);
    const principals = current.audience === "chosen" ? current.principals : [];
    const chosenPeople = principals.some((entry) => entry.type === "user")
        ? await people({
              id: { in: principals.filter((entry) => entry.type === "user").map((e) => e.id) }
          })
        : [];
    const chosen = [
        ...chosenPeople,
        ...teamsAndRoles.filter((group) =>
            principals.some((entry) => entry.type === group.type && entry.id === group.id)
        )
    ];
    const lower = search.toLowerCase();
    return {
        audience: current.audience,
        chosen,
        choices: [
            ...teamsAndRoles.filter((group) => group.name.toLowerCase().includes(lower)),
            ...matching.slice(0, PEOPLE_LISTED)
        ]
    };
}

export async function setModelAccessAction(
    input: unknown,
    audience: unknown
): Promise<{ error?: string }> {
    const t = await getTranslations("polar");
    const found = await engineFor(input);
    const parsed = access.modelAudienceSchema.safeParse(audience);
    if (!found || !parsed.success) return { error: t("localEngine.access.failed") };
    await access.setAudience(found.engineId, found.tag, parsed.data);
    return {};
}
