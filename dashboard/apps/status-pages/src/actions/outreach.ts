"use server";

/**
 * What a page shows and sends to the outside: its password, its subscribers,
 * its webhooks and its export. Held to the same rule as the rest of one page:
 * `status.manage`, or that page shared to edit. Subscribers' addresses stay
 * with `status.manage`.
 */

import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { hookSubject } from "../lib/publish";
import { setPagePassword } from "../lib/gate";
import type { StatusKey } from "../../messages";
import type { AppHostTypes } from "@polaris/app-host";
import { exportPage, type ExportedFile } from "../lib/export";
import { pageOutcome } from "../lib/page-access";
import { StatusRefusal, invalid, outcome, type Outcome } from "../lib/outcome";
import {
    exportInput,
    idInput,
    pageHookInput,
    pageHookTarget,
    pagePasswordInput,
    subscriberTarget,
    subscribersInput
} from "../model/schemas";

/** Subscribers listed at a time. */
const PAGE_SIZE = 25;

export type PageHook = Awaited<ReturnType<AppHostTypes["AppPageHooks"]["list"]>>[number];
export type HookDelivery = Awaited<
    ReturnType<AppHostTypes["AppPageHooks"]["deliveries"]>
>["items"][number];

export interface Outreach {
    readonly hasPassword: boolean;
    readonly canEmail: boolean;
    readonly subscribers: number;
    readonly hooks: readonly PageHook[];
}

const HOOK_REFUSALS: Readonly<Record<string, StatusKey>> = {
    limit: "errors.hookLimit",
    rateLimited: "errors.tooMany",
    unreachable: "errors.hookUnreachable",
    notFound: "errors.hookGone"
};

const refuse = (reason: string) => new StatusRefusal(HOOK_REFUSALS[reason] ?? "errors.generic");

export async function outreachAction(input: unknown): Promise<Outcome<{ outreach: Outreach }>> {
    const parsed = idInput.safeParse(input);
    if (!parsed.success) return invalid();
    const pageId = parsed.data.id;
    return pageOutcome([{ page: pageId }], async () => {
        const [page, canEmail, subscribers, hooks] = await Promise.all([
            prisma.statusPage.findUnique({
                where: { id: pageId },
                select: { passwordHash: true }
            }),
            host.publicMail.available(),
            prisma.statusSubscriber.count({ where: { pageId, confirmedAt: { not: null } } }),
            host.pageHooks.list(hookSubject(pageId))
        ]);
        if (!page) throw new StatusRefusal("errors.pageGone");
        return {
            outreach: { hasPassword: Boolean(page.passwordHash), canEmail, subscribers, hooks }
        };
    });
}

export async function setPasswordAction(input: unknown): Promise<Outcome<object>> {
    const parsed = pagePasswordInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ page: parsed.data.id }], async () => {
        await setPagePassword(parsed.data.id, parsed.data.password);
        return {};
    });
}

export async function subscribersAction(
    input: unknown
): Promise<Outcome<{ items: { id: string; email: string }[]; next: string | null }>> {
    const parsed = subscribersInput.safeParse(input);
    if (!parsed.success) return invalid();
    const { pageId, query, cursor } = parsed.data;
    return outcome(async () => {
        const rows = await prisma.statusSubscriber.findMany({
            where: {
                pageId,
                confirmedAt: { not: null },
                ...(query ? { email: { contains: query } } : {})
            },
            orderBy: { id: "desc" },
            take: PAGE_SIZE + 1,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
            select: { id: true, email: true }
        });
        const items = rows.slice(0, PAGE_SIZE);
        return { items, next: rows.length > PAGE_SIZE ? items[items.length - 1]!.id : null };
    });
}

export async function removeSubscriberAction(input: unknown): Promise<Outcome<object>> {
    const parsed = subscriberTarget.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await prisma.statusSubscriber.deleteMany({
            where: { id: parsed.data.subscriberId, pageId: parsed.data.pageId }
        });
        return {};
    });
}

/** The secret comes back once, here, and is never readable again. */
export async function addHookAction(input: unknown): Promise<Outcome<{ secret: string }>> {
    const parsed = pageHookInput.safeParse(input);
    if (!parsed.success) return invalid();
    const { pageId, name, url } = parsed.data;
    return pageOutcome([{ page: pageId }], async (userId) => {
        const made = await host.pageHooks.create(hookSubject(pageId), userId, { name, url });
        if ("error" in made) throw refuse(made.error);
        return { secret: made.secret };
    });
}

export async function removeHookAction(input: unknown): Promise<Outcome<object>> {
    const parsed = pageHookTarget.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ page: parsed.data.pageId }], async () => {
        await host.pageHooks.remove(hookSubject(parsed.data.pageId), parsed.data.hookId);
        return {};
    });
}

export async function enableHookAction(input: unknown): Promise<Outcome<object>> {
    const parsed = pageHookTarget.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ page: parsed.data.pageId }], async () => {
        await host.pageHooks.setEnabled(
            hookSubject(parsed.data.pageId),
            parsed.data.hookId,
            true
        );
        return {};
    });
}

export async function testHookAction(
    input: unknown
): Promise<Outcome<{ delivered: boolean }>> {
    const parsed = pageHookTarget.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ page: parsed.data.pageId }], async (userId) => {
        const sent = await host.pageHooks.test(
            hookSubject(parsed.data.pageId),
            userId,
            parsed.data.hookId
        );
        if ("error" in sent) throw refuse(sent.error);
        return { delivered: sent.status === "sent" };
    });
}

export async function hookDeliveriesAction(
    input: unknown
): Promise<Outcome<{ deliveries: HookDelivery[] }>> {
    const parsed = pageHookTarget.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ page: parsed.data.pageId }], async () => {
        const page = await host.pageHooks.deliveries(
            hookSubject(parsed.data.pageId),
            parsed.data.hookId,
            null
        );
        return { deliveries: page.items };
    });
}

export async function exportAction(input: unknown): Promise<Outcome<{ file: ExportedFile }>> {
    const parsed = exportInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ page: parsed.data.id }], async () => {
        return { file: await exportPage(parsed.data.id, parsed.data.format) };
    });
}
