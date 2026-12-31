/**
 * Who may use each model of a model server.
 *
 * A model with no row is as it always was: whoever `polar.servers` lets in. An
 * administrator may instead open it to everyone who uses Polar, or to chosen
 * people, teams and roles (the principals every other grant resolves to,
 * matched by `principalsOf`). An administrator may always use it.
 *
 * Checked where models are listed and again where one is called, so a name
 * typed into an API reaches nothing the picker would not offer. Server-only,
 * apart from `mayUseModel`.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { principalsOf, type GrantPrincipals } from "@/lib/access/grants";

/** The `principalId` of the "everyone" row. */
export const EVERYONE_ID = "00000000-0000-0000-0000-000000000000";
export const PRINCIPALS_MAX = 100;

export const principalSchema = z.object({
    type: z.enum(["user", "team", "role"]),
    id: z.string().uuid()
});
export type ModelPrincipal = z.infer<typeof principalSchema>;

export const modelAudienceSchema = z.discriminatedUnion("audience", [
    z.object({ audience: z.literal("default") }).strict(),
    z.object({ audience: z.literal("everyone") }).strict(),
    z
        .object({
            audience: z.literal("chosen"),
            principals: z.array(principalSchema).min(1).max(PRINCIPALS_MAX)
        })
        .strict()
]);
export type ModelAudience = z.infer<typeof modelAudienceSchema>;

export interface AccessRow {
    readonly engineId: string;
    readonly tag: string;
    readonly principalType: string;
    readonly principalId: string;
}

export interface ModelReader {
    readonly isAdmin: boolean;
    /** Whether they use Polar at all. */
    readonly use: boolean;
    /** `polar.servers`. */
    readonly servers: boolean;
    readonly principals: GrantPrincipals;
}

/** Whether `reader` may use one model, from that model's rows. Pure. */
export function mayUseModel(rows: readonly AccessRow[], reader: ModelReader): boolean {
    if (reader.isAdmin) return true;
    if (!reader.use) return false;
    if (rows.length === 0) return reader.servers;
    const { userId, teamIds, roleIds } = reader.principals;
    return rows.some(
        (row) =>
            row.principalType === "everyone" ||
            (row.principalType === "user" && row.principalId === userId) ||
            (row.principalType === "team" && teamIds.includes(row.principalId)) ||
            (row.principalType === "role" && roleIds.includes(row.principalId))
    );
}

/** The table of this migration, typed here until the client is generated. */
interface AccessDb {
    polarModelAccess: {
        findMany(args: object): Promise<AccessRow[]>;
        deleteMany(args: object): Promise<unknown>;
        createMany(args: object): Promise<unknown>;
    };
    $transaction(steps: Promise<unknown>[]): Promise<unknown>;
}
const db = () => prisma as unknown as AccessDb;

/** Answers, for one person, whether they may use a model of a server. */
export async function modelGate(
    userId: string,
    access: { use: boolean; servers: boolean }
): Promise<(engineId: string, tag: string) => boolean> {
    const [restricted, user, principals] = await Promise.all([
        // One row per model that has any, so a model is never read as open
        // because the rows that restrict it were left out.
        db().polarModelAccess.findMany({ distinct: ["engineId", "tag"] }),
        prisma.user.findUnique({ where: { id: userId }, select: { isAdmin: true } }),
        principalsOf(userId)
    ]);
    const mine =
        restricted.length === 0
            ? []
            : await db().polarModelAccess.findMany({
                  where: {
                      OR: [
                          { principalType: "everyone" },
                          { principalType: "user", principalId: principals.userId },
                          { principalType: "team", principalId: { in: [...principals.teamIds] } },
                          { principalType: "role", principalId: { in: [...principals.roleIds] } }
                      ]
                  }
              });
    const byModel = new Map<string, AccessRow[]>();
    for (const row of [...restricted, ...mine]) {
        const key = `${row.engineId}/${row.tag}`;
        byModel.set(key, [...(byModel.get(key) ?? []), row]);
    }
    const reader = { isAdmin: user?.isAdmin === true, ...access, principals };
    return (engineId, tag) => mayUseModel(byModel.get(`${engineId}/${tag}`) ?? [], reader);
}

/** The picker's server models, those this person may use. */
export async function serverEntriesFor(
    userId: string,
    access: { use: boolean; servers: boolean }
) {
    if (!access.use) return [];
    const [{ pickerEntries }, allowed] = await Promise.all([
        import("@/lib/polar/local-models/runtime"),
        modelGate(userId, access)
    ]);
    const entries = await pickerEntries();
    return entries.map((entry) => ({
        ...entry,
        tags: entry.tags.filter((tag) => allowed(entry.engine.id, tag))
    }));
}

/** The audience one model is set to. */
export async function audienceOf(engineId: string, tag: string): Promise<ModelAudience> {
    const rows = await db().polarModelAccess.findMany({
        where: { engineId, tag },
        take: PRINCIPALS_MAX
    });
    if (rows.length === 0) return { audience: "default" };
    if (rows.some((row) => row.principalType === "everyone")) return { audience: "everyone" };
    const principals = rows.flatMap((row) => {
        const read = principalSchema.safeParse({ type: row.principalType, id: row.principalId });
        return read.success ? [read.data] : [];
    });
    return principals.length > 0 ? { audience: "chosen", principals } : { audience: "default" };
}

export async function setAudience(
    engineId: string,
    tag: string,
    audience: ModelAudience
): Promise<void> {
    const rows =
        audience.audience === "default"
            ? []
            : audience.audience === "everyone"
              ? [{ engineId, tag, principalType: "everyone", principalId: EVERYONE_ID }]
              : audience.principals.map((principal) => ({
                    engineId,
                    tag,
                    principalType: principal.type,
                    principalId: principal.id
                }));
    await db().$transaction([
        db().polarModelAccess.deleteMany({ where: { engineId, tag } }),
        db().polarModelAccess.createMany({ data: rows, skipDuplicates: true })
    ]);
}
