/**
 * The ChatGPT plan login, kept usable.
 *
 * One answer to "what may spend this person's plan right now" for chat, the
 * model listing, the providers screen and a Code session's boot: the stored
 * `auth.json`, renewed first when its access token is about to end.
 *
 * - One renewal per row at a time in this process (`coalescer`, as OpenCode's
 *   providers do), and the rotated login is written with a compare-and-swap on
 *   the stored ciphertext, so a second process cannot overwrite a newer login.
 * - The refresh token is single use. A refusal as `refresh_token_reused` may
 *   mean another writer rotated it: the row is read again first (OpenClaw's
 *   locked-path retry), and only a login that is still the one refused is
 *   flagged as needing a new sign-in.
 * - A Code session's own Codex renews its copy of the file inside its
 *   container and that rotation is not copied back. Sessions therefore boot
 *   with at least a day left (`PLAN_SESSION_MARGIN_MS`), so they do not renew
 *   during a normal run.
 *
 * Server-only.
 */

import {
    flagSigninExpired,
    rewriteSigninSecret,
    signinRowFor,
    signinRowsFor,
    type SigninRow
} from "@/lib/agents/model-keys";
import { loginRequest, type LoginRequest } from "@/lib/agents/provider-login-http";
import {
    PLAN_REFRESH_MARGIN_MS,
    planLapsed,
    planNeedsRefresh,
    readPlanFile,
    renewPlanFile
} from "@/lib/agents/chatgpt-plan-refresh";
import { jwtClaims } from "@/lib/agents/signin-direct";
import { coalescer } from "@/lib/coalesce";

export const CHATGPT_PLAN_ENV = "CODEX_CHATGPT_AUTH";

export type PlanAccess =
    /** No plan is connected. */
    | { readonly state: "none" }
    /** Something is stored that is not a login. */
    | { readonly state: "signed-out" }
    /** The issuer refused the login for good: the person signs in again. */
    | { readonly state: "expired" }
    /** A renewal was needed and could not reach the issuer. */
    | { readonly state: "unreachable" }
    | { readonly state: "ready"; readonly stored: string };

export interface PlanAccessOptions {
    readonly request?: LoginRequest;
    readonly now?: number;
    /** How close to its end a token is renewed. */
    readonly margin?: number;
    /** The sign-in row to spend. Absent: the first by priority. */
    readonly account?: string;
}

/** One stored ChatGPT sign-in, which is its own account. */
export interface PlanAccount {
    /** The sign-in row's id. */
    readonly id: string;
    /** The name the person gave it. */
    readonly name: string;
    /** `chatgpt_plan_type` of the login's own claims ("go", "team", ...), when it says. */
    readonly planType: string | null;
    /** "ChatGPT Team - name": what the pickers call the account. */
    readonly label: string;
}

/** The plan the login is on, from the `https://api.openai.com/auth` claim of its id token (the access token's when that has none). Pure. */
export function planTypeOf(stored: string): string | null {
    const file = readPlanFile(stored);
    if (!file) return null;
    const tokens = file.tokens as { id_token?: unknown; access_token: string };
    for (const token of [tokens.id_token, tokens.access_token]) {
        if (typeof token !== "string") continue;
        const auth = jwtClaims(token)["https://api.openai.com/auth"];
        const type = auth && typeof auth === "object" ? (auth as Record<string, unknown>).chatgpt_plan_type : null;
        if (typeof type === "string" && type.trim() !== "") return type.trim().toLowerCase();
    }
    return null;
}

/** "ChatGPT Team - ChatGPT-plan", or "ChatGPT - name" when the login names no plan. Pure. */
export function planAccountLabel(name: string, planType: string | null): string {
    const type = planType ? planType.replace(/[_-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()) : "";
    const head = type ? `ChatGPT ${type}` : "ChatGPT";
    return name.trim() ? `${head} - ${name.trim()}` : head;
}

/** Every ChatGPT sign-in this person may spend, best first. */
export async function planAccounts(userId: string): Promise<PlanAccount[]> {
    const rows = await signinRowsFor(userId, CHATGPT_PLAN_ENV);
    return rows.map((row) => {
        const planType = planTypeOf(row.secret);
        return { id: row.id, name: row.name, planType, label: planAccountLabel(row.name, planType) };
    });
}

const inFlight = coalescer<PlanAccess>();

/** Reads the same sign-in row again, for a login another writer rotated. */
type Reread = () => Promise<SigninRow | null>;

/** The login another writer stored since `row` was read, when it is a newer one that works. */
async function newerThan(reread: Reread, row: SigninRow, now: number): Promise<string | null> {
    const latest = await reread();
    if (!latest || latest.id !== row.id || latest.secret === row.secret) return null;
    const file = readPlanFile(latest.secret);
    return file && !planLapsed(file, now) ? latest.secret : null;
}

async function settle(reread: Reread, row: SigninRow, request: LoginRequest, now: number): Promise<PlanAccess> {
    const used = readPlanFile(row.secret);
    if (!used) return { state: "signed-out" };
    const outcome = await renewPlanFile(row.secret, request, now);
    if (outcome.kind === "renewed") {
        if (await rewriteSigninSecret(row, outcome.stored)) return { state: "ready", stored: outcome.stored };
        // Somebody wrote the row between the read and now: theirs is the newer login.
        return { state: "ready", stored: (await newerThan(reread, row, now)) ?? outcome.stored };
    }
    if (outcome.kind === "transient") {
        return planLapsed(used, now) ? { state: "unreachable" } : { state: "ready", stored: row.secret };
    }
    // The refusal may be a rotation by another writer: look again before giving up.
    const newer = await newerThan(reread, row, now);
    if (newer) return { state: "ready", stored: newer };
    await flagSigninExpired(row.id);
    return { state: "expired" };
}

/**
 * The plan login a request may spend, renewed when it ends within `margin`.
 * A login already flagged as expired answers without any network call until
 * the person signs in again (which clears the flag).
 */
export async function planAccess(userId: string, options: PlanAccessOptions = {}): Promise<PlanAccess> {
    const row = await signinRowFor(userId, CHATGPT_PLAN_ENV, options.account);
    if (!row) return { state: "none" };
    return planAccessForRow(row, () => signinRowFor(userId, CHATGPT_PLAN_ENV, row.id), options);
}

/** `planAccess` for a row already read, whoever owns it. */
export async function planAccessForRow(
    row: SigninRow,
    reread: () => Promise<SigninRow | null>,
    options: Omit<PlanAccessOptions, "account"> = {}
): Promise<PlanAccess> {
    const request = options.request ?? loginRequest;
    const now = options.now ?? Date.now();
    const margin = options.margin ?? PLAN_REFRESH_MARGIN_MS;
    const file = readPlanFile(row.secret);
    if (!file) return { state: "signed-out" };
    if (row.expired) return { state: "expired" };
    if (!planNeedsRefresh(file, now, margin)) return { state: "ready", stored: row.secret };
    return inFlight.run(row.id, () => settle(reread, row, request, now));
}

/** The plan login was refused by ChatGPT itself with a fresh token: flag it. */
export async function markPlanExpired(userId: string, account?: string): Promise<void> {
    const row = await signinRowFor(userId, CHATGPT_PLAN_ENV, account);
    if (row) await flagSigninExpired(row.id);
}
