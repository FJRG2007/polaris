"use server";

/**
 * Server actions for /automations. Every input is parsed with the same schema
 * the forms use, every refusal comes back as words from the catalog, and
 * anything unexpected is logged here and answered with a generic sentence.
 */

import { workingApiUrl } from "@/lib/api-host-status";
import type { AddressView } from "@/lib/alerts/addresses";
import { appAutomationBuilder, appAutomationNodeSlots, appSceneSteps } from "@/lib/app-extensions/registry";
import { z } from "zod";
import * as core from "@polaris/core";
import { prisma } from "@polaris/db";
import { runBulk } from "@/lib/automations/bulk";
import * as list from "@/lib/automations/list";
import { revalidatePath } from "next/cache";
import { requirePermission, requirePermissionAny, sessionCan } from "@/lib/session";
import * as access from "@/lib/automations/access";
import { getTranslations } from "@/lib/i18n/request";
import { translate } from "@/lib/i18n/translate";
import * as service from "@/lib/automations/service";
import * as history from "@/lib/automations/history";
import { runPageQuerySchema } from "@/lib/automations/run-query";
import * as hooks from "@/lib/automations/webhook-service";
import { stepUpGranted } from "@/lib/step-up-grant";
import * as secrets from "@/lib/automations/secrets";
import * as organize from "@/lib/automations/organize";
import * as appEvents from "@/lib/automations/app-events";
import { getLocale } from "@/lib/i18n/request";
import { appWordsFor, type AppWords } from "@/lib/automations/app-words";
import { scopeOrgIdFor } from "@/lib/workspace-scope";
import type { LegacyRunRow } from "@/lib/app-extensions/types";
import type { RunActor } from "@/lib/automations/types";
import { pageFields } from "@/lib/deploy-target-options-schema";
import type { OptionsPage } from "@/lib/deploy-target-options";
import type { ChatWebhookChoice } from "@/lib/chat/webhooks";
import type {
    MessagingChannelChoice,
    ProjectWebhookChoice
} from "@/lib/automations/notice-targets";
import { listAdministeredOrgs } from "@/lib/orgs/org-service";
import { mayEditShelf, type Shelf } from "@/lib/automations/runner";

type Result<T = object> =
    | ({ ok: true } & T)
    | {
          ok: false;
          error: string;
          problems?: readonly (core.GraphProblem | core.AutomationIssue)[];
      };

/**
 * Who is asking. Holding `automations.use` for everything is the usual case;
 * an account an app's automations were lent to holds it for those alone and is
 * `scoped` - every read and write below is then checked against that one grant.
 */
async function actor(): Promise<RunActor> {
    const user = await requirePermissionAny("automations.use");
    const base = { id: user.id, isAdmin: user.isAdmin };
    return (await access.mayUseAll(base)) ? base : { ...base, scoped: true };
}

async function openShelf(who: RunActor): Promise<Shelf> {
    const orgId = await scopeOrgIdFor(who.id);
    return { orgId, userId: orgId ? null : who.id };
}

async function failure(caught: unknown): Promise<{ ok: false; error: string }> {
    const t = await getTranslations("automations");
    if (caught instanceof service.AutomationAccessError)
        return { ok: false, error: t(`errors.${caught.code}`) };
    if (caught instanceof secrets.SecretLimitError) return { ok: false, error: t("errors.limit") };
    console.error("polaris: an automations action failed:", caught);
    return { ok: false, error: t("errors.generic") };
}

async function invalid(): Promise<{ ok: false; error: string }> {
    return { ok: false, error: (await getTranslations("automations"))("errors.invalid") };
}

const id = z.string().uuid();

function refresh(automationId?: string): void {
    revalidatePath("/automations");
    if (automationId) revalidatePath(`/automations/${automationId}`);
}

/** Narrows the list to what one app made, and optionally to one thing of it. */
const originFilter = z
    .object({
        origin: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
        originRef: z.string().min(1).max(120).nullish()
    })
    .strict();

/** The folders and what the table's filters offer, read once per visit. */
export async function automationShelfAction(
    from?: unknown
): Promise<Result<list.AutomationFacets & { folders: organize.FolderRow[] }>> {
    const filter = originFilter.optional().safeParse(from ?? undefined);
    if (!filter.success) return invalid();
    try {
        const who = await actor();
        const shelf = await openShelf(who);
        const [facets, folders] = await Promise.all([
            list.automationFacets(who, shelf, filter.data),
            organize.listFolders(who, shelf)
        ]);
        return { ok: true, ...facets, folders };
    } catch (caught) {
        return failure(caught);
    }
}

/** One page of the table. */
export async function automationPageAction(
    query: unknown,
    from?: unknown
): Promise<Result<list.AutomationPage>> {
    const asked = core.automationPageQuerySchema.safeParse(query);
    const filter = originFilter.optional().safeParse(from ?? undefined);
    if (!asked.success || !filter.success) return invalid();
    try {
        const who = await actor();
        const shelf = await openShelf(who);
        return { ok: true, ...(await list.automationPage(who, shelf, asked.data, filter.data)) };
    } catch (caught) {
        return failure(caught);
    }
}

/** One action over the chosen rows; says which were refused and why. */
export async function bulkAutomationsAction(
    input: unknown
): Promise<Result<{ done: readonly string[]; failed: number; reason: string | null }>> {
    const parsed = core.automationBulkSchema.safeParse(input);
    if (!parsed.success) return invalid();
    try {
        const who = await actor();
        const t = await getTranslations("automations");
        const outcome = await runBulk(who, parsed.data, (name) => t("list.copyName", { name }));
        const code = outcome.failed[0]?.code;
        refresh();
        return {
            ok: true,
            done: outcome.done,
            failed: outcome.failed.length,
            reason: outcome.failed.length
                ? code
                    ? t(`errors.${code}`)
                    : t("errors.generic")
                : null
        };
    } catch (caught) {
        return failure(caught);
    }
}

export async function getAutomationAction(
    automationId: unknown
): Promise<Result<{ automation: service.AutomationDetail; secrets: secrets.SecretSummary[] }>> {
    const parsed = id.safeParse(automationId);
    if (!parsed.success) return invalid();
    try {
        const who = await actor();
        const [found, appNodes, sceneSteps, builder, eventApps, appSteps, appEventViews] =
            await Promise.all([
            service.getAutomation(who, parsed.data),
            appAutomationNodeSlots().catch(() => ({})),
            appSceneSteps().catch(() => []),
            appAutomationBuilder().catch(() => null),
            requirePermissionAny("automations.use").then((user) => appEvents.eventApps(user)),
            requirePermissionAny("automations.use")
                .then(async (user) => {
                    const [{ appStepViews }, { isAppInstalled }] = await Promise.all([
                        import("@/lib/automations/app-steps"),
                        import("@/lib/apps/install-presence")
                    ]);
                    return appStepViews(user, isAppInstalled);
                })
                .catch(() => []),
            requirePermissionAny("automations.use")
                .then((user) => appEvents.appEventViews(user))
                .catch(() => [])
        ]);
        const unnamed = core.LOCALES.some(
            (locale) => translate(locale, "automations.create.untitled") === found.name
        );
        const automation = {
            ...found,
            appNodes,
            sceneSteps,
            builder,
            eventApps,
            appSteps,
            appEvents: appEventViews,
            unnamed
        };
        const shelf = await service.shelfOf(parsed.data);
        return {
            ok: true,
            automation,
            secrets: automation.canEdit ? await secrets.listSecrets(shelf) : []
        };
    } catch (caught) {
        return failure(caught);
    }
}

/**
 * The ready-made automations that fit here: Polaris's own whose parts this
 * account may use, and each installed app's whose event it may start one on.
 */
async function availableTemplates(): Promise<core.AutomationTemplate[]> {
    const user = await requirePermission("automations.use");
    const [apps, events] = await Promise.all([
        appEvents.eventApps(user).catch(() => []),
        appEvents.appEventViews(user).catch(() => [])
    ]);
    return core.availableTemplates(
        apps,
        events.map((event) => event.name)
    );
}

/** An app template as the gallery shows it, in the reader's language. */
export interface AppTemplateCard {
    readonly key: string;
    readonly app: string;
    readonly name: string;
    readonly description: string;
}

/** A template an installed app builds on its own screens, as the gallery shows it: picking it opens `href`. */
export interface LinkedTemplateCard extends AppTemplateCard {
    readonly href: string;
}

/**
 * The shelves this account may create an automation on (its own, and the
 * organizations it administers), and the templates it may start from.
 */
export async function creatableShelvesAction(): Promise<
    Result<{
        orgs: { id: string; name: string }[];
        openOrgId: string | null;
        templates: core.AutomationTemplate[];
        /** The templates installed apps bring, worded here; their keys are in `templates` too. */
        appTemplates: AppTemplateCard[];
        /** The templates an installed app builds on its own screens, worded here; picking one opens it. */
        linkedTemplates: LinkedTemplateCard[];
    }>
> {
    try {
        const who = await actor();
        const [administered, openOrgId, templates] = await Promise.all([
            listAdministeredOrgs(who),
            scopeOrgIdFor(who.id),
            availableTemplates()
        ]);
        // A role that may edit the open organization's automations starts one there too.
        const orgs = administered.map(({ id, name }) => ({ id, name }));
        if (openOrgId && !orgs.some((org) => org.id === openOrgId)) {
            const open = (await mayEditShelf(who, { orgId: openOrgId, userId: null }))
                ? await prisma.organization.findUnique({
                      where: { id: openOrgId },
                      select: { id: true, name: true }
                  })
                : null;
            if (open) orgs.push(open);
        }
        const locale = await getLocale();
        // The ones an installed app builds itself, only for somebody who may use that app.
        const user = await requirePermission("automations.use");
        const linkedTemplates: LinkedTemplateCard[] = [];
        for (const link of core.appTemplateLinks(locale)) {
            if (!(await sessionCan(user, link.permission as core.Permission).catch(() => false)))
                continue;
            const { permission: _permission, ...card } = link;
            linkedTemplates.push(card);
        }
        const appTemplates = templates.flatMap((key) => {
            const view = core.appTemplateView(key, locale);
            return view
                ? [{ key, app: view.app, name: view.name, description: view.description }]
                : [];
        });
        return { ok: true, orgs, openOrgId, templates, appTemplates, linkedTemplates };
    } catch (caught) {
        return failure(caught);
    }
}

export async function createAutomationAction(
    input: unknown,
    timeZone: unknown
): Promise<Result<{ id: string }>> {
    const parsed = core.automationCreateSchema.safeParse(input);
    const zone = z.string().min(1).max(64).safeParse(timeZone);
    if (!parsed.success) {
        const t = await getTranslations("automations");
        const message = parsed.error.issues[0]?.message;
        return {
            ok: false,
            error: message === "nameRequired" ? t("errors.nameRequired") : t("errors.invalid")
        };
    }
    try {
        const template = parsed.data.template;
        // A template whose app is not here would start an automation nothing ever runs.
        if (template && !(await availableTemplates()).includes(template)) return invalid();
        const newId = await service.createAutomation(
            await actor(),
            parsed.data,
            zone.success ? zone.data : "UTC",
            template ? await templateWords(template) : undefined
        );
        refresh();
        return { ok: true, id: newId };
    } catch (caught) {
        return failure(caught);
    }
}

/**
 * "New alert": an automation made and published in one go from the alert's few
 * answers. Nothing is left behind when it cannot be made live.
 */
export async function createAlertAction(
    input: unknown,
    timeZone: unknown
): Promise<Result<{ id: string }>> {
    const parsed = core.alertRuleSchema.safeParse(input);
    const zone = z.string().min(1).max(64).safeParse(timeZone);
    if (!parsed.success) return invalid();
    const rule = parsed.data;
    const where = zone.success ? zone.data : "UTC";
    try {
        const who = await actor();
        const { thresholdSource } = await import("@/lib/automations/threshold-sources");
        const provided = thresholdSource(rule.source);
        if (!provided || !(await provided.kind.mayRead(who, rule.subjectId))) return invalid();
        const newId = await service.createAutomation(
            who,
            { name: rule.name, description: "", orgId: rule.orgId },
            where
        );
        try {
            let problems: readonly core.AutomationIssue[] = core.blockingIssues(
                await service.saveDraft(who, newId, core.alertRuleGraph(rule, where))
            );
            if (problems.length === 0) problems = await service.publishAutomation(who, newId);
            if (problems.length > 0) {
                await service.deleteAutomation(who, newId);
                return { ok: false, error: await problemError(problems, "notReady") };
            }
        } catch (caught) {
            await service.deleteAutomation(who, newId);
            throw caught;
        }
        refresh();
        return { ok: true, id: newId };
    } catch (caught) {
        return failure(caught);
    }
}

export async function setEnabledAction(automationId: unknown, enabled: unknown): Promise<Result> {
    const parsed = z.tuple([id, z.boolean()]).safeParse([automationId, enabled]);
    if (!parsed.success) return invalid();
    try {
        await service.setEnabled(await actor(), parsed.data[0], parsed.data[1]);
        refresh(parsed.data[0]);
        return { ok: true };
    } catch (caught) {
        return failure(caught);
    }
}

/** The sentence for a draft that cannot be saved or published: the problem's own when it has one. */
async function problemError(
    problems: readonly (core.GraphProblem | core.AutomationIssue)[],
    fallback: "invalid" | "notReady"
): Promise<string> {
    const t = await getTranslations("automations");
    const named = problems.find((problem) =>
        [
            "loopBodyLeaks",
            "tryBodyLeaks",
            "scopeTooDeep",
            "callCycle",
            "selfCall",
            "selfTrigger",
            "missingReference",
            "laterReference"
        ].includes(problem.code)
    );
    if (named?.code === "scopeTooDeep")
        return t("errors.scopeTooDeep", { max: core.AUTOMATION_LIMITS.scopeDepth });
    return t(
        `errors.${(named?.code ?? fallback) as "loopBodyLeaks" | "tryBodyLeaks" | "callCycle" | "selfCall" | "selfTrigger" | "missingReference" | "laterReference" | typeof fallback}`
    );
}

/** What the app behind an automation warns about in its draft, as words. */
export async function appWarningsAction(
    automationId: unknown,
    graph: unknown
): Promise<{ node?: string; text: string }[]> {
    const parsedId = id.safeParse(automationId);
    const parsed = core.automationGraphSchema.safeParse(graph);
    if (!parsedId.success || !parsed.success) return [];
    try {
        return await service.appWarnings(await actor(), parsedId.data, parsed.data);
    } catch (caught) {
        console.error("polaris: an automation could not be checked for warnings:", caught);
        return [];
    }
}

export async function saveDraftAction(automationId: unknown, graph: unknown): Promise<Result> {
    const parsedId = id.safeParse(automationId);
    const parsed = core.automationGraphSchema.safeParse(graph);
    if (!parsedId.success || !parsed.success) return invalid();
    try {
        const problems = await service.saveDraft(await actor(), parsedId.data, parsed.data);
        if (problems.some((problem) => problem.code !== "badConfig"))
            return { ok: false, error: await problemError(problems, "invalid"), problems };
        refresh(parsedId.data);
        return { ok: true };
    } catch (caught) {
        return failure(caught);
    }
}

export async function publishAction(automationId: unknown): Promise<Result> {
    const parsed = id.safeParse(automationId);
    if (!parsed.success) return invalid();
    try {
        const problems = await service.publishAutomation(await actor(), parsed.data);
        if (problems.length > 0)
            return { ok: false, error: await problemError(problems, "notReady"), problems };
        refresh(parsed.data);
        return { ok: true };
    } catch (caught) {
        return failure(caught);
    }
}

const settingsInput = core.automationSettingsSchema;

export async function updateSettingsAction(automationId: unknown, input: unknown): Promise<Result> {
    const parsedId = id.safeParse(automationId);
    const parsed = settingsInput.safeParse(input);
    if (!parsedId.success || !parsed.success) return invalid();
    try {
        await service.updateSettings(await actor(), parsedId.data, parsed.data);
        refresh(parsedId.data);
        return { ok: true };
    } catch (caught) {
        return failure(caught);
    }
}

export async function setSceneAction(automationId: unknown, scene: unknown): Promise<Result> {
    const parsed = z.tuple([id, core.sceneSchema.nullable()]).safeParse([automationId, scene]);
    if (!parsed.success) return invalid();
    try {
        await service.setScene(await actor(), parsed.data[0], parsed.data[1]);
        refresh(parsed.data[0]);
        return { ok: true };
    } catch (caught) {
        return failure(caught);
    }
}

export async function setLocalNetworkAction(
    automationId: unknown,
    allow: unknown
): Promise<Result> {
    const parsed = z.tuple([id, z.boolean()]).safeParse([automationId, allow]);
    if (!parsed.success) return invalid();
    try {
        await service.setLocalNetwork(await actor(), parsed.data[0], parsed.data[1]);
        refresh(parsed.data[0]);
        return { ok: true };
    } catch (caught) {
        return failure(caught);
    }
}

export async function hookAddressAction(
    automationId: unknown,
    nodeId: unknown,
    rotation: unknown
): Promise<Result<{ path: string }>> {
    const parsed = z
        .tuple([
            id,
            z.string().min(1).max(64),
            core.CORE_NODE_CONFIGS["core.webhook"].shape.rotation
        ])
        .safeParse([automationId, nodeId, rotation]);
    if (!parsed.success) return invalid();
    try {
        const [automation, node, turn] = parsed.data;
        return { ok: true, path: await service.hookAddress(await actor(), automation, node, turn) };
    } catch (caught) {
        return failure(caught);
    }
}

export async function rotateHookAction(automationId: unknown, nodeId: unknown): Promise<Result> {
    const parsed = z.tuple([id, z.string().min(1).max(64)]).safeParse([automationId, nodeId]);
    if (!parsed.success) return invalid();
    try {
        const who = await actor();
        const detail = await service.getAutomation(who, parsed.data[0]);
        const graph = structuredClone(detail.draft);
        const node = graph.nodes.find(
            (entry) => entry.id === parsed.data[1] && entry.type === "core.webhook"
        );
        if (!node) return invalid();
        const config = core.CORE_NODE_CONFIGS["core.webhook"].parse(node.config);
        node.config = { ...config, rotation: config.rotation + 1 };
        await service.saveDraft(who, parsed.data[0], graph);
        refresh(parsed.data[0]);
        return { ok: true };
    } catch (caught) {
        return failure(caught);
    }
}

const hookNode = z.tuple([id, z.string().min(1).max(64)]);

/** "Send test": a signed sample request through the trigger's real checks, then a test run. */
export async function sendHookTestAction(
    automationId: unknown,
    nodeId: unknown
): Promise<Result<{ runId: string }> | { ok: false; error: string; refused: core.WebhookRefusal }> {
    const parsed = hookNode.safeParse([automationId, nodeId]);
    if (!parsed.success) return invalid();
    try {
        const answer = await hooks.sendHookTest(await actor(), ...parsed.data);
        const t = await getTranslations("automations");
        if ("problems" in answer)
            return { ok: false, error: t("errors.notReady"), problems: answer.problems };
        if ("refused" in answer)
            return {
                ok: false,
                error: t(`webhook.refusals.${answer.refused}`),
                refused: answer.refused
            };
        refresh(parsed.data[0]);
        return { ok: true, runId: answer.runId };
    } catch (caught) {
        return failure(caught);
    }
}

/** A trigger's secret, once the session has just proved itself. */
export async function revealHookSecretAction(
    automationId: unknown,
    nodeId: unknown,
    rotation: unknown
): Promise<Result<{ secret: string }> | { ok: false; error: string; stepUp: true }> {
    const parsed = z
        .tuple([id, z.string().min(1).max(64), core.webhookConfigSchema.shape.secretRotation])
        .safeParse([automationId, nodeId, rotation]);
    if (!parsed.success) return invalid();
    try {
        const user = await requirePermission("automations.use");
        if (!(await stepUpGranted(user.id, user.sessionId, "automation-hook-secret")))
            return {
                ok: false,
                error: (await getTranslations("automations"))("webhook.confirmFirst"),
                stepUp: true
            };
        const who = { id: user.id, isAdmin: user.isAdmin };
        return { ok: true, secret: await hooks.revealHookSecret(who, ...parsed.data) };
    } catch (caught) {
        return failure(caught);
    }
}

export async function listHookDeliveriesAction(
    automationId: unknown,
    nodeId: unknown
): Promise<Result<{ deliveries: hooks.HookDeliveryView[] }>> {
    const parsed = hookNode.safeParse([automationId, nodeId]);
    if (!parsed.success) return invalid();
    try {
        return {
            ok: true,
            deliveries: await hooks.listHookDeliveries(await actor(), ...parsed.data)
        };
    } catch (caught) {
        return failure(caught);
    }
}

const formList = z.tuple([id, z.string().min(1).max(64), z.boolean()]);

export async function listFormSubmissionsAction(
    automationId: unknown,
    nodeId: unknown,
    spam: unknown
): Promise<Result<{ submissions: hooks.FormSubmissionView[] }>> {
    const parsed = formList.safeParse([automationId, nodeId, spam]);
    if (!parsed.success) return invalid();
    try {
        return {
            ok: true,
            submissions: await hooks.listFormSubmissions(await actor(), ...parsed.data)
        };
    } catch (caught) {
        return failure(caught);
    }
}

export async function exportFormSubmissionsAction(
    automationId: unknown,
    nodeId: unknown,
    spam: unknown
): Promise<Result<{ csv: string }>> {
    const parsed = formList.safeParse([automationId, nodeId, spam]);
    if (!parsed.success) return invalid();
    try {
        return { ok: true, csv: await hooks.exportFormSubmissions(await actor(), ...parsed.data) };
    } catch (caught) {
        return failure(caught);
    }
}

export async function duplicateAutomationAction(
    automationId: unknown
): Promise<Result<{ id: string }>> {
    const parsed = id.safeParse(automationId);
    if (!parsed.success) return invalid();
    try {
        const t = await getTranslations("automations");
        const newId = await service.duplicateAutomation(await actor(), parsed.data, (name) =>
            t("list.copyName", { name })
        );
        refresh();
        return { ok: true, id: newId };
    } catch (caught) {
        return failure(caught);
    }
}

export async function deleteAutomationAction(automationId: unknown): Promise<Result> {
    const parsed = id.safeParse(automationId);
    if (!parsed.success) return invalid();
    try {
        await service.deleteAutomation(await actor(), parsed.data);
        refresh();
        return { ok: true };
    } catch (caught) {
        return failure(caught);
    }
}

export async function runNowAction(automationId: unknown): Promise<Result> {
    const parsed = id.safeParse(automationId);
    if (!parsed.success) return invalid();
    try {
        await service.runNow(await actor(), parsed.data);
        revalidatePath("/automations/runs");
        return { ok: true };
    } catch (caught) {
        return failure(caught);
    }
}

export async function listRunsAction(input: unknown = {}): Promise<Result<history.RunsPage>> {
    const parsed = runPageQuerySchema.safeParse(input);
    if (!parsed.success) return invalid();
    try {
        const who = await actor();
        return { ok: true, ...(await history.listRuns(who, await openShelf(who), parsed.data)) };
    } catch (caught) {
        return failure(caught);
    }
}

const runAutomationsInput = z
    .object({
        search: z.string().trim().max(120).optional(),
        cursor: id.optional(),
        id: id.optional()
    })
    .strict();

export async function searchRunAutomationsAction(
    input: unknown
): Promise<Result<{ items: history.RunAutomationOption[]; next: string | null }>> {
    const parsed = runAutomationsInput.safeParse(input);
    if (!parsed.success) return invalid();
    try {
        const who = await actor();
        return {
            ok: true,
            ...(await history.runAutomations(who, await openShelf(who), parsed.data))
        };
    } catch (caught) {
        return failure(caught);
    }
}

export async function listLegacyRunsAction(
    automationId: unknown
): Promise<Result<{ rows: LegacyRunRow[] }>> {
    const parsed = id.safeParse(automationId);
    if (!parsed.success) return invalid();
    try {
        const who = await actor();
        return {
            ok: true,
            rows: await history.listLegacyRuns(who, await openShelf(who), parsed.data)
        };
    } catch (caught) {
        return failure(caught);
    }
}

export async function getRunAction(
    runId: unknown
): Promise<Result<{ run: history.RunDetail; appWords: AppWords }>> {
    const parsed = id.safeParse(runId);
    if (!parsed.success) return invalid();
    try {
        const [run, locale] = await Promise.all([
            history.getRun(await actor(), parsed.data),
            getLocale()
        ]);
        // The words of the app steps and events it ran, so the screen names them without the editor.
        return { ok: true, run, appWords: appWordsFor(run.graph, locale) };
    } catch (caught) {
        return failure(caught);
    }
}

const rerunInput = z.object({ runId: id, which: z.enum(["same", "published"]) });

export async function rerunAction(input: unknown): Promise<Result<{ runId: string }>> {
    const parsed = rerunInput.safeParse(input);
    if (!parsed.success) return invalid();
    try {
        const runId = await history.rerun(await actor(), parsed.data.runId, parsed.data.which);
        revalidatePath("/automations/runs");
        return { ok: true, runId };
    } catch (caught) {
        return failure(caught);
    }
}

const testRunInput = z.object({
    automationId: id,
    triggerNodeId: z.string().min(1).max(64).optional(),
    /** The trigger data the editor showed and the person may have changed. */
    data: z
        .record(z.string(), z.unknown())
        .refine(
            (value) => core.byteLength(JSON.stringify(value)) <= core.AUTOMATION_LIMITS.pinBytes
        )
        .optional()
});

const testInputRequest = z.object({
    automationId: id,
    triggerNodeId: z.string().min(1).max(64).optional()
});

/** What "Run test" would start the trigger with and where that came from, for the editor to show first. */
export async function testInputAction(
    input: unknown
): Promise<Result<{ input: history.TestInputView }>> {
    const parsed = testInputRequest.safeParse(input);
    if (!parsed.success) return invalid();
    try {
        return {
            ok: true,
            input: await history.testInputFor(
                await actor(),
                parsed.data.automationId,
                parsed.data.triggerNodeId
            )
        };
    } catch (caught) {
        return failure(caught);
    }
}

export async function startTestRunAction(input: unknown): Promise<Result<{ runId: string }>> {
    const parsed = testRunInput.safeParse(input);
    if (!parsed.success) return invalid();
    try {
        const answer = await history.startTestRun(
            await actor(),
            parsed.data.automationId,
            parsed.data.triggerNodeId,
            parsed.data.data
        );
        if ("problems" in answer)
            return {
                ok: false,
                error: (await getTranslations("automations"))("errors.notReady"),
                problems: answer.problems
            };
        return { ok: true, runId: answer.runId };
    } catch (caught) {
        return failure(caught);
    }
}

const partialRunInput = z.object({ automationId: id, nodeId: z.string().min(1).max(64) });

export async function startPartialRunAction(
    input: unknown
): Promise<Result<{ runId: string }> | { ok: false; error: string; missing: readonly string[] }> {
    const parsed = partialRunInput.safeParse(input);
    if (!parsed.success) return invalid();
    try {
        const answer = await history.startPartialRun(
            await actor(),
            parsed.data.automationId,
            parsed.data.nodeId
        );
        const t = await getTranslations("automations");
        if ("problems" in answer)
            return { ok: false, error: t("errors.notReady"), problems: answer.problems };
        if ("refusal" in answer)
            return {
                ok: false,
                error: t(`errors.partial.${answer.refusal}`),
                missing: answer.nodes
            };
        return { ok: true, runId: answer.runId };
    } catch (caught) {
        return failure(caught);
    }
}

export async function pinRunDataAction(runId: unknown): Promise<Result<{ automationId: string }>> {
    const parsed = id.safeParse(runId);
    if (!parsed.success) return invalid();
    try {
        const pinned = await history.pinRunData(await actor(), parsed.data);
        refresh(pinned.automationId);
        return { ok: true, automationId: pinned.automationId };
    } catch (caught) {
        return failure(caught);
    }
}

export async function listVersionsAction(
    automationId: unknown
): Promise<Result<{ rows: history.VersionRow[] }>> {
    const parsed = id.safeParse(automationId);
    if (!parsed.success) return invalid();
    try {
        return { ok: true, rows: await history.listVersions(await actor(), parsed.data) };
    } catch (caught) {
        return failure(caught);
    }
}

const restoreInput = z.object({ automationId: id, versionId: id });
const renameVersionInput = z.object({
    automationId: id,
    versionId: id,
    name: core.versionNameSchema
});

export async function renameVersionAction(
    input: unknown
): Promise<Result<{ name: string | null }>> {
    const parsed = renameVersionInput.safeParse(input);
    if (!parsed.success) return invalid();
    try {
        await history.renameVersion(
            await actor(),
            parsed.data.automationId,
            parsed.data.versionId,
            parsed.data.name
        );
        return { ok: true, name: parsed.data.name };
    } catch (caught) {
        return failure(caught);
    }
}

const compareInput = z.object({
    automationId: id,
    versionId: id,
    against: z.union([id, z.literal("draft")])
});

export async function compareVersionsAction(
    input: unknown
): Promise<Result<{ comparison: history.VersionComparison }>> {
    const parsed = compareInput.safeParse(input);
    if (!parsed.success) return invalid();
    try {
        return {
            ok: true,
            comparison: await history.compareVersions(
                await actor(),
                parsed.data.automationId,
                parsed.data.versionId,
                parsed.data.against
            )
        };
    } catch (caught) {
        return failure(caught);
    }
}

export async function restoreVersionAction(
    input: unknown
): Promise<Result<{ graph: core.AutomationGraph }>> {
    const parsed = restoreInput.safeParse(input);
    if (!parsed.success) return invalid();
    try {
        const graph = await history.restoreVersion(
            await actor(),
            parsed.data.automationId,
            parsed.data.versionId
        );
        refresh(parsed.data.automationId);
        return { ok: true, graph };
    } catch (caught) {
        return failure(caught);
    }
}

export async function cancelRunAction(runId: unknown): Promise<Result> {
    const parsed = id.safeParse(runId);
    if (!parsed.success) return invalid();
    try {
        await service.cancelRunFor(await actor(), parsed.data);
        revalidatePath("/automations/runs");
        return { ok: true };
    } catch (caught) {
        return failure(caught);
    }
}

export async function listSecretsAction(): Promise<
    Result<{ rows: secrets.SecretSummary[]; canEdit: boolean }>
> {
    try {
        const who = await actor();
        const shelf = await openShelf(who);
        const user = await requirePermission("automations.use");
        const { sessionCan } = await import("@/lib/session");
        const canEdit =
            (await mayEditShelf(who, shelf)) && (await sessionCan(user, "automations.secrets"));
        return { ok: true, rows: await secrets.listSecrets(shelf), canEdit };
    } catch (caught) {
        return failure(caught);
    }
}

export async function createSecretAction(
    input: unknown
): Promise<Result<{ row: secrets.SecretSummary }>> {
    const parsed = core.secretCreateSchema.safeParse(input);
    if (!parsed.success) {
        const t = await getTranslations("automations");
        const code = parsed.error.issues[0]?.message;
        const known = ["nameRequired", "valueRequired", "urlInvalid", "basicInvalid"] as const;
        return {
            ok: false,
            error: known.includes(code as (typeof known)[number])
                ? t(`errors.${code as (typeof known)[number]}`)
                : t("errors.invalid")
        };
    }
    try {
        const user = await requirePermission("automations.secrets");
        const who = { id: user.id, isAdmin: user.isAdmin };
        const shelf = await openShelf(who);
        if (!(await mayEditShelf(who, shelf))) throw new service.AutomationAccessError("forbidden");
        const row = await secrets.createSecret(shelf, who.id, parsed.data);
        revalidatePath("/automations/secrets");
        return { ok: true, row };
    } catch (caught) {
        return failure(caught);
    }
}

export async function deleteSecretAction(secretId: unknown): Promise<Result> {
    const parsed = id.safeParse(secretId);
    if (!parsed.success) return invalid();
    try {
        const user = await requirePermission("automations.secrets");
        const who = { id: user.id, isAdmin: user.isAdmin };
        const shelf = await openShelf(who);
        if (!(await mayEditShelf(who, shelf))) throw new service.AutomationAccessError("forbidden");
        if (!(await secrets.deleteSecret(shelf, parsed.data)))
            throw new service.AutomationAccessError("notFound");
        revalidatePath("/automations/secrets");
        return { ok: true };
    } catch (caught) {
        return failure(caught);
    }
}

const folderInput = z.object({ name: core.automationFolderNameSchema });

export async function createFolderAction(
    input: unknown
): Promise<Result<{ folder: organize.FolderRow }>> {
    const parsed = folderInput.safeParse(input);
    if (!parsed.success) return invalid();
    try {
        const who = await actor();
        const folder = await organize.createFolder(who, await openShelf(who), parsed.data.name);
        refresh();
        return { ok: true, folder };
    } catch (caught) {
        return failure(caught);
    }
}

const renameFolderInput = z.object({ folderId: id, name: core.automationFolderNameSchema });

export async function renameFolderAction(input: unknown): Promise<Result> {
    const parsed = renameFolderInput.safeParse(input);
    if (!parsed.success) return invalid();
    try {
        await organize.renameFolder(await actor(), parsed.data.folderId, parsed.data.name);
        refresh();
        return { ok: true };
    } catch (caught) {
        return failure(caught);
    }
}

export async function deleteFolderAction(folderId: unknown): Promise<Result> {
    const parsed = id.safeParse(folderId);
    if (!parsed.success) return invalid();
    try {
        await organize.deleteFolder(await actor(), parsed.data);
        refresh();
        return { ok: true };
    } catch (caught) {
        return failure(caught);
    }
}

const moveInput = z.object({ automationId: id, folderId: id.nullable() });

export async function moveToFolderAction(input: unknown): Promise<Result> {
    const parsed = moveInput.safeParse(input);
    if (!parsed.success) return invalid();
    try {
        await organize.moveToFolder(await actor(), parsed.data.automationId, parsed.data.folderId);
        refresh(parsed.data.automationId);
        return { ok: true };
    } catch (caught) {
        return failure(caught);
    }
}

const tagsInput = z.object({ automationId: id, tags: core.automationTagsSchema });

export async function setTagsAction(input: unknown): Promise<Result<{ tags: string[] }>> {
    const parsed = tagsInput.safeParse(input);
    if (!parsed.success) return invalid();
    try {
        await organize.setTags(await actor(), parsed.data.automationId, parsed.data.tags);
        refresh(parsed.data.automationId);
        return { ok: true, tags: parsed.data.tags };
    } catch (caught) {
        return failure(caught);
    }
}

/**
 * The chat webhooks the signed-in account may post through from an automation:
 * those on the space channels it runs, as the channel's settings would let it
 * manage them.
 */
export async function chatWebhooksAction(): Promise<
    Result<{ webhooks: readonly ChatWebhookChoice[] }>
> {
    try {
        const who = await actor();
        const { webhooksToPostThrough } = await import("@/lib/chat/webhooks");
        return { ok: true, webhooks: await webhooksToPostThrough(who) };
    } catch (caught) {
        return failure(caught);
    }
}

/** What a threshold trigger can watch, for its picker: each kind and its readings.
 *  The subjects come a page at a time from `thresholdSubjectsAction`. */
export interface ThresholdKindChoice {
    readonly kind: string;
    readonly sources: readonly { readonly id: string; readonly unit: string }[];
}

/** The kinds of thing a threshold trigger can watch, and what each reads. */
export async function thresholdChoicesAction(): Promise<
    Result<{ kinds: readonly ThresholdKindChoice[] }>
> {
    try {
        await actor();
        const { thresholdKinds } = await import("@/lib/automations/threshold-sources");
        const kinds = thresholdKinds().map((kind) => ({
            kind: kind.kind,
            sources: kind.sources.map(({ id, unit }) => ({ id, unit }))
        }));
        return { ok: true, kinds };
    } catch (caught) {
        return failure(caught);
    }
}

const subjectsRequestSchema = z
    .object({ ...pageFields, kind: z.string().trim().min(1).max(40) })
    .strict();

/**
 * A page of the servers, services or UPS this account may watch under a kind.
 * The same check runs again on every evaluation against whoever the
 * automation runs as.
 */
export async function thresholdSubjectsAction(
    input: unknown
): Promise<OptionsPage<{ id: string; name: string }> | { error: string }> {
    try {
        const who = await actor();
        const parsed = subjectsRequestSchema.safeParse(input);
        const { thresholdKinds } = await import("@/lib/automations/threshold-sources");
        const kind = parsed.success
            ? thresholdKinds().find((entry) => entry.kind === parsed.data.kind)
            : undefined;
        if (!parsed.success || !kind) return { items: [], next: null };
        const page = await kind.subjects(who, parsed.data);
        return { ...page, items: page.items.map(({ id, name }) => ({ id, name })) };
    } catch (caught) {
        return { error: (await failure(caught)).error };
    }
}

const agentReposRequestSchema = z.object(pageFields).strict();

/**
 * The models the caller's own Polar can use now, a page at a time: what a
 * Polar step may pick besides Automatic. Ids are `<provider>::<model>`.
 */
export async function polarModelOptionsAction(
    input: unknown
): Promise<OptionsPage<{ id: string; name: string }> | { error: string }> {
    try {
        const who = await actor();
        const parsed = agentReposRequestSchema.safeParse(input);
        if (!parsed.success) return { items: [], next: null };
        const { query, cursor, limit, ids } = parsed.data;
        const { polarModelOptions } = await import("@/lib/polar/models");
        const { withModelGroups } = await import("@/lib/polar/groups/store");
        const all = (await withModelGroups(who.id, await polarModelOptions(who.id))).flatMap((provider) =>
            provider.models.map((model) => ({
                id: `${provider.provider}::${model.model}`,
                name: `${model.name} (${provider.name})`
            }))
        );
        const needle = query?.trim().toLowerCase() ?? "";
        const matching = all.filter(
            (entry) =>
                (!ids || ids.includes(entry.id)) &&
                (!needle || entry.name.toLowerCase().includes(needle))
        );
        const start = Math.max(0, Number.parseInt(cursor ?? "0", 10) || 0);
        const page = matching.slice(start, start + limit);
        return {
            items: page,
            next: start + limit < matching.length ? String(start + limit) : null
        };
    } catch (caught) {
        return { error: (await failure(caught)).error };
    }
}

/**
 * The caller's custom Polar agents, a page at a time, by name: what an "Ask an
 * agent" step may ask, since it spends the caller's keys and limits.
 */
export async function polarAgentOptionsAction(
    input: unknown
): Promise<OptionsPage<{ id: string; name: string }> | { error: string }> {
    try {
        const who = await actor();
        const parsed = agentReposRequestSchema.safeParse(input);
        if (!parsed.success) return { items: [], next: null };
        const { query, cursor, limit, ids } = parsed.data;
        const { prisma } = await import("@polaris/db");
        const { decodeServerCursor, encodeServerCursor } = await import("@/lib/server-options");
        const after = decodeServerCursor(cursor);
        const rows = await prisma.polarAgent.findMany({
            where: {
                ownerId: who.id,
                ...(ids ? { id: { in: ids } } : {}),
                ...(query ? { name: { contains: query, mode: "insensitive" } } : {}),
                ...(after
                    ? {
                          OR: [
                              { name: { gt: after.name } },
                              { name: after.name, id: { gt: after.id } }
                          ]
                      }
                    : {})
            },
            select: { id: true, name: true },
            orderBy: [{ name: "asc" }, { id: "asc" }],
            take: limit + 1
        });
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        return {
            items: page,
            next: rows.length > limit && last ? encodeServerCursor(last.name, last.id) : null
        };
    } catch (caught) {
        return { error: (await failure(caught)).error };
    }
}

/**
 * The repositories the caller connected, a page at a time: what an agent step
 * may work on, since it spends the connecting account's keys and limits.
 */
export async function agentRepoOptionsAction(
    input: unknown
): Promise<OptionsPage<{ id: string; name: string }> | { error: string }> {
    try {
        const who = await actor();
        const parsed = agentReposRequestSchema.safeParse(input);
        if (!parsed.success) return { items: [], next: null };
        const { query, cursor, limit, ids } = parsed.data;
        const { prisma } = await import("@polaris/db");
        const { decodeServerCursor, encodeServerCursor } = await import("@/lib/server-options");
        const after = decodeServerCursor(cursor);
        const rows = await prisma.agentRepo.findMany({
            where: {
                ownerId: who.id,
                ...(ids ? { id: { in: ids } } : {}),
                ...(query ? { repoFullName: { contains: query, mode: "insensitive" } } : {}),
                ...(after
                    ? {
                          OR: [
                              { repoFullName: { gt: after.name } },
                              { repoFullName: after.name, id: { gt: after.id } }
                          ]
                      }
                    : {})
            },
            select: { id: true, repoFullName: true },
            orderBy: [{ repoFullName: "asc" }, { id: "asc" }],
            take: limit + 1
        });
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        return {
            items: page.map((row) => ({ id: row.id, name: row.repoFullName })),
            next:
                rows.length > limit && last ? encodeServerCursor(last.repoFullName, last.id) : null
        };
    } catch (caught) {
        return { error: (await failure(caught)).error };
    }
}

/** One of the account's own notification destinations, as a notice step lists it. */
export interface NoticeDestinationChoice {
    readonly id: string;
    readonly name: string;
    readonly targetHint: string;
    readonly enabled: boolean;
}

/**
 * Where a "tell somebody" step can deliver for the signed-in account: whether
 * this Polaris has an email channel to send from, the account's own
 * destinations, and the chat webhooks it may post through.
 */
export async function noticeChannelsAction(): Promise<
    Result<{
        mail: boolean;
        /** Whether this account may set up the email channel itself. */
        canSetUpMail: boolean;
        destinations: readonly NoticeDestinationChoice[];
        webhooks: readonly ChatWebhookChoice[];
        projectWebhooks: readonly ProjectWebhookChoice[];
        messagingChannels: readonly MessagingChannelChoice[];
    }>
> {
    try {
        const who = await actor();
        const [{ getAuthMailStatus }, { listDestinations }, { webhooksToPostThrough }, targets] =
            await Promise.all([
                import("@/lib/auth-mail"),
                import("@/lib/notifications/destinations"),
                import("@/lib/chat/webhooks"),
                import("@/lib/automations/notice-targets")
            ]);
        const [mail, destinations, webhooks, projectWebhooks, messagingChannels] =
            await Promise.all([
                getAuthMailStatus(),
                listDestinations(who.id),
                webhooksToPostThrough(who),
                targets.projectWebhooksToPostThrough(who.id),
                targets.messagingChannelsToPostThrough(who.id)
            ]);
        return {
            ok: true,
            mail: mail.channelId !== null,
            canSetUpMail: who.isAdmin,
            destinations: destinations.map((entry) => ({
                id: entry.id,
                name: entry.name,
                targetHint: entry.targetHint,
                enabled: entry.enabled
            })),
            webhooks,
            projectWebhooks,
            messagingChannels
        };
    } catch (caught) {
        return failure(caught);
    }
}

const alertChoicesSchema = z.object({
    query: z.string().max(100).default(""),
    cursor: z.string().nullish(),
    ids: z.array(z.string().uuid()).max(50).optional()
});

/** The alert addresses a "Send an alert" step may pick: those of automations its author may edit. */
export async function alertTopicChoicesAction(
    input: unknown
): Promise<OptionsPage<{ id: string; name: string }> | { error: string }> {
    try {
        const user = await actor();
        const parsed = alertChoicesSchema.safeParse(input);
        if (!parsed.success) return { items: [], next: null };
        const { addressChoices } = await import("@/lib/alerts/addresses");
        const all = await addressChoices(user.id, parsed.data.ids ? "" : parsed.data.query);
        const items = parsed.data.ids
            ? all.filter((one) => parsed.data.ids?.includes(one.id))
            : all;
        return { items, next: null };
    } catch {
        return { items: [], next: null };
    }
}

const alertNode = z.tuple([id, z.string().min(1).max(64)]);

/** What the editor shows of a "When an alert arrives" trigger's address: never its secret. */
export async function alertAddressAction(
    automationId: unknown,
    nodeId: unknown,
    addressId: unknown
): Promise<Result<{ address: AddressView | null; apiHost: string | null }>> {
    const parsed = z
        .tuple([id, z.string().min(1).max(64), z.string().max(64)])
        .safeParse([automationId, nodeId, addressId]);
    if (!parsed.success) return invalid();
    try {
        const [automation, node, address] = parsed.data;
        const { addressOf } = await import("@/lib/alerts/addresses");
        const view = await addressOf(await actor(), automation, address, node);
        return { ok: true, address: view, apiHost: await workingApiUrl() };
    } catch (caught) {
        return failure(caught);
    }
}

/**
 * Make a trigger's address, or a new secret for it (the old one stops working
 * at once). The secret is answered here only; the editor shows it once.
 */
export async function issueAlertAddressAction(
    automationId: unknown,
    nodeId: unknown
): Promise<Result<{ address: AddressView; secret: string; apiHost: string | null }>> {
    const parsed = alertNode.safeParse([automationId, nodeId]);
    if (!parsed.success) return invalid();
    try {
        const who = await actor();
        await requirePermission("alerts.topics");
        const { issueAddress } = await import("@/lib/alerts/addresses");
        const issued = await issueAddress(who, parsed.data[0], parsed.data[1]);
        return { ok: true, address: issued.view, secret: issued.secret, apiHost: await workingApiUrl() };
    } catch (caught) {
        return failure(caught);
    }
}

/** A template's notice words in the reader's language, placeholders filled with the trigger's data. */
async function templateWords(template: core.AutomationTemplate): Promise<core.TemplateWords> {
    const params = core.templateParams(template);
    const own = core.appTemplateView(template, await getLocale());
    if (own) {
        const fill = (text: string) =>
            text.replace(
                /\{([a-zA-Z][a-zA-Z0-9]*)\}/g,
                (whole, name: string) => params[name] ?? whole
            );
        return { title: fill(own.noticeTitle), body: fill(own.noticeBody) };
    }
    const t = await getTranslations("automations");
    const key = template as core.BuiltInTemplate;
    return {
        title: t(`templates.${key}.noticeTitle`, params),
        body: t(`templates.${key}.noticeBody`, params)
    };
}

const packageActionsRequestSchema = z
    .object({
        query: z.string().trim().max(120).default(""),
        cursor: z.string().max(20).nullable().default(null),
        limit: z.number().int().min(1).max(50).default(25),
        /** Read entries back by `<package>/<action>@<version>`, as a saved step names its own. */
        ids: z.array(z.string().max(120)).min(1).max(20).optional()
    })
    .strict();

/**
 * The package actions an automation step can run, a page at a time and
 * searched here, so the editor never loads the whole catalog. Each entry
 * carries its fields, which the step's form is drawn from.
 */
export async function packageActionsAction(
    input: unknown
): Promise<OptionsPage<core.PackageActionView> | { error: string }> {
    try {
        await actor();
        const parsed = packageActionsRequestSchema.safeParse(input);
        if (!parsed.success) return { items: [], next: null };
        const { searchPackageActions } = await import("@/lib/automations/packages/registry");
        return searchPackageActions(parsed.data);
    } catch (caught) {
        return { error: (await failure(caught)).error };
    }
}

const noticeRecordsInput = z.object({
    type: z.enum(core.NOTICE_RECORD_TYPES),
    query: z.string().trim().max(120).default(""),
    cursor: z.string().uuid().nullable().default(null),
    ids: z.array(z.string().uuid()).max(30).optional()
});

/** One page of the Places records a notify step may open, as the asker reaches them. */
export async function noticeRecordsAction(
    input: unknown
): Promise<{ items: { id: string; name: string; detail: string | null }[]; next: string | null } | { error: string }> {
    try {
        const who = await actor();
        const ask = noticeRecordsInput.parse(input);
        const { noticeRecords } = await import("@/lib/automations/notice-records");
        const page = await noticeRecords(who.id, "home", ask);
        if (!page) return { error: (await getTranslations("automations"))("delivery.open.noPlaces") };
        return { items: page.items.map(({ id, name, detail }) => ({ id, name, detail })), next: page.next };
    } catch (caught) {
        return { error: (await failure(caught)).error };
    }
}

/** Polaris's own screens this account can open, for "When tapped, open". */
export async function noticePagesAction(): Promise<Result<{ pages: { href: string; app: string; label: string }[] }>> {
    try {
        const who = await actor();
        const { noticePagesFor } = await import("@/lib/automations/notice-page-list");
        return { ok: true, pages: await noticePagesFor(who) };
    } catch (caught) {
        return failure(caught);
    }
}
