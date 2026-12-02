/**
 * The share subjects an installed app brings (BUG-0230), as the sharing layer
 * asks them: the vocabulary from what the app registered from its manifest
 * (`core.appShareSubject`), the answers only code has from its extension
 * (`shareResolvers`). Core names none of them, so a subject nobody declares -
 * an app that is not installed, or not loaded yet - is simply not one: it
 * cannot be shared, and what was shared of it waits, untouched, for the app.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import { installedExtensions } from "@/lib/app-extensions/installed";
import type { AppExtension, AppShareResolver } from "@/lib/app-extensions/types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Each extension's resolvers, read once per loaded copy of it. */
const loaded = new WeakMap<AppExtension, Promise<Readonly<Record<string, AppShareResolver>>>>();

function resolversOf(extension: AppExtension): Promise<Readonly<Record<string, AppShareResolver>>> {
    let found = loaded.get(extension);
    if (!found) {
        found = (extension.shareResolvers?.() ?? Promise.resolve({})).catch((error: unknown) => {
            console.error(`polaris: ${extension.id} could not say how its things are shared:`, error);
            loaded.delete(extension);
            return {};
        });
        loaded.set(extension, found);
    }
    return found;
}

/**
 * What the app that declared this subject answers about it, or null when no
 * installed app declared it. Only the app that registered the subject is asked,
 * so one app can never answer for another's.
 */
export async function appShareResolver(subject: string): Promise<AppShareResolver | null> {
    const declared = core.appShareSubject(subject);
    if (!declared) return null;
    const extension = installedExtensions().find((entry) => entry.id === declared.app);
    if (!extension) return null;
    return (await resolversOf(extension))[subject] ?? null;
}

/** Whether `subjectId` has the shape this app subject names. */
export function appSubjectIdValid(resolver: AppShareResolver, subjectId: string): boolean {
    return resolver.validId ? resolver.validId(subjectId) : UUID.test(subjectId);
}
