/**
 * The screens one account is offered as a notice's destination: the apps and
 * rail entries its navigation would show it. Each page still enforces its own
 * permissions when it is opened.
 */

import { userHasPermission } from "@polaris/auth";
import { reachableApps } from "@/lib/app-access";
import { APP_SECTIONS, sectionOffered } from "@/lib/apps";
import { isAppInstalled } from "@/lib/apps/install-presence";

export async function noticePagesFor(who: {
    id: string;
    isAdmin: boolean;
}): Promise<{ href: string; app: string; label: string }[]> {
    const apps = await reachableApps({
        isAdmin: who.isAdmin,
        can: (permission) => userHasPermission(who.id, permission),
        isInstalled: isAppInstalled
    });
    const sections = apps.flatMap((app) =>
        (APP_SECTIONS[app.id] ?? []).map((section) => ({ app: app.label, section }))
    );
    const held: string[] = [];
    for (const need of new Set(sections.flatMap(({ section }) => (section.needs ? [section.needs] : []))))
        if (await userHasPermission(who.id, need)) held.push(need);
    const installed: string[] = [];
    for (const app of new Set(sections.flatMap(({ section }) => section.requiresApp ?? [])))
        if (await isAppInstalled(app)) installed.push(app);
    const pages = new Map(apps.map((app) => [app.href, { href: app.href, app: app.label, label: app.label }]));
    for (const { app, section } of sections) {
        if (section.hidden || !sectionOffered(section, { isAdmin: who.isAdmin, held, installed })) continue;
        if (!pages.has(section.href)) pages.set(section.href, { href: section.href, app, label: section.label });
    }
    return [...pages.values()];
}
