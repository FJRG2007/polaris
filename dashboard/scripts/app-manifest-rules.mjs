/**
 * Every surface an app's manifest (`polaris.catalog` in its package.json) has
 * to declare, checked when its bundle is built and when the catalog is
 * published (docs/building-apps.md).
 *
 * An app brings everything it adds to Polaris through its manifest, so the core
 * never has to name it. To make that impossible to skip, every surface is a
 * required key: an empty list (or `null` for a single page) says "this app adds
 * nothing here", a missing key fails the build and names the section of the
 * guide that explains it.
 *
 * Build time only. The dashboard reads published entries with its own schema
 * (`lib/apps/runtime-catalog-schema.ts`, which defaults what is missing), so a
 * bundle published before these rules keeps loading on every install. The deep
 * shape of each field is checked against that schema by
 * `apps/web/test/apps/bundled-apps.test.ts`.
 *
 * No dependencies: the catalog job runs this with Node alone on a sparse
 * checkout (`.github/workflows/dashboard-publish.yml`).
 */

import { join } from "node:path";
import { existsSync, readdirSync, statSync } from "node:fs";

/** The guide every failure points at. */
export const GUIDE = "docs/building-apps.md";

const LOCALES = ["en-US", "es-ES"];

// What the host accepts for `notificationSettings` (`runtime-catalog-schema.ts`):
// past any of these it refuses the app's whole entry, so the build refuses first.
const MAX_NOTIFICATION_SETTINGS = 8;
const MAX_NOTIFICATION_OPTIONS = 8;
const NOTIFICATION_SETTING_ID = /^[a-z][a-zA-Z0-9]{1,39}$/;
const NOTIFICATION_OPTION_VALUE = /^[a-z][a-z0-9-]{0,31}$/;

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isList = (value) => Array.isArray(value);
const isPath = (value) => typeof value === "string" && value.startsWith("/");
const isText = (value) =>
    isObject(value) &&
    LOCALES.every((locale) => typeof value[locale] === "string" && value[locale].trim().length > 0);

/**
 * The surfaces, in the order the guide lists them: the key under
 * `polaris.catalog`, what it must hold, and the guide's section for it.
 * `empty` marks a surface the host has no reader for yet: it must be declared,
 * and must stay empty until the host reads it, so nothing an app declares is
 * silently ignored.
 */
export const SURFACES = [
    {
        key: "name",
        check: isText,
        expects: "the app's name in en-US and es-ES",
        section: "words-and-i18n"
    },
    {
        key: "summary",
        check: isText,
        expects: "one line in en-US and es-ES",
        section: "words-and-i18n"
    },
    {
        key: "description",
        check: isText,
        expects: "a paragraph in en-US and es-ES",
        section: "words-and-i18n"
    },
    {
        key: "category",
        check: (value) => typeof value === "string",
        expects: "a store category",
        section: "catalog-entry"
    },
    { key: "keywords", check: isList, expects: "a list (may be empty)", section: "catalog-entry" },
    {
        key: "icon",
        check: (value) => typeof value === "string",
        expects: "an icon name from APP_ICONS",
        section: "catalog-entry"
    },
    { key: "opensAt", check: isPath, expects: "the app's home page", section: "catalog-entry" },
    {
        key: "store",
        check: isObject,
        expects: "an object (may be empty)",
        section: "catalog-entry"
    },
    {
        key: "nav",
        check: (value) => value === null || isObject(value),
        expects: "a rail entry, or null",
        section: "nav-and-sections"
    },
    {
        key: "sections",
        check: isList,
        expects: "a list (may be empty)",
        section: "nav-and-sections"
    },
    {
        key: "settingsAt",
        check: (value) => value === null || isPath(value),
        expects: "the admin settings page, or null",
        section: "settings"
    },
    {
        key: "userSettingsAt",
        check: (value) => value === null,
        expects: "null (the host has no per-person settings page for apps yet)",
        section: "settings",
        empty: true
    },
    {
        key: "permissions",
        check: isList,
        expects: "every permission it checks (may be empty)",
        section: "permissions"
    },
    {
        key: "permissionDefs",
        check: isList,
        expects: "the permissions it owns (may be empty)",
        section: "permissions"
    },
    { key: "events", check: isList, expects: "a list (may be empty)", section: "automations" },
    {
        key: "automationSteps",
        check: isList,
        expects: "a list (may be empty)",
        section: "automations"
    },
    {
        key: "automationNodes",
        check: isList,
        expects: "a list (may be empty)",
        section: "automations"
    },
    {
        key: "notificationKinds",
        check: isList,
        expects: "a list (may be empty)",
        section: "notifications"
    },
    { key: "mcpTools", check: isList, expects: "a list (may be empty)", section: "mcp-and-polar" },
    { key: "mcpSearch", check: isList, expects: "a list (may be empty)", section: "mcp-and-polar" },
    {
        key: "mcpResources",
        check: isList,
        expects: "a list (may be empty)",
        section: "mcp-and-polar"
    },
    {
        key: "mcpPrompts",
        check: isList,
        expects: "a list (may be empty)",
        section: "mcp-and-polar"
    },
    {
        key: "polarTools",
        check: (value) => isList(value) && value.length === 0,
        expects: "[] (Polar reaches apps through their MCP tools)",
        section: "mcp-and-polar",
        empty: true
    },
    {
        key: "apiRoutes",
        check: (value) =>
            isList(value) &&
            value.every(
                (route) => typeof route === "string" && /^\/api\/[a-z][a-z0-9-]*$/.test(route)
            ),
        expects: "every folder under src/routes/api, as /api/<name> (may be empty)",
        section: "developer-api"
    },
    {
        key: "launcherCommands",
        check: isList,
        expects: "a list (may be empty)",
        section: "launcher-and-search"
    },
    {
        key: "provides",
        check: isProvides,
        expects:
            "an object with overviewCards, deckActions, automationNodes, backupSources (lists) and favorites, searchRecords (true or false)",
        section: "bundle-surfaces"
    },
    { key: "chatCommands", check: isList, expects: "a list (may be empty)", section: "chat" },
    {
        key: "chatComponents",
        check: (value) => isList(value) && value.length === 0,
        expects: "[] (the host has no reader for app chat components yet)",
        section: "chat",
        empty: true
    },
    {
        key: "deepLinks",
        check: (value) => isList(value) && value.length === 0,
        expects: "[] (the host has no reader for app deep links yet)",
        section: "surfaces-without-a-host-reader",
        empty: true
    },
    {
        key: "auditTypes",
        check: (value) => isList(value) && value.length === 0,
        expects: "[] (the host has no reader for app audit types yet)",
        section: "surfaces-without-a-host-reader",
        empty: true
    }
];

const PROVIDED_LISTS = ["overviewCards", "deckActions", "automationNodes", "backupSources"];
const PROVIDED_FLAGS = ["favorites", "searchRecords"];

function isProvides(value) {
    return (
        isObject(value) &&
        PROVIDED_LISTS.every(
            (key) => isList(value[key]) && value[key].every((one) => typeof one === "string")
        ) &&
        PROVIDED_FLAGS.every((key) => typeof value[key] === "boolean")
    );
}

/**
 * Every localized text in the manifest (an object with an `en-US` key) that
 * lacks a locale, by its path. Search `keywords` are matched, never shown, and
 * a list of them may already hold each language's words as their own entries,
 * so they are not held to every locale.
 */
export function untranslated(value, path = "") {
    if (isList(value)) return value.flatMap((one, index) => untranslated(one, `${path}[${index}]`));
    if (!isObject(value)) return [];
    if (typeof value["en-US"] === "string") {
        return LOCALES.filter(
            (locale) => typeof value[locale] !== "string" || !value[locale].trim()
        ).map((locale) => `${path}.${locale}`);
    }
    return Object.entries(value)
        .filter(([key]) => key !== "keywords")
        .flatMap(([key, one]) => untranslated(one, path ? `${path}.${key}` : key));
}

/** The folders under an app's src/routes/api, as `/api/<name>`, sorted. */
export function apiRoutesOf(dir) {
    const root = join(dir, "src", "routes", "api");
    if (!existsSync(root)) return [];
    return readdirSync(root)
        .filter((name) => statSync(join(root, name)).isDirectory())
        .map((name) => `/api/${name}`)
        .sort();
}

/**
 * Every problem with an app's manifest, as sentences naming the app, the key
 * and the guide's section. Empty when it declares every surface. Given the
 * app's folder, its `apiRoutes` are also held to the routes it serves.
 */
export function manifestProblems(pkg, dir) {
    const app = pkg.polaris ?? {};
    const about = app.catalog;
    const who = `${pkg.name ?? "app"} (${app.id ?? "no id"})`;
    if (!isObject(about))
        return [
            `${who}: package.json has no polaris.catalog - every app declares one. See ${GUIDE}#manifest`
        ];
    const problems = [];
    if (!isObject(app.integrations)) {
        problems.push(
            `${who}: polaris.integrations is missing - declare it ({} when the app plugs into no shared surface). See ${GUIDE}#integrations`
        );
    }
    for (const surface of SURFACES) {
        const where = `${GUIDE}#${surface.section}`;
        if (!(surface.key in about)) {
            problems.push(
                `${who}: polaris.catalog.${surface.key} is missing - declare it explicitly, ${surface.expects}. See ${where}`
            );
        } else if (!surface.check(about[surface.key])) {
            problems.push(
                `${who}: polaris.catalog.${surface.key} must be ${surface.expects}. See ${where}`
            );
        }
    }
    for (const path of untranslated(about)) {
        problems.push(
            `${who}: polaris.catalog.${path} is missing - every word the manifest shows needs en-US and es-ES. See ${GUIDE}#words-and-i18n`
        );
    }
    // Optional: the choices the app adds to its card in Account > Notifications.
    if (about.notificationSettings !== undefined) {
        const where = `${GUIDE}#notifications`;
        if (
            !isList(about.notificationSettings) ||
            about.notificationSettings.length > MAX_NOTIFICATION_SETTINGS
        ) {
            problems.push(
                `${who}: polaris.catalog.notificationSettings must be a list of at most ${MAX_NOTIFICATION_SETTINGS}. See ${where}`
            );
        } else {
            about.notificationSettings.forEach((setting, index) => {
                const name = `polaris.catalog.notificationSettings[${index}]`;
                const options = isObject(setting) && isList(setting.options) ? setting.options : [];
                const values = options.map((option) =>
                    isObject(option) ? option.value : undefined
                );
                const sound =
                    isObject(setting) &&
                    typeof setting.id === "string" &&
                    NOTIFICATION_SETTING_ID.test(setting.id) &&
                    isText(setting.label) &&
                    isText(setting.description) &&
                    options.length >= 2 &&
                    options.length <= MAX_NOTIFICATION_OPTIONS &&
                    options.every(
                        (option) =>
                            isObject(option) &&
                            typeof option.value === "string" &&
                            NOTIFICATION_OPTION_VALUE.test(option.value) &&
                            isText(option.label)
                    ) &&
                    new Set(values).size === values.length &&
                    values.includes(setting.default);
                if (!sound) {
                    problems.push(
                        `${who}: ${name} needs an id (letters and digits, starting in lowercase, 2 to 40), a label and description in en-US and es-ES, 2 to ${MAX_NOTIFICATION_OPTIONS} distinct options (each a lowercase value of letters, digits and dashes, and a label) and a default that is one of them. See ${where}`
                    );
                }
            });
        }
    }
    // An organization role editor groups permissions by the app they act in, so
    // every organization permission an app declares names that group (its own
    // name) in every locale, and one app is one group.
    if (app.orgPermissionDefs !== undefined) {
        const defs = isList(app.orgPermissionDefs) ? app.orgPermissionDefs : [];
        if (!isList(app.orgPermissionDefs)) {
            problems.push(
                `${who}: polaris.orgPermissionDefs must be a list. See ${GUIDE}#permissions`
            );
        }
        defs.forEach((def, index) => {
            const where = `polaris.orgPermissionDefs[${index}]${isObject(def) && typeof def.key === "string" ? ` (${def.key})` : ""}`;
            if (!isObject(def) || !isText(def.label)) {
                problems.push(
                    `${who}: ${where}.label needs en-US and es-ES. See ${GUIDE}#permissions`
                );
            }
            if (!isObject(def) || !isText(def.area)) {
                problems.push(
                    `${who}: ${where}.area is missing - name the group the role editor files it under (the app's name) in en-US and es-ES. See ${GUIDE}#permissions`
                );
            }
        });
        const groups = new Set(
            defs.filter((def) => isObject(def) && isText(def.area)).map((def) => def.area["en-US"])
        );
        if (groups.size > 1) {
            problems.push(
                `${who}: polaris.orgPermissionDefs files its permissions under ${[...groups].map((group) => JSON.stringify(group)).join(", ")} - one app is one group in the role editor. See ${GUIDE}#permissions`
            );
        }
    }
    if (dir && isList(about.apiRoutes)) {
        const served = apiRoutesOf(dir);
        const declared = [...about.apiRoutes].sort();
        if (served.join() !== declared.join()) {
            problems.push(
                `${who}: polaris.catalog.apiRoutes is ${JSON.stringify(declared)}, but src/routes/api serves ${JSON.stringify(served)}. See ${GUIDE}#developer-api`
            );
        }
    }
    return problems;
}

/** Throw every problem at once, so one build shows the whole list. */
export function assertManifest(pkg, dir) {
    const problems = manifestProblems(pkg, dir);
    if (problems.length > 0)
        throw new Error(`app manifest incomplete:\n  - ${problems.join("\n  - ")}`);
}
