/**
 * A site's surveys: what is asked, what the page is told to ask, the answers
 * that come back and what they add up to.
 */

import { isUuid } from "@/lib/uuid";
import * as core from "@polaris/core";
import { Prisma, prisma } from "@polaris/db";
import { dailySalt } from "@/lib/analytics-service";

export interface SurveyRow {
    readonly id: string;
    readonly name: string;
    readonly state: core.SurveyState;
    readonly definition: core.SurveyDefinition;
    readonly shown: number;
    readonly dismissed: number;
    readonly answers: number;
    readonly createdAt: string;
}

const MAX_PER_SITE = 100;
/** The most one page is ever told to ask at once. */
const MAX_LIVE = 10;

function readDefinition(raw: string): core.SurveyDefinition | null {
    try {
        const parsed = core.surveyDefinitionSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export async function listSurveys(siteId: string): Promise<SurveyRow[]> {
    return readSurveys({ siteId });
}

export async function readSurvey(siteId: string, id: string): Promise<SurveyRow | null> {
    return (await readSurveys({ siteId, id }))[0] ?? null;
}

async function readSurveys(where: { siteId: string; id?: string }): Promise<SurveyRow[]> {
    const rows = await prisma.analyticsSurvey.findMany({
        where,
        orderBy: { id: "desc" },
        take: MAX_PER_SITE,
        include: { _count: { select: { answers: true } } }
    });
    return rows.flatMap((row) => {
        const definition = readDefinition(row.definition);
        const state = core.SURVEY_STATES.find((known) => known === row.state);
        if (!definition || !state) return [];
        return {
            id: row.id,
            name: row.name,
            state,
            definition,
            shown: row.shown,
            dismissed: row.dismissed,
            answers: row._count.answers,
            createdAt: row.createdAt.toISOString()
        };
    });
}

/** Null when the site already has as many as it can hold, or it is gone. */
export async function saveSurvey(
    siteId: string,
    userId: string,
    input: core.SurveyInput,
    id?: string
): Promise<string | null> {
    const data = {
        name: input.name,
        state: input.state,
        definition: JSON.stringify(input.definition)
    };
    live.delete(siteId);
    if (id) {
        const updated = await prisma.analyticsSurvey.updateMany({ where: { id, siteId }, data });
        return updated.count ? id : null;
    }
    if ((await prisma.analyticsSurvey.count({ where: { siteId } })) >= MAX_PER_SITE) return null;
    const row = await prisma.analyticsSurvey.create({
        data: { ...data, siteId, createdById: userId },
        select: { id: true }
    });
    return row.id;
}

export async function deleteSurvey(siteId: string, id: string): Promise<void> {
    await prisma.analyticsSurvey.deleteMany({ where: { id, siteId } });
    live.delete(siteId);
}

// --- the page --------------------------------------------------------------------

export interface LiveSurvey {
    readonly id: string;
    readonly name: string;
    readonly definition: core.SurveyDefinition;
}

/** Asked by every page of every site, so held briefly per site. */
const live = new Map<string, { at: number; surveys: LiveSurvey[] }>();
const LIVE_TTL_MS = 30_000;

export async function liveSurveys(siteId: string): Promise<LiveSurvey[]> {
    const held = live.get(siteId);
    if (held && Date.now() - held.at < LIVE_TTL_MS) return held.surveys;
    const rows = await prisma.analyticsSurvey.findMany({
        where: { siteId, state: "live" },
        orderBy: { id: "asc" },
        take: MAX_LIVE,
        select: { id: true, name: true, definition: true }
    });
    const surveys = rows.flatMap(({ id, name, definition: raw }) => {
        const definition = readDefinition(raw);
        return definition ? [{ id, name, definition }] : [];
    });
    if (live.size > 5000) live.clear();
    live.set(siteId, { at: Date.now(), surveys });
    return surveys;
}

/** How long a page may go on adding to the answers it started. */
const OPEN_MS = 24 * 3_600_000;

export async function recordSurveyBeat(
    siteId: string,
    beat: core.SurveyBeat,
    from: { ip: string; userAgent: string; path: string },
    now = Date.now()
): Promise<void> {
    const survey = (await liveSurveys(siteId)).find((entry) => entry.id === beat.survey);
    if (!survey) return;
    if (beat.type !== "answer") {
        await prisma.analyticsSurvey.updateMany({
            where: { id: survey.id },
            data: beat.type === "shown" ? { shown: { increment: 1 } } : { dismissed: { increment: 1 } }
        });
        return;
    }
    const answers = core.surveyAnswers(survey.definition.questions, beat.answers);
    if (Object.keys(answers).length === 0) return;
    const said = { answers: JSON.stringify(answers), done: beat.done };
    const updated = await prisma.analyticsSurveyAnswer.updateMany({
        where: { id: beat.id, surveyId: survey.id, done: false, at: { gte: new Date(now - OPEN_MS) } },
        data: said
    });
    if (updated.count) return;
    const sessionId = await core.visitSessionId({ ...from, salt: await dailySalt(now), siteId });
    const visit = await prisma.analyticsSession.findFirst({
        where: { id: sessionId, siteId },
        select: { id: true }
    });
    // An id already taken by a finished answer changes nothing.
    await prisma.analyticsSurveyAnswer.createMany({
        data: [
            {
                ...said,
                id: beat.id,
                surveyId: survey.id,
                sessionId: visit?.id ?? null,
                at: new Date(now),
                path: from.path
            }
        ],
        skipDuplicates: true
    });
}

// --- the answers -----------------------------------------------------------------

export interface SurveyCount {
    readonly question: string;
    readonly value: string;
    readonly count: number;
}

/** How many people gave each answer, for the questions that have a set of them. */
export async function surveyCounts(survey: SurveyRow): Promise<SurveyCount[]> {
    const counted = survey.definition.questions
        .filter((question) => question.kind !== "text")
        .map((question) => question.id);
    if (counted.length === 0) return [];
    return prisma.$queryRaw<SurveyCount[]>(Prisma.sql`
        SELECT kv.key AS question, said.value AS value, count(*)::int AS count
        FROM "AnalyticsSurveyAnswer" a
        CROSS JOIN LATERAL jsonb_each(a.answers::jsonb) AS kv
        CROSS JOIN LATERAL jsonb_array_elements_text(
            CASE WHEN jsonb_typeof(kv.value) = 'array' THEN kv.value ELSE jsonb_build_array(kv.value) END
        ) AS said(value)
        WHERE a."surveyId" = ${survey.id}::uuid AND kv.key IN (${Prisma.join(counted)})
        GROUP BY 1, 2 ORDER BY 3 DESC, 2 LIMIT 500
    `);
}

export interface SurveyAnswerRow {
    readonly id: string;
    readonly at: string;
    readonly path: string;
    readonly done: boolean;
    readonly sessionId: string | null;
    readonly answers: Record<string, core.SurveyAnswer>;
}

const PAGE = 25;

/** One page of what each person answered, newest first. */
export async function surveyAnswerPage(
    survey: SurveyRow,
    cursor?: string | null,
    take = PAGE
): Promise<{ rows: SurveyAnswerRow[]; next: string | null }> {
    const [at, id] = (cursor ?? "").split("|");
    const before = at && id ? { at: new Date(at), id } : null;
    const valid = before && !Number.isNaN(before.at.getTime()) && isUuid(before.id);
    const rows = await prisma.analyticsSurveyAnswer.findMany({
        where: {
            surveyId: survey.id,
            ...(valid
                ? { OR: [{ at: { lt: before.at } }, { at: before.at, id: { lt: before.id } }] }
                : {})
        },
        orderBy: [{ at: "desc" }, { id: "desc" }],
        take: take + 1
    });
    const shown = rows.slice(0, take).map((row) => ({
        id: row.id,
        at: row.at.toISOString(),
        path: row.path,
        done: row.done,
        sessionId: row.sessionId,
        answers: core.surveyAnswers(survey.definition.questions, parsed(row.answers))
    }));
    const last = shown.at(-1);
    return { rows: shown, next: rows.length > take && last ? `${last.at}|${last.id}` : null };
}

function parsed(raw: string): Record<string, unknown> {
    try {
        const value: unknown = JSON.parse(raw);
        return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}
