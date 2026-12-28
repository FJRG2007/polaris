/**
 * Which apps an account can actually open, and where it lands.
 *
 * The registry says what each app costs (AppEntry.permission); this resolves that
 * against one person, once per render, and everything that lists apps - the
 * switcher, the command palette, the redirect after signing in - reads the same
 * answer. An account that holds nothing is not a broken state: a role can exist
 * purely so somebody can be identified at a share link or a drop point, and for
 * them the only place that means anything is their own account.
 *
 * Takes the capability check as an argument rather than importing it, so this
 * stays usable from a role preview (where the answer is the role's, not the
 * administrator's) without knowing anything about sessions.
 */

import {
    SCOPABLE_APP_IDS,
    openingPermissions,
    type GrantSubject,
    type Permission,
    type ResolvedScope,
    type ScopableApp
} from "@polaris/core";
import { APP_SECTIONS, APP_SUBAPPS, POLARIS_APPS, type AppEntry } from "@/lib/apps";

/** Where somebody with no app at all belongs. */
export const ACCOUNT_HOME = "/account";

/** The id of the landing app, which is only offered alongside something to look
 *  at. */
export const OVERVIEW_APP = "overview";
/** Apps that say nothing about what an account holds, so one reaching nothing
 *  else is not offered these either: Overview shows the others, Polar acts in
 *  them, and the VPN only connects devices. */
const COMPANION_APPS = new Set([OVERVIEW_APP, "polar", "vpn"]);

export interface AppAccessInput {
    isAdmin: boolean;
    can: (permission: Permission) => Promise<boolean>;
    /**
     * Whether a marketplace app is installed, for the entries that only exist
     * once somebody adds them (AppEntry.requiresApp).
     *
     * Optional because this is also asked on behalf of a role rather than a
     * person - the role editor previews what a role would reach - and there the
     * question is what the grants allow, not what this Polaris happens to have
     * installed today. Absent, every entry is treated as present.
     */
    isInstalled?: (catalogId: string) => Promise<boolean>;
    /**
     * A second reason one app might be open to somebody, asked only when its
     * permission has already said no.
     *
     * There is exactly one shape of thing this is for: an app where a single
     * item can be lent to somebody who holds none of its permissions. Places is
     * that - a visitor given one door has an app to open and nothing else in it -
     * and without this the switcher would offer them nothing while the screen
     * itself let them in.
     *
     * Optional, and absent means "the permission is the whole answer". A role
     * preview passes nothing: what a role reaches is what its grants say, and a
     * grant written for one person is not part of it.
     */
    alsoReaches?: (appId: string) => Promise<boolean>;
    /**
     * Whether this person holds a live grant over any one thing of a subject,
     * for the rail screens a grant opens (`AppSection.reachedBy`). Absent - a
     * role preview - means none: a grant is written to people, not to roles.
     */
    reachesSubject?: (subject: GrantSubject) => Promise<boolean>;
    /**
     * The access limit on this person in an app (`scopeFor`), null when they have
     * none. Absent - a role preview - means nobody is limited.
     */
    limitScope?: (app: ScopableApp) => Promise<ResolvedScope | null>;
    /**
     * Whether an app is closed to this person by a policy of its own rather
     * than a permission - Polar's audience, chosen by the administrator.
     *
     * Optional, and absent means nothing is closed this way. A role preview
     * passes nothing, for the same reason it passes no `alsoReaches`.
     */
    closes?: (appId: string) => Promise<boolean>;
}

/**
 * Whether any grant that opens an app's entry is held: its own permission, or a
 * finer one the app split it into. Asked one at a time, stopping at the first.
 */
async function opens(can: AppAccessInput["can"], permission: Permission): Promise<boolean> {
    for (const one of openingPermissions(permission)) if (await can(one as Permission)) return true;
    return false;
}

/** The apps this person may open, in registry order. Hidden apps (the account
 *  section) are not included: they are reached from the account menu.
 *
 *  An admin-only app that carries a guest subject (Management carries Inbox) is
 *  returned under that subject's name and landing page for somebody who holds the
 *  permission without being an administrator, so the switcher offers them the one
 *  door they have rather than the app's own.
 *
 *  Overview (and Polar and the VPN beside it) is the exception to "an app with no permission
 *  is open to anyone": it is a view onto the other apps, so for an account that reaches none of them it
 *  is an empty grid offered as somewhere to be. Those accounts belong on their
 *  own account page, which is what dropping it here arranges. */
export async function reachableApps({
    isAdmin,
    can,
    isInstalled,
    alsoReaches,
    closes
}: AppAccessInput): Promise<AppEntry[]> {
    const decided = await Promise.all(
        POLARIS_APPS.map(async (app) => {
            if (app.hidden) return null;
            // Asked before the permission, because an app nobody installed is not
            // a thing anybody is being refused: there is nothing there yet.
            if (app.requiresApp && isInstalled && !(await isInstalled(app.requiresApp)))
                return null;
            if (app.adminOnly && !isAdmin) {
                if (app.lendable && alsoReaches && (await alsoReaches(app.id))) return app;
                if (!app.guest || !(await can(app.guest.permission))) return null;
                // A subject whose app is not installed opens its `otherwise`.
                const missing =
                    app.guest.requiresApp &&
                    isInstalled &&
                    !(await isInstalled(app.guest.requiresApp));
                const door = missing && app.guest.otherwise ? app.guest.otherwise : app.guest;
                return {
                    ...app,
                    label: door.label,
                    description: door.description,
                    href: door.href
                };
            }
            if (app.permission && !(await opens(can, app.permission))) {
                // Nothing in the registry says which apps can be lent an item at
                // a time, because the registry is read in the browser and the
                // answer is a database query. The caller knows.
                if (!alsoReaches || !(await alsoReaches(app.id))) return null;
            }
            if (closes && (await closes(app.id))) return null;
            return app;
        })
    );
    const reachable = decided.filter((app): app is AppEntry => app !== null);
    return reachable.some((app) => !COMPANION_APPS.has(app.id)) ? reachable : [];
}

/**
 * What the switcher needs: the ids this account may open, and which of those it
 * is only reaching through a guest subject (or that subject's `otherwise`).
 *
 * The second list exists because the switcher is a client component that holds
 * the registry itself - the icons are components and do not cross the boundary -
 * so it is told which entries to draw under their guest name rather than being
 * handed the resolved entry.
 */
export async function reachableAppNav(
    input: AppAccessInput
): Promise<{ ids: string[]; guestIds: string[]; otherwiseIds: string[] }> {
    const apps = await reachableApps(input);
    return {
        ids: apps.map((app) => app.id),
        guestIds: apps
            .filter((app) => app.guest && app.href === app.guest.href)
            .map((app) => app.id),
        // Reached through the guest's `otherwise`, because its app is missing.
        otherwiseIds: apps
            .filter((app) => app.guest?.otherwise && app.href === app.guest.otherwise.href)
            .map((app) => app.id)
    };
}

/**
 * Of the permissions the rails name, the ones this account actually holds.
 *
 * Resolved once per render and handed to the sidebar, which cannot ask: whether
 * somebody holds a capability is a policy evaluation - roles, groups, policies
 * and the account's own override each get a say - and none of that exists in the
 * browser. Only the permissions some section names are asked about, which is a
 * handful rather than the whole list.
 */
export async function heldSectionPermissions({
    can,
    reachesSubject
}: AppAccessInput): Promise<string[]> {
    const sections = Object.values(APP_SECTIONS).flat();
    const named = [
        ...new Set(sections.flatMap((section) => (section.needs ? [section.needs] : [])))
    ];
    const subjects = [
        ...new Set(sections.flatMap((section) => (section.reachedBy ? [section.reachedBy] : [])))
    ];
    const [verdicts, reached] = await Promise.all([
        Promise.all(named.map(async (one) => [one, await can(one)] as const)),
        reachesSubject
            ? Promise.all(subjects.map(async (one) => [one, await reachesSubject(one)] as const))
            : []
    ]);
    return [...verdicts, ...reached].filter(([, allowed]) => allowed).map(([one]) => one);
}

/**
 * Of the marketplace apps the rails name (AppSection.requiresApp), the ones this
 * Polaris has installed.
 *
 * Resolved here for the same reason the permissions are: the rail is drawn in
 * the browser and the answer is a query. Only the apps some section names are
 * asked about. Without an install probe - a role preview - every one of them is
 * treated as present, because the question there is what the grants allow.
 */
export async function installedSectionApps({ isInstalled }: AppAccessInput): Promise<string[]> {
    const named = [
        ...new Set(
            [
                ...Object.values(APP_SECTIONS).flat(),
                ...APP_SUBAPPS.flatMap((subapp) => subapp.sections)
            ].flatMap((section) => (section.requiresApp ? [section.requiresApp] : []))
        )
    ];
    if (!isInstalled) return named;
    const verdicts = await Promise.all(
        named.map(async (one) => [one, await isInstalled(one)] as const)
    );
    return verdicts.filter(([, present]) => present).map(([one]) => one);
}

/**
 * Of the limit features the rails name (AppSection.limitFeature), the ones this
 * account's access limit rules out. Listed by what is denied, so a gate built
 * without it hides nothing. Each app's limit is read once.
 */
export async function deniedSectionLimits({
    isAdmin,
    limitScope
}: AppAccessInput): Promise<string[]> {
    if (isAdmin || !limitScope) return [];
    const named = [
        ...new Set(
            [
                ...Object.values(APP_SECTIONS).flat(),
                ...APP_SUBAPPS.flatMap((subapp) => subapp.sections)
            ].flatMap((section) => (section.limitFeature ? [section.limitFeature] : []))
        )
    ];
    const denied = await Promise.all(
        SCOPABLE_APP_IDS.map(async (app) => {
            const own = named.filter((one) => one.startsWith(`${app}.`));
            if (own.length === 0) return [];
            const limit = await limitScope(app);
            if (!limit) return [];
            const held = [...limit.values()];
            return own.filter((one) => {
                const feature = one.slice(app.length + 1);
                return feature === "house" || !held.some((features) => features.has(feature));
            });
        })
    );
    return denied.flat();
}

/** The ids of the apps this person may open, for the client components that only
 *  need to filter a list they already hold. */
export async function reachableAppIds(input: AppAccessInput): Promise<string[]> {
    return (await reachableApps(input)).map((app) => app.id);
}

/**
 * Where this person goes when they ask for "home" - after signing in, from the
 * dashboard root, and when a screen turns them away. The first app they can open,
 * or their own account when they can open none.
 */
export async function homePathFor(input: AppAccessInput): Promise<string> {
    return startPathFor(input, null);
}

/**
 * Where entering Polaris lands: the app this person chose, while they can still
 * open it, and otherwise their home.
 *
 * Only the dashboard root asks this. A screen turning somebody away goes to
 * `homePathFor`, so the choice can never send them round in a circle, and the
 * Overview keeps its own address for whenever they want it.
 */
export async function startPathFor(input: AppAccessInput, chosen: string | null): Promise<string> {
    const apps = await reachableApps(input);
    const app = apps.find((entry) => entry.id === chosen) ?? apps[0];
    return app?.href ?? ACCOUNT_HOME;
}
