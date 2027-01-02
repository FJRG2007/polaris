/**
 * What happens to a visitor who still owes a route its password.
 *
 * `evaluate` only says that one is owed. This looks at what the request presented -
 * the attempt the password page sends, or the `user:password` a program carries in the
 * address - and checks it. The check is slow on purpose, so it is the one thing here
 * that can be used against the guard: wrong ones are counted per address and host, only
 * so many run at once, and a program sending the right one on every call is checked once.
 */

import { sendRedirect } from "./redirect.js";
import type { ServerResponse } from "node:http";
import { createHmac, randomBytes } from "node:crypto";
import { verifyLinkPassword } from "@polaris/core/link-password";
import { GUARD_ANSWER_HEADER } from "@polaris/core/instance-fallback";
import {
    EDGE_PASSWORD_COOKIE,
    EDGE_PASSWORD_TTL_SECONDS,
    EDGE_RESERVE_COOKIE
} from "@polaris/core/waf";
import {
    PASSWORD_ANSWER,
    passwordPage,
    SERVICE_PASSWORD_MAX,
    type GuardPassword
} from "@polaris/core";
import {
    clientIp,
    evaluate,
    passwordCookie,
    type GuardConfig,
    type GuardDecision,
    type GuardRequest
} from "./authz.js";

/** Wrong ones an address may give one host before it has to wait. */
export const PASSWORD_TRIES = 10;
const TRIES_SECONDS = 10 * 60;
const TRACKED_MAX = 20_000;
/** Checks at once. Each holds 16 MB while it runs. */
const RUNNING_MAX = 8;
const KNOWN_SECONDS = 5 * 60;
const KNOWN_MAX = 1000;

const tries = new Map<string, { count: number; until: number }>();
const known = new Map<string, number>();
const seal = randomBytes(32);
let running = 0;

/** Forget everything, for the tests. */
export function resetPasswordGate(): void {
    tries.clear();
    known.clear();
}

function keep<T>(map: Map<string, T>, key: string, value: T, max: number): void {
    map.delete(key);
    if (map.size >= max) {
        const oldest = map.keys().next();
        if (!oldest.done) map.delete(oldest.value);
    }
    map.set(key, value);
}

/** The password in an `Authorization: Basic` header; whatever name is with it. */
export function presentedPassword(authorization: string | undefined): string | null {
    const encoded = /^basic +([A-Za-z0-9+/]+=*)$/i.exec(authorization ?? "")?.[1];
    if (!encoded || encoded.length > 2048) return null;
    const pair = Buffer.from(encoded, "base64").toString("utf8");
    const password = pair.slice(pair.indexOf(":") + 1);
    return pair.includes(":") && password.length > 0 && password.length <= SERVICE_PASSWORD_MAX
        ? password
        : null;
}

type Verdict = "right" | "wrong" | "limited";

async function check(
    given: string,
    password: GuardPassword,
    who: string,
    now: number
): Promise<Verdict> {
    // Counted first, so an address that has used up its tries learns nothing more.
    const spent = tries.get(who);
    if (spent && spent.until <= now) tries.delete(who);
    else if (spent && spent.count >= PASSWORD_TRIES) return "limited";
    const fingerprint = createHmac("sha256", seal)
        .update(`${password.hash}:${given}`)
        .digest("base64");
    if ((known.get(fingerprint) ?? 0) > now) return "right";
    if (running >= RUNNING_MAX) return "limited";
    // Held against the address before the answer is known, so many sent at once are
    // still only so many.
    const entry = tries.get(who) ?? { count: 0, until: now + TRIES_SECONDS };
    entry.count += 1;
    keep(tries, who, entry, TRACKED_MAX);
    running += 1;
    try {
        if (!(await verifyLinkPassword(given, password.hash))) return "wrong";
        entry.count -= 1;
        keep(known, fingerprint, now + KNOWN_SECONDS, KNOWN_MAX);
        return "right";
    } finally {
        running -= 1;
    }
}

export interface PasswordAttempt {
    readonly authorization?: string;
    /** Sent by the password page, which wants the cookie rather than the app. */
    readonly fromPage: boolean;
}

export type GateOutcome =
    | { readonly kind: "decision"; readonly decision: Exclude<GuardDecision, { status: 401 }> }
    | { readonly kind: "cookie"; readonly setCookie: string }
    | { readonly kind: "ask"; readonly refused?: "wrong" | "limited"; readonly fromPage: boolean };

/** Settle a request that owes a password. */
export async function settlePassword(
    req: GuardRequest,
    cfg: GuardConfig,
    password: GuardPassword,
    attempt: PasswordAttempt,
    /** It is the one for while nobody can sign in. */
    reserve = false
): Promise<GateOutcome> {
    const { fromPage } = attempt;
    const given = presentedPassword(attempt.authorization);
    if (given === null) return { kind: "ask", fromPage };
    const who = `${clientIp(req.forwardedFor) ?? ""}|${(req.forwardedHost ?? "").toLowerCase()}`;
    const verdict = await check(given, password, who, cfg.now);
    if (verdict !== "right") return { kind: "ask", refused: verdict, fromPage };
    if (fromPage) {
        const name = reserve ? EDGE_RESERVE_COOKIE : EDGE_PASSWORD_COOKIE;
        const setCookie = passwordCookie(cfg, req, password, EDGE_PASSWORD_TTL_SECONDS, name);
        return { kind: "cookie", setCookie };
    }
    const decision = evaluate(req, { ...cfg, passwordGiven: password.hash });
    return decision.status === 401 ? { kind: "ask", fromPage } : { kind: "decision", decision };
}

/** Write the answer to a visitor who is not getting through on this request. */
export function sendPassword(
    res: ServerResponse,
    outcome: Exclude<GateOutcome, { kind: "decision" }>,
    ctx: {
        readonly host?: string;
        readonly accept?: string;
        readonly acceptLanguage?: string;
        readonly reserve?: boolean;
    }
): void {
    // Any answer Traefik would pass on works; a redirect is the one that is not also
    // read as "let it through".
    if (outcome.kind === "cookie") return sendRedirect(res, "/", outcome.setCookie);
    const status = outcome.refused === "limited" ? 429 : 401;
    const common: Record<string, string> = {
        "cache-control": "no-store",
        [GUARD_ANSWER_HEADER]: PASSWORD_ANSWER,
        "x-content-type-options": "nosniff",
        ...(status === 429 ? { "retry-after": String(TRIES_SECONDS) } : {})
    };
    const document = (ctx.accept ?? "").toLowerCase().includes("text/html") && !outcome.fromPage;
    if (!document) {
        res.writeHead(status, {
            ...common,
            "content-type": "text/plain; charset=utf-8",
            // Not to the page: a browser would answer it with a dialog of its own.
            ...(status === 401 && !outcome.fromPage
                ? { "www-authenticate": 'Basic realm="Password", charset="UTF-8"' }
                : {})
        });
        res.end(status === 429 ? "Too many attempts.\n" : "This site needs a password.\n");
        return;
    }
    const nonce = randomBytes(16).toString("base64");
    res.writeHead(status, {
        ...common,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
    });
    res.end(passwordPage({ ...ctx, nonce }));
}
