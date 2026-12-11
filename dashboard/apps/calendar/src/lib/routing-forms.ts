/**
 * Routing forms: the owner's list and editor, and what a visitor's answers do -
 * send them to one of the owner's booking pages with what they answered filled
 * in, or show the fallback message. Which page is pure (`routeFor`); this side
 * keeps the forms and checks that every page a form names is the owner's.
 *
 * Server-only.
 */

import { calendarT } from "./i18n";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { CalendarRefusal } from "./errors";
import type { SessionUser } from "./access";
import { prefillQuery } from "./booking-links";
import { readInstanceSettings } from "./instance-settings";
import type { BookingQuestion } from "./scheduling-schemas";
import { callerAddress, newLinkToken, throttle } from "./scheduling-guard";
import type { PublicRoutingForm, RoutingFormView } from "./scheduling-wire";
import { carriedAnswers, routeFor, routeSchema, type RoutingFormInput } from "./routing-model";
import { answersSchemaFor, emailSchema, personNameSchema, questionSchema, slugSchema } from "./scheduling-schemas";

const HOUR = 3_600_000;

/** Forms one person may keep. */
const MAX_FORMS = 50;

type FormRow = Awaited<ReturnType<typeof prisma.calendarRoutingForm.findUniqueOrThrow>>;

function readList<T>(raw: string, parse: (entry: unknown) => T | null): T[] {
    try {
        const list = JSON.parse(raw) as unknown;
        return Array.isArray(list) ? list.flatMap((entry) => parse(entry) ?? []) : [];
    } catch {
        return [];
    }
}

function questionsOf(raw: string): BookingQuestion[] {
    return readList(raw, (entry) => {
        const parsed = questionSchema.safeParse(entry);
        return parsed.success ? parsed.data : null;
    });
}

function routesOf(raw: string) {
    return readList(raw, (entry) => {
        const parsed = routeSchema.safeParse(entry);
        return parsed.success ? parsed.data : null;
    });
}

function viewOf(row: FormRow): RoutingFormView {
    return {
        id: row.id,
        slug: row.slug,
        title: row.title,
        description: row.description,
        questions: questionsOf(row.questions),
        routes: routesOf(row.routes),
        fallbackPageId: row.fallbackPageId,
        fallbackMessage: row.fallbackMessage,
        askContact: row.askContact,
        enabled: row.enabled,
        updatedAt: row.updatedAt.toISOString()
    };
}

async function refuse(key: "routing.notFound" | "routing.tooMany" | "routing.pageNotYours" | "bookingPage.slugTaken"): Promise<never> {
    throw new CalendarRefusal((await calendarT())(key));
}

/** Every page a form sends to must be one of the owner's own. */
async function checkPages(user: SessionUser, input: RoutingFormInput): Promise<void> {
    const ids = [
        ...new Set([
            ...input.routes.map((route) => route.pageId),
            ...(input.fallbackPageId ? [input.fallbackPageId] : [])
        ])
    ];
    if (ids.length === 0) return;
    const own = await prisma.calendarBookingPage.count({ where: { id: { in: ids }, ownerId: user.id } });
    if (own !== ids.length) await refuse("routing.pageNotYours");
}

function newSlug(): string {
    const tail = newLinkToken()
        .replace(/[^a-z0-9]/gi, "")
        .toLowerCase()
        .slice(0, 8)
        .padEnd(8, "0");
    return `route-${tail}`;
}

async function slugFree(slug: string, exceptId: string | null): Promise<void> {
    const taken = await prisma.calendarRoutingForm.findUnique({ where: { slug }, select: { id: true } });
    if (taken && taken.id !== exceptId) await refuse("bookingPage.slugTaken");
}

function columns(input: RoutingFormInput) {
    return {
        title: input.title,
        description: input.description,
        questions: JSON.stringify(input.questions),
        routes: JSON.stringify(input.routes),
        fallbackPageId: input.fallbackPageId,
        fallbackMessage: input.fallbackMessage,
        askContact: input.askContact,
        enabled: input.enabled
    };
}

export async function listRoutingForms(user: SessionUser): Promise<RoutingFormView[]> {
    const rows = await prisma.calendarRoutingForm.findMany({
        where: { ownerId: user.id },
        orderBy: { createdAt: "asc" },
        take: MAX_FORMS
    });
    return rows.map(viewOf);
}

async function ownForm(user: SessionUser, id: string): Promise<FormRow> {
    const row = await prisma.calendarRoutingForm.findFirst({ where: { id, ownerId: user.id } });
    return row ?? refuse("routing.notFound");
}

export async function routingForm(user: SessionUser, id: string): Promise<RoutingFormView> {
    return viewOf(await ownForm(user, id));
}

export async function createRoutingForm(user: SessionUser, input: RoutingFormInput): Promise<RoutingFormView> {
    const count = await prisma.calendarRoutingForm.count({ where: { ownerId: user.id } });
    if (count >= MAX_FORMS) await refuse("routing.tooMany");
    await checkPages(user, input);
    const slug = input.slug ?? newSlug();
    await slugFree(slug, null);
    const row = await prisma.calendarRoutingForm.create({
        data: { ownerId: user.id, slug, ...columns(input) }
    });
    return viewOf(row);
}

export async function updateRoutingForm(
    user: SessionUser,
    id: string,
    input: RoutingFormInput
): Promise<RoutingFormView> {
    const row = await ownForm(user, id);
    await checkPages(user, input);
    const slug = input.slug ?? row.slug;
    if (slug !== row.slug) await slugFree(slug, row.id);
    const updated = await prisma.calendarRoutingForm.update({
        where: { id: row.id },
        data: { slug, ...columns(input) }
    });
    return viewOf(updated);
}

export async function deleteRoutingForm(user: SessionUser, id: string): Promise<void> {
    const row = await ownForm(user, id);
    await prisma.calendarRoutingForm.delete({ where: { id: row.id } });
}

/** A form a visitor may answer: switched on, with booking pages on for the
 *  instance. */
async function openForm(slug: string): Promise<FormRow | null> {
    const parsed = slugSchema.safeParse(slug);
    if (!parsed.success) return null;
    if (!(await readInstanceSettings()).allowBooking) return null;
    const row = await prisma.calendarRoutingForm.findUnique({ where: { slug: parsed.data } });
    return row && row.enabled ? row : null;
}

export async function publicRoutingForm(slug: string): Promise<PublicRoutingForm | null> {
    const row = await openForm(slug);
    if (!row) return null;
    const [[owner], avatar] = await Promise.all([
        host.calendarHost.peopleByIds([row.ownerId]),
        host.calendarHost.publicAvatar(row.ownerId).catch(() => null)
    ]);
    return {
        slug: row.slug,
        title: row.title,
        description: row.description,
        questions: questionsOf(row.questions),
        askContact: row.askContact,
        ownerName: owner?.name ?? "",
        ownerAvatar: avatar
    };
}

/**
 * Where a visitor's answers send them: the matching page's address with their
 * name, email and the answers its own questions share filled in, or the
 * fallback message. A page that no longer takes bookings is passed over for
 * the fallback.
 */
export async function routeVisitor(input: {
    slug: string;
    answers: Record<string, string>;
    name: string;
    email: string;
}): Promise<{ kind: "page"; href: string } | { kind: "message"; text: string }> {
    const t = await calendarT();
    await throttle(`calendar.route:${await callerAddress()}`, 60, HOUR);
    const row = await openForm(input.slug);
    if (!row) throw new CalendarRefusal(t("routing.formGone"));
    const questions = questionsOf(row.questions);
    const answers = answersSchemaFor(questions).safeParse(input.answers);
    if (!answers.success) throw new CalendarRefusal(t("booking.validation.answerNeeded"));
    const contact = {
        name: row.askContact ? personNameSchema.safeParse(input.name) : null,
        email: row.askContact ? emailSchema.safeParse(input.email) : null
    };
    if (row.askContact && (!contact.name?.success || !contact.email?.success))
        throw new CalendarRefusal(t("routing.contactNeeded"));
    const target = routeFor({ questions, routes: routesOf(row.routes), fallbackPageId: row.fallbackPageId }, answers.data);
    const page = target.pageId
        ? await prisma.calendarBookingPage.findFirst({
              where: { id: target.pageId, ownerId: row.ownerId, enabled: true },
              select: { slug: true, questions: true }
          })
        : null;
    if (!page) return { kind: "message", text: row.fallbackMessage || t("routing.noMatch") };
    const pageQuestions = questionsOf(page.questions);
    const query = prefillQuery(
        {
            name: contact.name?.success ? contact.name.data : "",
            email: contact.email?.success ? contact.email.data : ""
        },
        pageQuestions,
        carriedAnswers(questions, pageQuestions, answers.data)
    );
    return { kind: "page", href: `/cal/book/${page.slug}${query}` };
}
