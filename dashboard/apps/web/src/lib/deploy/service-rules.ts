/**
 * The rules an administrator sets for every service: read where a new release is
 * asked for, and never where the image already running is started again, scaled, put
 * back or moved, so a rule turned on today takes nothing down.
 */

import { prisma } from "@polaris/db";
import { polarisProjectIds } from "./managed-projects";
import { imageRefOf } from "./update-scan";
import { getSetting, setSetting } from "@/lib/setting-store";
import {
    brokenRule,
    NO_RULES,
    serviceRulesSchema,
    type RuleBroken,
    type ServiceRules
} from "./service-rules-schema";

const KEY = "deploy.service-rules";
/** Services looked at a query, and how many that break a rule are named. */
const PAGE = 500;
const NAMED_MOST = 20;
/** Pages read for one look; past that the list is only the first of them. */
const PAGES_MOST = 40;

/** Stored rules that cannot be read throw: a closed door does not open by itself. */
export async function readServiceRules(): Promise<ServiceRules> {
    const stored = await getSetting(KEY);
    return stored === null ? NO_RULES : serviceRulesSchema.parse(JSON.parse(stored));
}

export async function saveServiceRules(rules: ServiceRules): Promise<void> {
    const open = !rules.ownFoldersOnly && !rules.refuseRoot && rules.registries.length === 0;
    await setSetting(KEY, open ? null : JSON.stringify(rules));
}

const SELECT = {
    id: true,
    name: true,
    currentDeploymentId: true,
    sourceType: true,
    sourceConfig: true,
    volumes: { select: { name: true, kind: true, source: true } },
    environment: { select: { project: { select: { id: true, name: true, slug: true } } } }
} as const;

const refusal = ({ rule, subject }: RuleBroken): string =>
    rule === "folder"
        ? `The volume ${subject} uses a folder of the server, which an administrator does not allow. Give it a volume of its own instead.`
        : `The image ${subject} comes from a place an administrator does not allow. Ask them to add it, or use another image.`;

/**
 * Refuse a new release that breaks a rule, and say what else it has to hold. Services
 * Polaris set up itself are not measured: whoever installed them already decided.
 */
export async function holdToServiceRules(
    applicationId: string,
    /** The ready-made image this release runs, or null when it is built or uploaded. */
    image: string | null,
    /** Only starting again what runs, for a variable, a setting or one more copy. */
    again = false
): Promise<{ refuseRoot: boolean }> {
    const rules = await readServiceRules();
    if (rules === NO_RULES) return { refuseRoot: false };
    const app = await prisma.application.findUnique({ where: { id: applicationId }, select: SELECT });
    if (!app || (await polarisProjectIds()).has(app.environment.project.id))
        return { refuseRoot: false };
    // The same image as the live release was accepted with it. A service whose image was
    // changed meanwhile is a new release, however it was asked for.
    if (again && image && app.currentDeploymentId) {
        const live = await prisma.deployment.findUnique({
            where: { id: app.currentDeploymentId },
            select: { imageTag: true }
        });
        if (live?.imageTag === image) return { refuseRoot: false };
    }
    const broken = brokenRule(rules, {
        projectSlug: app.environment.project.slug,
        volumes: app.volumes,
        image
    });
    if (broken) throw new Error(refusal(broken));
    return { refuseRoot: rules.refuseRoot };
}

/** Refuse a server folder as it is picked, rather than at the next deploy. */
export async function holdFolderToServiceRules(
    projectSlug: string,
    name: string,
    source: string
): Promise<void> {
    const broken = brokenRule(await readServiceRules(), {
        projectSlug,
        volumes: [{ name, kind: "bind", source }],
        image: null
    });
    if (broken) throw new Error(refusal(broken));
}

export interface BreakingService {
    readonly id: string;
    readonly name: string;
    readonly project: string;
    readonly rule: RuleBroken["rule"];
    readonly subject: string;
}

/** The services whose next deploy the rules would refuse, the first few named. */
export async function servicesBreaking(
    rules: ServiceRules
): Promise<{ services: BreakingService[]; more: boolean }> {
    const services: BreakingService[] = [];
    if (!rules.ownFoldersOnly && rules.registries.length === 0) return { services, more: false };
    const own = [...(await polarisProjectIds())];
    let after: string | undefined;
    for (let read = 0; read < PAGES_MOST; read += 1) {
        const page = await prisma.application.findMany({
            where: {
                environment: { projectId: { notIn: own } },
                OR: [
                    ...(rules.ownFoldersOnly ? [{ volumes: { some: { kind: "bind" } } }] : []),
                    ...(rules.registries.length > 0 ? [{ sourceType: "image" }] : [])
                ]
            },
            orderBy: { id: "asc" },
            take: PAGE,
            ...(after ? { cursor: { id: after }, skip: 1 } : {}),
            select: SELECT
        });
        for (const app of page) {
            const broken = brokenRule(rules, {
                projectSlug: app.environment.project.slug,
                volumes: app.volumes,
                image: imageRefOf(app)
            });
            if (!broken) continue;
            if (services.length === NAMED_MOST) return { services, more: true };
            services.push({
                id: app.id,
                name: app.name,
                project: app.environment.project.name,
                ...broken
            });
        }
        if (page.length < PAGE) return { services, more: false };
        after = page.at(-1)!.id;
    }
    return { services, more: true };
}
