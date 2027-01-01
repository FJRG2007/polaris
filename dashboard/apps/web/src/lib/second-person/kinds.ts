/**
 * What a second administrator can be asked to approve, and the shapes both the
 * server and the screen read. No server code here.
 */

import { z } from "zod";

export const HELD_KINDS = [
    "security.sign-in",
    "security.profile",
    "security.sessions",
    "security.auto-update",
    "security.fixes",
    "security.second-person",
    "user.promote",
    "user.demote",
    "user.delete"
] as const;

export type HeldKind = (typeof HELD_KINDS)[number];

export const isHeldKind = (value: string): value is HeldKind =>
    (HELD_KINDS as readonly string[]).includes(value);

/** Message keys cannot hold a dot. */
export const KIND_KEYS = {
    "security.sign-in": "signIn",
    "security.profile": "profile",
    "security.sessions": "sessions",
    "security.auto-update": "autoUpdate",
    "security.fixes": "fixes",
    "security.second-person": "secondPerson",
    "user.promote": "promote",
    "user.demote": "demote",
    "user.delete": "delete"
} as const satisfies Record<HeldKind, string>;

export const HELD_STATUSES = [
    "pending",
    "approved",
    "rejected",
    "withdrawn",
    "outdated",
    "failed",
    "expired"
] as const;

export type HeldStatus = (typeof HELD_STATUSES)[number];

/** How long a request waits before it expires. */
export const HELD_HOURS = [24, 72, 168] as const;

export const secondPersonSchema = z.object({
    enabled: z.boolean(),
    hours: z.union([z.literal(24), z.literal(72), z.literal(168)])
});

export type SecondPersonSettings = z.infer<typeof secondPersonSchema>;

export const SECOND_PERSON_DEFAULTS: SecondPersonSettings = { enabled: false, hours: 24 };

/** One value a held change moves: as stored, to be worded by the screen. */
export interface HeldDetail {
    field: string;
    from: unknown;
    to: unknown;
}

export interface HeldChangeView {
    id: string;
    kind: HeldKind;
    status: HeldStatus;
    /** The account it is about, when it is about one. */
    target: string | null;
    details: HeldDetail[];
    requestedBy: string;
    /** Whether the reader asked for it, so they can withdraw it and not approve it. */
    own: boolean;
    decidedBy: string | null;
    createdAt: string;
    expiresAt: string;
    decidedAt: string | null;
    /** Why an approved change did not go through. */
    error: string | null;
}

export interface SecondPersonState {
    settings: SecondPersonSettings;
    /** Administrators besides the reader who could approve something now. */
    approvers: number;
    changes: HeldChangeView[];
}

/** What a gated action answers while its change waits for somebody else. */
export interface HeldAnswer {
    error: string;
    held: true;
}

/**
 * The top-level values two records differ in. Pure.
 *
 * Every differing field is named, unknown ones included: an approver who is not
 * shown a change cannot be said to have approved it.
 */
export function differences(
    before: Record<string, unknown>,
    after: Record<string, unknown>
): HeldDetail[] {
    const same = (a: unknown, b: unknown) => stable(a ?? null) === stable(b ?? null);
    return Object.keys(after)
        .filter((field) => !same(before[field], after[field]))
        .map((field) => ({ field, from: before[field] ?? null, to: after[field] ?? null }));
}

/** JSON with its keys in order, so two equal records compare equal. Pure. */
export function stable(value: unknown): string {
    return JSON.stringify(value, (_key, inner: unknown) =>
        inner && typeof inner === "object" && !Array.isArray(inner)
            ? Object.fromEntries(
                  Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              )
            : inner
    );
}
