/**
 * Every app's limits and suspension scopes, in the reader's words, for the
 * screens that set them and the pages that show them.
 *
 * What exists comes from the registry (core's apps and each installed app's
 * manifest); an app that is not installed is left out.
 */

import { findApp } from "@/lib/apps/catalog";
import { appName } from "@/lib/apps/app-words";
import { isAppInstalled } from "@/lib/apps/install-presence";
import { runtimeAppViews } from "@/lib/apps/runtime-catalog";
import { getLocale, getTranslations } from "@/lib/i18n/request";
import { appRestrictions, CORE_APP_RESTRICTIONS, type LimitKind } from "@polaris/core";

export interface LimitWords {
    readonly id: string;
    readonly kind: LimitKind;
    readonly label: string;
    readonly hint: string | null;
}

export interface AppRestrictionWords {
    readonly app: string;
    readonly name: string;
    readonly limits: readonly LimitWords[];
    readonly suspendable: boolean;
    readonly scopes: readonly { readonly id: string; readonly label: string }[];
}

const coreApps = new Set(CORE_APP_RESTRICTIONS.map((entry) => entry.app));

export async function restrictionCatalog(): Promise<AppRestrictionWords[]> {
    const [t, words, locale] = await Promise.all([
        getTranslations("admin"),
        getTranslations("catalog"),
        getLocale()
    ]);
    const views = new Map((await runtimeAppViews(locale)).map((view) => [view.id, view]));
    const entries = appRestrictions();
    const installed = await Promise.all(
        entries.map((entry) => coreApps.has(entry.app) || isAppInstalled(entry.app))
    );
    return entries
        .filter((_, index) => installed[index])
        .map((entry) => {
            const view = views.get(entry.app);
            const own = coreApps.has(entry.app);
            return {
                app: entry.app,
                name: appName(words, entry.app, view?.name ?? findApp(entry.app)?.name ?? entry.app),
                limits: entry.limits.map((limit) => {
                    const declared = view?.limitDefs?.find((one) => one.id === limit.id) ?? limit;
                    const key = limit.id.replace(".", "-") as "analytics-sites";
                    return {
                        id: limit.id,
                        kind: limit.kind,
                        label: own ? t(`appLimits.builtIn.${key}`) : (declared.label ?? limit.id),
                        hint: own ? null : (declared.hint ?? null)
                    };
                }),
                suspendable: entry.suspendable !== null,
                scopes: (entry.suspendable?.scopes ?? []).map((scope) => ({
                    id: scope.id,
                    label: own
                        ? t(`appLimits.scopes.${entry.app}-${scope.id}` as "appLimits.scopes.chat-calls")
                        : (view?.suspendable?.scopes?.find((one) => one.id === scope.id)?.label ??
                          scope.label ??
                          scope.id)
                }))
            };
        });
}
