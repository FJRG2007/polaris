/** The read behind `code-activity-shape`: two queries however many sessions. */

import * as shape from "./code-activity-shape";
import { prisma, Prisma } from "@polaris/db";
import { userHasManage, type SessionUser } from "@/lib/session";
import { storedTodos } from "@/lib/agents/session-asks";
import * as subagents from "@/lib/agents/session-subagents";

/** Per session: launches, starts and ends; and the latest steps inside them. */
const MARKERS_MOST = 200;
const STEPS_MOST = 40;

interface EventRow {
    sessionId: string;
    /** "step" is the main agent's last tool, "turn" when the last turn ended. */
    part: "step" | "turn" | "tree";
    kind: string;
    detail: string;
    subject: string;
    agentId: string | null;
    agentType: string | null;
    ref: string | null;
    createdAt: Date;
}

/** Only sessions this person started and that are still running are answered. */
export async function polarCodeActivity(
    user: SessionUser,
    ids: readonly string[]
): Promise<shape.SessionActivity[]> {
    if (ids.length === 0 || !(await userHasManage(user, "agents.read"))) return [];
    const sessions = await prisma.agentSession.findMany({
        where: {
            id: { in: [...new Set(ids)].slice(0, shape.ACTIVITY_MOST) },
            startedById: user.id,
            state: { in: ["starting", "working", "waiting"] }
        },
        select: { id: true, todos: true }
    });
    if (sessions.length === 0) return [];
    const rows = await prisma.$queryRaw<EventRow[]>(activitySql(sessions.map(({ id }) => id)));
    return activityFrom(rows, sessions);
}

/** What sessions the caller already reached are doing: one query for them all. */
export async function sessionActivity(
    sessions: readonly { id: string; todos: Prisma.JsonValue }[]
): Promise<shape.SessionActivity[]> {
    if (sessions.length === 0) return [];
    const rows = await prisma.$queryRaw<EventRow[]>(activitySql(sessions.map(({ id }) => id)));
    return activityFrom(rows, sessions);
}

function activityFrom(
    rows: readonly EventRow[],
    sessions: readonly { id: string; todos: Prisma.JsonValue }[]
): shape.SessionActivity[] {
    return sessions.map(({ id, todos }) => {
        const own = rows.filter((row) => row.sessionId === id);
        const turn = own.find((row) => row.part === "turn");
        const last = own.find((row) => row.part === "step");
        const events = own
            .filter((row) => row.part === "tree")
            .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
            .map(({ kind, detail, subject, agentId, agentType, ref, createdAt }) => ({
                kind,
                detail,
                subject,
                agentId,
                agentType,
                ref,
                at: createdAt.getTime()
            }));
        return {
            id,
            // A step from before the last turn ended says nothing about this one.
            step: turn && last && last.createdAt < turn.createdAt ? null : shape.stepOf(last),
            plan: shape.planOf(storedTodos(todos)),
            ...shape.subagentsNow(events, turn?.createdAt.getTime() ?? 0)
        };
    });
}

function activitySql(ids: readonly string[]): Prisma.Sql {
    const tools = Prisma.join([...subagents.SUBAGENT_TOOL_KINDS]);
    const launchers = Prisma.join([...subagents.SUBAGENT_LAUNCHERS]);
    const markers = Prisma.join([...subagents.SUBAGENT_MARKER_KINDS]);
    const wanted = Prisma.join(ids.map((id) => Prisma.sql`(${id}::uuid)`));
    // Each part reads a session's newest rows down the (sessionId, createdAt) index.
    const newest = (part: EventRow["part"], where: Prisma.Sql, most: number) => Prisma.sql`
        (SELECT ${part}::text AS "part", "kind", "detail", "subject", "agentId", "agentType", "ref", "createdAt"
         FROM "AgentSessionEvent"
         WHERE "sessionId" = wanted."id" AND ${where}
         ORDER BY "createdAt" DESC
         LIMIT ${most})`;
    const step = Prisma.sql`"agentId" IS NULL AND "kind" IN (${tools}) AND "subject" NOT IN (${launchers})`;
    const turn = Prisma.sql`"kind" IN ('turn.end', 'turn.failed')`;
    const launch = Prisma.sql`("kind" IN (${markers}) OR ("agentId" IS NULL AND "kind" IN (${tools}) AND "subject" IN (${launchers})))`;
    const inside = Prisma.sql`"agentId" IS NOT NULL AND "kind" IN (${tools})`;
    return Prisma.sql`
        SELECT wanted."id" AS "sessionId", event.*
        FROM (VALUES ${wanted}) AS wanted("id")
        CROSS JOIN LATERAL (
            ${newest("step", step, 1)}
            UNION ALL ${newest("turn", turn, 1)}
            UNION ALL ${newest("tree", launch, MARKERS_MOST)}
            UNION ALL ${newest("tree", inside, STEPS_MOST)}
        ) AS event`;
}
