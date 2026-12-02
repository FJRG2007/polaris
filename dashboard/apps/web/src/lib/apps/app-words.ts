/**
 * The app catalog's words, in the reader's language.
 *
 * The manifests (`catalog.ts`) are data, in English: the install path reads
 * them, and a manifest is the same whoever opens it. What a screen draws from
 * one - an app's name and summary, a setting's label, its help, its choices -
 * is translated where it is drawn, from the `catalog` namespace: an app's words
 * by its id, a label keyed by its English the way `nav.labels` is. Anything with
 * no entry is drawn as written, which is right for the names of products, maps
 * and server software.
 *
 * An app that brings its own words - every app under `dashboard/apps/`, in its
 * manifest - is drawn from them in the reader's language, before the `catalog`
 * namespace is asked (BUG-0228).
 *
 * Pure, and free of server imports, so the marketplace can use it in the
 * browser and the settings read can use it on the server.
 */

import type { AppManifest } from "./catalog";
import { bundledApp } from "./bundled-apps";
import { entryText } from "./runtime-catalog-schema";
import type { NamespaceTranslator } from "@/lib/i18n/types";

type Words = NamespaceTranslator<"catalog">;

/** How the words a catalog entry does not have are drawn: as written, or
 *  through another table (the rail's labels, for an app named after a screen). */
type Fallback = (english: string) => string;

const asWritten: Fallback = (english) => english;

function lookup(t: Words, key: string, fallback: string): string {
    return t.has(key) ? t(key) : fallback;
}

/** A setting label, a choice or a heading from a manifest. */
export function catalogLabel(t: Words, english: string, fallback: Fallback = asWritten): string {
    return lookup(t, `labels.${english}`, fallback(english));
}

/** A marketplace category. */
export function categoryLabel(t: Words, category: string, fallback: Fallback = asWritten): string {
    return lookup(t, `categories.${category}`, fallback(category));
}

/** One of an app's own words, from its manifest, in the reader's language. */
function ownWord(t: Words, id: string, field: "name" | "summary" | "description"): string | undefined {
    const words = bundledApp(id)?.[field];
    return words ? entryText(words, t.locale) : undefined;
}

/** An app's name, by catalog id, with the manifest's English as the default. */
export function appName(t: Words, id: string, english: string, fallback: Fallback = asWritten): string {
    return ownWord(t, id, "name") ?? lookup(t, `apps.${id}.name`, fallback(english));
}

/** An app's one-line summary, by catalog id, or `english` for an app with none. */
export function appSummary(t: Words, id: string, english: string): string {
    return ownWord(t, id, "summary") ?? lookup(t, `apps.${id}.summary`, english);
}

/** A manifest as the reader reads it: name, summary, description, consent and
 *  the storage and settings the install wizard shows. Ids and values are left
 *  alone, so what is installed is the same in every language. */
export function localizeApp(t: Words, app: AppManifest, fallback: Fallback = asWritten): AppManifest {
    const template = app.template;
    return {
        ...app,
        name: app.words ? entryText(app.words.name, t.locale) : appName(t, app.id, app.name, fallback),
        summary: app.words ? entryText(app.words.summary, t.locale) : appSummary(t, app.id, app.summary),
        description: app.words
            ? entryText(app.words.description, t.locale)
            : (ownWord(t, app.id, "description") ?? lookup(t, `apps.${app.id}.description`, app.description)),
        ...(app.consent ? { consent: { ...app.consent, label: catalogLabel(t, app.consent.label) } } : {}),
        ...(template
            ? {
                  template: {
                      ...template,
                      volumes: template.volumes?.map((volume) => ({ ...volume, label: catalogLabel(t, volume.label) })),
                      env: template.env?.map((field) => localizeSetting(t, app.id, field))
                  }
              }
            : {})
    };
}

/**
 * One setting as the reader reads it.
 *
 * `group` stays the English it was declared with, because screens compare it to
 * find a section; the heading to draw for it is `groupLabel`.
 */
export function localizeSetting<
    S extends {
        key: string;
        label: string;
        help?: string;
        group?: string;
        options?: ReadonlyArray<{ value: string; label: string }>;
    }
>(t: Words, appId: string, setting: S): S & { groupLabel?: string } {
    return {
        ...setting,
        label: catalogLabel(t, setting.label),
        ...(setting.help ? { help: lookup(t, `help.${appId}.${setting.key}`, setting.help) } : {}),
        ...(setting.group ? { groupLabel: catalogLabel(t, setting.group) } : {}),
        ...(setting.options
            ? { options: setting.options.map((option) => ({ ...option, label: catalogLabel(t, option.label) })) }
            : {})
    };
}
