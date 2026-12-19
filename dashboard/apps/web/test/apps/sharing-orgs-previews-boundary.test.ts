/**
 * Core names no installed app on the sharing, organization-role, minors and
 * link-preview surfaces (BUG-0230). What an app shares, what an organization's
 * role may do in it, what a child may hold of it and what its public pages
 * preview as come from its own manifest; a fixed list of apps here is an app
 * that silently goes missing the day it is not on the list.
 *
 * Every word an app declares (`shareSubjects`, `orgPermissionDefs`) is looked
 * for as a quoted literal in each surface, as is the app's id. What is still
 * there is in `ALLOWED`, each with the reason it stays.
 */

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { readAppPackage } from "../../../../scripts/app-package.mjs";

const DASHBOARD = new URL("../../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, DASHBOARD), "utf8");

interface Manifest {
    readonly id: string;
    readonly shareSubjects?: readonly { subject: string }[];
    readonly orgPermissionDefs?: readonly { key: string }[];
    readonly linkPreview?: unknown;
}

/** Every installable app under `apps/`, as its package.json declares it. */
const MANIFESTS: readonly Manifest[] = readdirSync(new URL("apps/", DASHBOARD)).flatMap((name) => {
    try {
        const polaris = (
            readAppPackage(new URL(`apps/${name}/package.json`, DASHBOARD)) as {
                polaris?: Manifest;
            }
        ).polaris;
        return polaris?.id ? [polaris] : [];
    } catch {
        return [];
    }
});

/** The surfaces this guard reads. */
const SURFACES = [
    "packages/core/src/access-grants.ts",
    "packages/core/src/schemas/organizations.ts",
    "packages/core/src/minors.ts",
    "apps/web/src/lib/access/sharing-service.ts",
    "apps/web/src/lib/access/subject-owner.ts",
    "apps/web/src/lib/access/forget.ts",
    "apps/web/src/app/(app)/access-actions.ts",
    "apps/web/src/app/(app)/account/organizations/[slug]/roles/roles-view.tsx",
    "apps/web/src/app/(app)/account/organizations/[slug]/roles/page.tsx",
    "apps/web/src/lib/link-preview/policy.ts",
    "apps/web/src/lib/link-preview/metadata.ts",
    "apps/web/src/app/api/og/[...parts]/route.tsx"
] as const;

/**
 * What is still named, by surface and literal, with why. Every entry must still
 * be found, so a cleaned-up one is dropped from here too.
 */
const ALLOWED: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    "packages/core/src/minors.ts": {
        // The built-in permission catalog (`PERMISSIONS`) still carries these;
        // the permissions PR (BUG-0227) moves them to the apps' permissionDefs,
        // where `permissionDefs[].minor` takes over their stage level.
        '"crm.use"': "built-in permission until BUG-0227 moves it to the CRM's manifest",
        '"calendar.use"': "built-in permission until BUG-0227 moves it to the Calendar's manifest",
        '"translate.use"': "built-in permission until BUG-0227 moves it to Translate's manifest",
        '"arcade.open"': "built-in permission until BUG-0227 moves it to the Arcade's manifest",
        '"arcade.calls"': "built-in permission until BUG-0227 moves it to the Arcade's manifest",
        '"home.read"': "built-in permission until BUG-0227 moves it to Places' manifest",
        '"home.control"': "built-in permission until BUG-0227 moves it to Places' manifest",
        '"home.manage"': "built-in permission until BUG-0227 moves it to Places' manifest"
    },
    "apps/web/src/lib/access/sharing-service.ts": {
        // Who may lend a door, a camera, a room, a place or a panel: Places'
        // subjects are still core's (see the last test below).
        '"home.manage"': "Places' share subjects stay in core until link subjects can be registered"
    }
};

/** Places' subjects: still core's, for the reason below. */
const PLACES_SUBJECTS = /"place\.(device|camera|room|place|panel)"/;

/** The literals an app owns: its declared words, its own id, and anything under it. */
function owned(manifest: Manifest): RegExp[] {
    const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return [
        ...(manifest.shareSubjects ?? []).map((entry) => entry.subject),
        ...(manifest.orgPermissionDefs ?? []).map((entry) => entry.key)
    ]
        .map((word) => new RegExp(`"${escape(word)}"`, "g"))
        .concat(new RegExp(`"${escape(manifest.id)}(\\.[a-zA-Z.-]+)?"`, "g"));
}

/** Every app literal in `text`, each once. */
function appLiterals(text: string): string[] {
    return [...new Set(MANIFESTS.flatMap(owned).flatMap((pattern) => text.match(pattern) ?? []))];
}

describe("core's sharing, roles, minors and previews name no installed app", () => {
    it("reads the apps' manifests", () => {
        const ids = MANIFESTS.map((manifest) => manifest.id);
        expect(ids).toEqual(expect.arrayContaining(["crm", "calendar", "status-pages", "home"]));
        // The words that moved are declared where they now live.
        const subjects = MANIFESTS.flatMap((manifest) =>
            (manifest.shareSubjects ?? []).map((entry) => entry.subject)
        );
        expect(subjects).toEqual(
            expect.arrayContaining([
                "crm.record",
                "crm.dashboard",
                "calendar.calendar",
                "calendar.booking",
                "status.page"
            ])
        );
        expect(MANIFESTS.find((manifest) => manifest.id === "crm")?.orgPermissionDefs).toHaveLength(
            6
        );
        expect(
            MANIFESTS.filter((manifest) => manifest.linkPreview)
                .map((manifest) => manifest.id)
                .sort()
        ).toEqual(["calendar", "status-pages"]);
    });

    for (const surface of SURFACES) {
        it(`${surface} names no app`, () => {
            const text = read(surface);
            const allowed = ALLOWED[surface] ?? {};
            const found = appLiterals(text).filter((literal) => !(literal in allowed));
            expect(found).toEqual([]);
            for (const literal of Object.keys(allowed)) expect(text).toContain(literal);
        });
    }

    it("lists no app's words in the shared catalogs", () => {
        for (const locale of ["en-US", "es-ES"]) {
            const common = JSON.parse(read(`apps/web/messages/${locale}/common.json`)) as {
                share: { subjects: Record<string, string> };
                linkPreview: { kinds: Record<string, string> };
            };
            const subjects = MANIFESTS.flatMap((manifest) =>
                (manifest.shareSubjects ?? []).map((entry) => entry.subject)
            );
            expect(
                Object.keys(common.share.subjects).filter((key) => subjects.includes(key))
            ).toEqual([]);
            expect(
                Object.keys(common.linkPreview.kinds).filter((key) =>
                    MANIFESTS.some((manifest) => manifest.id === key)
                )
            ).toEqual([]);
            const orgs = read(`apps/web/messages/${locale}/accountOrgs.json`);
            expect(orgs).not.toMatch(/"crm[A-Z]/);
        }
    });

    it("still carries Places' subjects in core, until link subjects can be registered", () => {
        // Places' doors, cameras, rooms, places and panels are link subjects: a
        // guest opens them from `/k` with no account, under acts, opening hours
        // and a fence around the place, beside the UPS, NAS, server and domain
        // subjects core itself owns under the same `place.` prefix. Moving them
        // needs link subjects, acts and the guest page made registerable - its
        // own change, so they stay listed here rather than half moved.
        expect(read("packages/core/src/access-grants.ts")).toMatch(PLACES_SUBJECTS);
    });
});
