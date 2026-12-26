/**
 * Organizations and teams: the vocabulary, the shapes a write has to arrive in,
 * and the instance policy an administrator sets over both.
 *
 * An organization is a group of people that owns work. It is not a second kind
 * of account - nobody signs in as one - so nothing here touches authentication.
 * What it does is answer three questions the server keeps having to ask: who is
 * allowed to run this organization, what a team may reach, and whether this
 * instance offers organizations at all.
 *
 * Pure, so both the browser and the server validate against exactly this.
 */

import { z } from "zod";
import { isReservedUsername, RESERVED_USERNAME_MESSAGE } from "./usernames.js";

// ---------------------------------------------------------------------------
// Handles
// ---------------------------------------------------------------------------

/** Long enough for a real company name, short enough to stay a heading. */
export const ORG_NAME_MAX = 60;

/**
 * The handle in a URL. Deliberately the same alphabet and length an account
 * username uses, because the two share a namespace: an organization cannot take
 * a handle somebody already signs in with, and the check that enforces it
 * compares like with like.
 */
export const orgSlugField = z
    .string()
    .trim()
    .toLowerCase()
    .min(3, "At least 3 characters")
    .max(30, "At most 30 characters")
    .regex(/^[a-z0-9_-]+$/, "Use letters, numbers, - or _")
    .refine((value) => !value.startsWith("-") && !value.endsWith("-"), "Cannot start or end with -")
    // The same names an account cannot take, for the same reason and out of the
    // same list. A handle addresses a public page here whether it belongs to a
    // person or to a company, and `@polaris-support` is exactly as convincing
    // signed by one as by the other.
    .refine((value) => !isReservedUsername(value), RESERVED_USERNAME_MESSAGE);

/**
 * A handle suggested from a name, so somebody typing "Acme Design Co." is
 * offered `acme-design-co` rather than an empty field. Only a suggestion: what
 * is stored is whatever they confirm, put through `orgSlugField`.
 */
export function suggestSlug(name: string): string {
    return (
        name
            .normalize("NFKD")
            // Drop the accents NFKD just split off, so "Pena" comes out of "Peña".
            .replace(/[̀-ͯ]/g, "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 30)
    );
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

/** The CRM's record kinds, as its permissions name them. */
export const CRM_OBJECTS = ["companies", "people", "opportunities"] as const;

export type CrmObject = (typeof CRM_OBJECTS)[number];

/** What a role may do with one kind of CRM record. */
export const CRM_VERBS = ["read", "edit", "delete"] as const;

export type CrmVerb = (typeof CRM_VERBS)[number];

/** The longest address a CRM workflow may call: saved and sent alike. */
export const CRM_REQUEST_URL_MAX = 2048;

/**
 * What somebody may do across a whole organization.
 *
 * Permissions rather than a ladder of role names, for the same reason the
 * instance itself works that way: an organization is a company, a studio or a
 * household, and none of them agree on what "admin" should mean. So a call site
 * asks whether this person may run the roster, and each organization decides for
 * itself which of its roles carries that.
 *
 * Two things are deliberately absent. Handing the organization on and deleting it
 * are not permissions and never will be - they belong to the owner alone, so no
 * role anybody writes can end up able to give the organization away. And there is
 * nothing here about the instance: an organization runs its own work, not the
 * Polaris it happens to live on.
 */
export const ORG_PERMISSIONS = [
    "org.read",
    "people.manage",
    "teams.manage",
    "roles.manage",
    "spaces.manage",
    "deploy.manage",
    "domains.manage",
    "vault.manage",
    // Handing out the organization's mailboxes and taking them back. Reading one
    // is not a permission and cannot be made into one: a mailbox is reached by
    // being the person it was given to, and nothing an organization writes about
    // its own roles changes that.
    "mail.manage",
    // Changing what is in the organization's Drive. Reading it is not a
    // permission and deliberately never was: being on the roster is what lets
    // somebody open the company's shelf, because a permission no existing role
    // holds would be an empty shelf on every organization that already exists.
    "drive.manage",
    // Starting the organization's agent sessions and scheduled tasks, and
    // running its shared environments. Seeing them is being on the roster.
    "agents.manage",
    // The organization's automations. Every member sees them; each of these adds
    // to the one before. `spaces.manage` still carries all three, so no role
    // that could work on them loses it.
    "automations.run",
    "automations.edit",
    "automations.manage",
    // Setting the rules Polar holds the organization's people and keys to:
    // the gateway keys and client profiles made for it, and every control a
    // later Polar screen adds at organization scope. Using Polar is not this:
    // that is the instance permission `polar.use`, which no organization role
    // can widen.
    "polar.manage",
    "activity.read",
    "settings.manage"
] as const;

/** A permission Polaris itself defines for every organization. */
export type CoreOrgPermission = (typeof ORG_PERMISSIONS)[number];

/**
 * An organization permission: one of Polaris's own, or one an installed app
 * declared in its manifest (`orgPermissionDefs`, see `registerAppOrgPermissions`).
 */
export type OrgPermission = CoreOrgPermission | (string & {});

/** Held by the seeded admin role, and by nothing a person writes: it means every
 *  permission, including ones a later version of Polaris adds. */
export const ALL_ORG_PERMISSIONS = "*" as const;

export type GrantedOrgPermission = OrgPermission | typeof ALL_ORG_PERMISSIONS;

/**
 * What each permission is called and which app it belongs to, so the role editor
 * is grouped by the app somebody would open to do the thing rather than listing
 * keys. `area` is the app's name as the editor heads its group (display only:
 * the stored key never changes, so a role keeps exactly what it held), and
 * `appIcon` the app registry id whose mark stands beside it - `null` for the
 * organization's own group, which is no app.
 */
export const ORG_PERMISSION_META: Readonly<
    Record<
        CoreOrgPermission,
        { area: OrgPermissionArea; label: string; app?: string; appIcon: string | null }
    >
> = {
    "org.read": {
        area: "Organization",
        label: "See the organization, its people and its teams",
        appIcon: null
    },
    "settings.manage": {
        area: "Organization",
        label: "Change the organization's name, handle, description and photo",
        appIcon: null
    },
    "activity.read": {
        area: "Organization",
        label: "Read the organization's activity log",
        appIcon: null
    },
    "people.manage": {
        area: "Organization",
        label: "Invite and remove people, and set their role and access",
        appIcon: null
    },
    "teams.manage": {
        area: "Organization",
        label: "Create teams and run their rosters",
        appIcon: null
    },
    "roles.manage": {
        area: "Organization",
        label: "Define what the organization's roles may do",
        appIcon: null
    },
    "deploy.manage": {
        area: "Apps",
        label: "Deploy and configure the organization's services",
        appIcon: "apps"
    },
    "domains.manage": {
        area: "Apps",
        label: "Add and verify the organization's domains",
        appIcon: "apps"
    },
    // Who is in the shared vault and what is in it. NOT the ability to read what
    // is in it: that needs the organization's key, which only a member somebody
    // has already vouched for holds, and no permission can hand it over.
    "vault.manage": {
        area: "Vault",
        label: "Run the shared vault's collections and members",
        appIcon: "vault"
    },
    // Giving somebody the company address or the support mailbox, and taking
    // it back when they leave. Never reading what is in one.
    "mail.manage": {
        area: "Mail",
        label: "Hand out the organization's mailboxes and take them back",
        appIcon: "mail"
    },
    // Reading is not here because reading is not a permission: every member
    // opens the organization's files. This is being able to change them.
    "drive.manage": {
        area: "Drive",
        label: "Add to and change the organization's files",
        appIcon: "drive"
    },
    "agents.manage": {
        area: "Apps",
        label: "Start agent sessions and run the organization's environments",
        appIcon: "apps"
    },
    "automations.run": {
        area: "Apps",
        label: "Run the organization's automations by hand",
        appIcon: "apps"
    },
    "automations.edit": {
        area: "Apps",
        label: "Create, change and publish the organization's automations",
        appIcon: "apps"
    },
    "automations.manage": {
        area: "Apps",
        label: "Delete and share the organization's automations",
        appIcon: "apps"
    },
    "spaces.manage": {
        area: "Tasks",
        label: "Create and run the organization's spaces",
        appIcon: "tasks"
    },
    "polar.manage": {
        area: "Polar",
        label: "Set the rules Polar holds the organization's people and keys to",
        appIcon: "polar"
    }
};

/**
 * The groups Polaris's own organization permissions are filed under, in the order
 * the editor draws them: the organization itself, then one per app. Closed on
 * purpose - a permission filed under a heading nobody can map to an app (the old
 * "Work") does not compile - and an installed app's own permissions are grouped
 * under that app's name from its manifest (`orgPermissionDefs[].area`).
 */
export const ORG_PERMISSION_AREAS = [
    "Organization",
    "Apps",
    "Vault",
    "Mail",
    "Drive",
    "Tasks",
    "Polar"
] as const;

export type OrgPermissionArea = (typeof ORG_PERMISSION_AREAS)[number];

// ---------------------------------------------------------------------------
// Organization permissions an installed app brings (BUG-0230)
// ---------------------------------------------------------------------------

/**
 * One organization permission an app declares in its manifest
 * (`polaris.orgPermissionDefs` in its package.json). Polaris lists none: the
 * CRM's "add and change companies" is the CRM's to name, and a role that holds
 * it keeps it whether or not the CRM is registered right now - it is a string
 * on the role, matched by `hasOrgPermission`, and inert while nothing asks it.
 */
export interface AppOrgPermissionDefinition {
    /** `<app area>.<...>`: never one of Polaris's own. */
    readonly key: string;
    /** What it lets somebody do, per locale (`en-US` at least). */
    readonly label: Readonly<Record<string, string>>;
    /** The heading the role editor files it under, per locale; the app's name by default. */
    readonly area?: Readonly<Record<string, string>>;
}

type AppOrgPermissionRegistry = Map<
    string,
    { app: string; definitions: readonly AppOrgPermissionDefinition[] }
>;

const orgRegistry = ((globalThis as Record<symbol, unknown>)[
    Symbol.for("polaris.org-permissions.apps")
] ??= new Map()) as AppOrgPermissionRegistry;

const CORE_ORG_PERMISSIONS: ReadonlySet<string> = new Set(ORG_PERMISSIONS);
const APP_ORG_KEY = /^[a-z][a-z0-9-]{0,47}(\.[a-z][a-zA-Z0-9-]{0,47}){1,3}$/;

/** Whether `key` could be an app's organization permission: shaped like one and none of Polaris's. */
export function isAppOrgPermissionKey(key: string): boolean {
    return APP_ORG_KEY.test(key) && !CORE_ORG_PERMISSIONS.has(key);
}

/** Register (or replace) the organization permissions an app declares; a core
 *  one, a malformed one or another app's is ignored. */
export function registerAppOrgPermissions(
    app: string,
    definitions: readonly AppOrgPermissionDefinition[]
): void {
    const taken = new Set(
        [...orgRegistry.values()]
            .filter((entry) => entry.app !== app)
            .flatMap((entry) => entry.definitions.map((one) => one.key))
    );
    const kept = definitions.filter(
        (definition) =>
            isAppOrgPermissionKey(definition.key) &&
            !taken.has(definition.key) &&
            typeof definition.label["en-US"] === "string"
    );
    if (kept.length === 0) orgRegistry.delete(app);
    else orgRegistry.set(app, { app, definitions: kept });
}

/** Forget every app's organization permissions except those of `keep`. */
export function retainAppOrgPermissions(keep: Iterable<string>): void {
    const kept = new Set(keep);
    for (const app of [...orgRegistry.keys()]) if (!kept.has(app)) orgRegistry.delete(app);
}

/** Every organization permission the installed apps registered, with the app each came from. */
export function appOrgPermissions(): (AppOrgPermissionDefinition & { readonly app: string })[] {
    return [...orgRegistry.values()].flatMap((entry) =>
        entry.definitions.map((definition) => ({ ...definition, app: entry.app }))
    );
}

/** Every organization permission this Polaris knows: its own, then those the apps registered. */
export function knownOrgPermissions(): OrgPermission[] {
    return [...ORG_PERMISSIONS, ...appOrgPermissions().map((definition) => definition.key)];
}

/** Every app some organization permission arrives with, each once. */
export const ORG_PERMISSION_APPS: readonly string[] = [
    ...new Set(Object.values(ORG_PERMISSION_META).flatMap((meta) => (meta.app ? [meta.app] : [])))
];

/** The organization permissions a role editor lists, given the installed apps.
 *  A grant of an uninstalled app's permission is kept, only not listed. */
export function listedOrgPermissions(installed: Iterable<string>): OrgPermission[] {
    const present = new Set(installed);
    const own = ORG_PERMISSIONS.filter((permission) => {
        const app = ORG_PERMISSION_META[permission].app;
        return !app || present.has(app);
    });
    return [
        ...own,
        ...appOrgPermissions()
            .filter((definition) => present.has(definition.app))
            .map((definition) => definition.key)
    ];
}

/**
 * The roles every organization starts with.
 *
 * They exist because a brand-new organization has to be usable before anybody
 * opens the roles screen, and they are seeded rather than hardcoded so an
 * organization that wants "Member" to reach its spaces can simply say so. What
 * cannot be edited is `admin` - it holds the wildcard, so editing it could only
 * ever narrow the one role that exists to be unrestricted - and neither can be
 * deleted, because a membership row may still name it.
 */
export const ORG_SYSTEM_ROLES: Readonly<
    Record<
        string,
        {
            name: string;
            description: string;
            permissions: readonly GrantedOrgPermission[];
            /** Holds nothing implicitly - not even `org.read`. See `OrgRole.restricted`. */
            restricted?: boolean;
        }
    >
> = {
    admin: {
        name: "Admin",
        description: "Runs the roster, the teams, the work and the settings.",
        permissions: [ALL_ORG_PERMISSIONS]
    },
    member: {
        name: "Member",
        description: "Sees the organization and reaches whatever their teams reach.",
        permissions: ["org.read"]
    },
    // The organization's guest role: least privilege as a starting point.
    // Somebody holding this is on the roster for whoever runs it and reaches
    // exactly what is granted to them - a team, a project, a space, one machine -
    // and nothing because of where they belong. The slug stays `restricted` so
    // every membership that already names it keeps exactly what it had.
    restricted: {
        name: "Guest",
        description:
            "Reaches only what is granted to them. Does not see the roster, the files or internal work.",
        permissions: [],
        restricted: true
    }
};

/** The seeded slugs, in the order a picker should offer them. */
export const ORG_SYSTEM_ROLE_SLUGS: readonly string[] = Object.keys(ORG_SYSTEM_ROLES);

/** The role whose grants are fixed, for the reason above. */
export const UNEDITABLE_ORG_ROLE = "admin";

/** The role somebody falls to when the one they held is deleted, and what a new
 *  membership takes unless the person adding them says otherwise. */
export const DEFAULT_ORG_ROLE = "member";

/** The seeded role that holds nothing. Named so an organization's settings can
 *  offer it as the default for invitations; what it means is read from the role
 *  row's own `restricted`, never from this slug. */
export const RESTRICTED_ORG_ROLE = "restricted";

/** Role names are typed by hand and read back in a roster, a picker and an audit
 *  entry, so they stay short. */
export const ORG_ROLE_NAME_MAX = 32;

/** A role's handle within its organization. Shorter than an organization handle
 *  on purpose: "qa" and "ops" are the names people actually use. */
export const orgRoleSlugField = z
    .string()
    .trim()
    .toLowerCase()
    .min(2, "At least 2 characters")
    .max(30, "At most 30 characters")
    .regex(/^[a-z0-9-]+$/, "Use letters, numbers or -")
    .refine(
        (value) => !value.startsWith("-") && !value.endsWith("-"),
        "Cannot start or end with -"
    );

/**
 * Whether a set of grants carries a permission. The wildcard answers yes to
 * everything, which is what makes a permission added in a later version reach the
 * admin role without a migration.
 */
export function hasOrgPermission(granted: readonly string[], permission: OrgPermission): boolean {
    return granted.includes(ALL_ORG_PERMISSIONS) || granted.includes(permission);
}

// ---------------------------------------------------------------------------
// Per-member overrides
// ---------------------------------------------------------------------------

/** What one override says: switch a permission on for this member, or off. */
export const ORG_OVERRIDE_EFFECTS = ["allow", "deny"] as const;

export type OrgOverrideEffect = (typeof ORG_OVERRIDE_EFFECTS)[number];

/** One override as it is stored and read back. */
export interface OrgPermissionOverride {
    readonly permission: string;
    readonly effect: OrgOverrideEffect;
}

/**
 * One override as it is written: a permission key and allow, deny, or `inherit`
 * to drop the override and follow the role again. Neither `org.read` (it comes
 * with every role but the guest one and is not a box anywhere) nor the wildcard
 * can be overridden, and a key must be core's or shaped like an app's.
 */
export const orgOverrideSchema = z.object({
    permission: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .refine(
            (key) =>
                key !== "org.read" &&
                key !== ALL_ORG_PERMISSIONS &&
                ((ORG_PERMISSIONS as readonly string[]).includes(key) ||
                    isAppOrgPermissionKey(key)),
            "Unknown permission"
        ),
    effect: z.enum(["inherit", ...ORG_OVERRIDE_EFFECTS])
});

/**
 * What a member holds: their role's grants with their own overrides on top. An
 * allow adds a permission, a deny takes it away and wins over the role, the
 * wildcard included - a denied member of the admin role holds every permission
 * this Polaris knows (`known`) except the denied ones, since a wildcard cannot
 * carry an exception. With no override the role's grants come back untouched.
 * Never adds `org.read` and never removes it.
 */
export function applyOrgOverrides(
    granted: readonly string[],
    overrides: readonly OrgPermissionOverride[],
    known: readonly string[]
): string[] {
    const usable = overrides.filter(
        (one) => one.permission !== "org.read" && one.permission !== ALL_ORG_PERMISSIONS
    );
    if (usable.length === 0) return [...granted];
    const denied = new Set(
        usable.filter((one) => one.effect === "deny").map((one) => one.permission)
    );
    const base = granted.includes(ALL_ORG_PERMISSIONS)
        ? denied.size === 0
            ? [...granted]
            : [...new Set([...known, ...granted.filter((one) => one !== ALL_ORG_PERMISSIONS)])]
        : [...granted];
    const allowed = usable.filter((one) => one.effect === "allow").map((one) => one.permission);
    return [...new Set([...base, ...allowed])].filter((one) => !denied.has(one));
}

/** A role as it is written. The wildcard is absent from the input on purpose:
 *  only the seeded admin holds it, so nobody can mint a second unrestricted role
 *  and then be surprised by what a future version put inside it. */
export const orgRoleSchema = z.object({
    name: z
        .string()
        .trim()
        .min(1, "Enter a name")
        .max(ORG_ROLE_NAME_MAX, `At most ${ORG_ROLE_NAME_MAX} characters`),
    slug: orgRoleSlugField,
    description: z.string().trim().max(200).default(""),
    // Polaris's own, or one shaped like an app's: a role keeps an app's grant
    // while that app is away, so saving it must not refuse or drop it.
    permissions: z
        .array(
            z
                .string()
                .refine(
                    (key) => CORE_ORG_PERMISSIONS.has(key) || isAppOrgPermissionKey(key),
                    "Unknown permission"
                )
        )
        .max(256)
        .default([])
});

export type OrgRoleInput = z.infer<typeof orgRoleSchema>;

/** What somebody may do inside one team. A maintainer runs that team's roster
 *  without administering the organization around it. */
export const TEAM_ROLES = ["member", "maintainer"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

export const TEAM_ROLE_LABELS: Record<TeamRole, string> = {
    member: "Member",
    maintainer: "Maintainer"
};

export const TEAM_ROLE_HINTS: Record<TeamRole, string> = {
    member: "Reaches everything the team has been granted.",
    maintainer: "The same, plus adding and removing the team's own people."
};

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export const organizationSchema = z.object({
    name: z
        .string()
        .trim()
        .min(1, "Enter a name")
        .max(ORG_NAME_MAX, `At most ${ORG_NAME_MAX} characters`),
    slug: orgSlugField,
    description: z.string().trim().max(500).default("")
});

export type OrganizationInput = z.infer<typeof organizationSchema>;

/** Renaming never moves the handle: links, and anything anybody wrote down,
 *  keep working. Changing a handle is its own deliberate action. */
export const organizationProfileSchema = organizationSchema.omit({ slug: true });

export type OrganizationProfileInput = z.infer<typeof organizationProfileSchema>;

export const teamSchema = z.object({
    name: z
        .string()
        .trim()
        .min(1, "Enter a name")
        .max(ORG_NAME_MAX, `At most ${ORG_NAME_MAX} characters`),
    slug: orgSlugField,
    description: z.string().trim().max(500).default("")
});

export type TeamInput = z.infer<typeof teamSchema>;

/**
 * Asking somebody to join: an account's handle or email, or the email of
 * somebody with no account yet, and the role they would take.
 *
 * The identifier is lowercased here so the lookup, the refusal and the invite
 * that may be emailed all see the same address.
 */
export const orgInviteSchema = z.object({
    identifier: z.string().trim().toLowerCase().min(1, "Enter an email or a username").max(254),
    role: orgRoleSlugField
});

export type OrgInviteInput = z.infer<typeof orgInviteSchema>;

/** The fewest characters the invite field looks people up by: one letter is a
 *  page of the directory, not a search. */
export const ORG_INVITE_SEARCH_MIN = 2;
/** The most people one invite lookup suggests. */
export const ORG_INVITE_SEARCH_LIMIT = 8;

/** What the invite field sends while somebody types. Normalized like the
 *  invitation itself, so the suggestion and the invite read the same text. */
export const orgInviteSearchSchema = z.object({
    query: z.string().trim().min(ORG_INVITE_SEARCH_MIN).max(254)
});

/** Whether an identifier is written as an address rather than a handle. The
 *  handle alphabet has no `@`, so the two cannot be mistaken for each other. */
export function isEmailIdentifier(identifier: string): boolean {
    return z.string().email().safeParse(identifier).success;
}

// ---------------------------------------------------------------------------
// Instance policy
// ---------------------------------------------------------------------------

/**
 * Who may create an organization on this instance.
 *
 * `off` is the setting for a deployment that is one household or one team: the
 * whole feature disappears rather than sitting in the navigation doing nothing.
 * Turning it off never deletes anything - organizations that already exist stay
 * reachable and administrable, they just cannot be joined by new ones being
 * made.
 */
export const ORG_CREATION_MODES = ["everyone", "admins", "off"] as const;
export type OrgCreationMode = (typeof ORG_CREATION_MODES)[number];

export const ORG_CREATION_LABELS: Record<OrgCreationMode, string> = {
    everyone: "Anyone with an account",
    admins: "Administrators only",
    off: "Nobody"
};

export const ORG_CREATION_HINTS: Record<OrgCreationMode, string> = {
    everyone: "Everybody signed in can start an organization.",
    admins: "Only administrators can, and they add people to it.",
    off: "Organizations already here keep working; no new ones are made."
};

/** A cap of zero means no cap. Written this way because the field is a number
 *  input, and an empty one has to mean "unlimited" rather than "none allowed". */
const limitField = z.coerce.number().int().min(0).max(100_000).default(0);

/**
 * Who may invite somebody with no account yet from an organization's People
 * screen.
 *
 * Such an invitation makes an account on this Polaris, which is otherwise
 * something only an administrator does - so it is theirs by default, and
 * handing it to whoever runs an organization's people is a choice an
 * administrator makes. Somebody who already has an account can always be
 * invited; this is only about making new ones.
 */
export const ORG_NEW_PEOPLE_MODES = ["admins", "managers", "off"] as const;
export type OrgNewPeopleMode = (typeof ORG_NEW_PEOPLE_MODES)[number];

export const ORG_NEW_PEOPLE_LABELS: Record<OrgNewPeopleMode, string> = {
    admins: "Administrators only",
    managers: "Anyone who manages an organization's people",
    off: "Nobody"
};

export const ORG_NEW_PEOPLE_HINTS: Record<OrgNewPeopleMode, string> = {
    admins: "Administrators can invite by email from any organization. Everybody else invites people who already have an account.",
    managers:
        "The invitation creates their account when they accept it, so this lets organizations bring in new people.",
    off: "Organizations only invite people who already have an account."
};

/** How many invitations one person may send from one organization in an hour,
 *  before it is turned down. Twenty is a busy onboarding afternoon and far short
 *  of what somebody using an organization to send mail to strangers would want. */
export const ORG_INVITES_PER_HOUR_DEFAULT = 20;

export const organizationPolicySchema = z.object({
    creation: z.enum(ORG_CREATION_MODES).default("everyone"),
    /** How many organizations one account may own. Being a member of somebody
     *  else's never counts against this. */
    maxPerUser: limitField,
    /** Roster size, counting the owner. */
    maxMembers: limitField,
    maxTeams: limitField,
    newPeople: z.enum(ORG_NEW_PEOPLE_MODES).default("admins"),
    /** Per person, per organization, per hour. Zero is no limit. */
    invitesPerHour: z.coerce.number().int().min(0).max(10_000).default(ORG_INVITES_PER_HOUR_DEFAULT)
});

export type OrganizationPolicy = z.infer<typeof organizationPolicySchema>;

/** What an instance does before anybody has said otherwise: organizations are
 *  available and uncapped, which is what somebody enabling teams expects, and
 *  every limit is one setting away. */
export const ORGANIZATION_POLICY_DEFAULTS: OrganizationPolicy = organizationPolicySchema.parse({});

/** True when this cap allows one more. A cap of zero is no cap. */
export function withinLimit(limit: number, current: number): boolean {
    return limit === 0 || current < limit;
}
