/**
 * Whether a credential kept in a variable still works, and until when.
 *
 * Only a value whose own shape names who issued it is sent anywhere, and only to
 * that issuer: a key that merely looks like one (a bare `sk-...`, which half a
 * dozen providers use) is left alone rather than handed to the wrong company. A
 * certificate and a signed token carry their own expiry and are read here.
 * Every request is a read that changes nothing on the account.
 */

import { X509Certificate } from "node:crypto";
import { configuredRequest } from "@/lib/safe-fetch";

export type VariableCheckStatus =
    /** The issuer accepted it, or it is still within its dates. */
    | "works"
    /** Accepted, but not allowed to do what was asked: a restricted key. */
    | "limited"
    | "refused"
    | "expired"
    /** The issuer did not answer, so nothing is known. */
    | "unanswered"
    /** Not something Polaris can check. */
    | "unknown";

export interface VariableCheck {
    readonly status: VariableCheckStatus;
    /** Who issued it, by name; null for a certificate or token read here. */
    readonly issuer: string | null;
    /** `YYYY-MM-DD`, when it says. */
    readonly expires: string | null;
}

interface Issuer {
    readonly name: string;
    readonly matches: RegExp;
    readonly url: (value: string) => string;
    readonly headers?: (value: string) => Record<string, string>;
    /** Reads an answer that a status code alone does not settle. */
    readonly read?: (status: number, body: Record<string, unknown>) => VariableCheckStatus | null;
}

const bearer = (value: string): Record<string, string> => ({ authorization: `Bearer ${value}` });

const ISSUERS: readonly Issuer[] = [
    {
        name: "Stripe",
        matches: /^(sk|rk)_(live|test)_[A-Za-z0-9]{16,}$/,
        url: () => "https://api.stripe.com/v1/balance"
    },
    {
        name: "Anthropic",
        matches: /^sk-ant-api[\w-]{20,}$/,
        url: () => "https://api.anthropic.com/v1/models?limit=1",
        headers: (value) => ({ "x-api-key": value, "anthropic-version": "2023-06-01" })
    },
    {
        name: "OpenRouter",
        matches: /^sk-or-v1-[A-Za-z0-9]{20,}$/,
        url: () => "https://openrouter.ai/api/v1/key"
    },
    {
        name: "OpenAI",
        matches: /^sk-(proj|svcacct)-[\w-]{20,}$/,
        url: () => "https://api.openai.com/v1/models"
    },
    {
        name: "GitHub",
        matches: /^(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,})$/,
        url: () => "https://api.github.com/rate_limit",
        headers: (value) => ({ ...bearer(value), "user-agent": "polaris" })
    },
    {
        name: "Slack",
        matches: /^xox[bp]-[\w-]{20,}$/,
        url: () => "https://slack.com/api/auth.test",
        read: (_status, body) => {
            if (body.ok === true) return "works";
            const why = String(body.error ?? "");
            if (/expired/.test(why)) return "expired";
            return /invalid_auth|not_authed|revoked|inactive/.test(why) ? "refused" : null;
        }
    },
    {
        name: "SendGrid",
        matches: /^SG\.[\w-]{16,}\.[\w-]{30,}$/,
        url: () => "https://api.sendgrid.com/v3/scopes"
    },
    {
        name: "Resend",
        matches: /^re_[A-Za-z0-9_]{16,}$/,
        url: () => "https://api.resend.com/domains",
        // A key that may only send is turned away here with the same status as a
        // wrong one, told apart by its words.
        read: (status, body) =>
            status < 400 || status >= 500 || status === 429
                ? null
                : /restricted/i.test(`${String(body.name)} ${String(body.message)}`)
                  ? "limited"
                  : "refused"
    },
    {
        name: "Hugging Face",
        matches: /^hf_[A-Za-z0-9]{20,}$/,
        url: () => "https://huggingface.co/api/whoami-v2"
    },
    {
        name: "npm",
        matches: /^npm_[A-Za-z0-9]{30,}$/,
        url: () => "https://registry.npmjs.org/-/whoami"
    },
    {
        name: "DigitalOcean",
        matches: /^do[op]_v1_[a-f0-9]{60,}$/,
        url: () => "https://api.digitalocean.com/v2/account"
    },
    {
        name: "Telegram",
        matches: /^\d{6,12}:[\w-]{35}$/,
        url: (value) => `https://api.telegram.org/bot${value}/getMe`,
        headers: () => ({}),
        read: (status) => (status === 404 ? "refused" : null)
    }
];

/** What each answer means unless the issuer says otherwise. */
function statusOf(status: number): VariableCheckStatus {
    if (status >= 200 && status < 300) return "works";
    if (status === 401) return "refused";
    if (status === 403) return "limited";
    return "unanswered";
}

const UNKNOWN: VariableCheck = { status: "unknown", issuer: null, expires: null };
const day = (at: Date): string => at.toISOString().slice(0, 10);

/** A certificate or a signed token, whose expiry is written in it. */
function readHere(value: string, now: Date): VariableCheck | null {
    let until: Date | null = null;
    if (value.includes("-----BEGIN CERTIFICATE-----")) {
        try {
            until = new Date(new X509Certificate(value).validTo);
        } catch {
            return null;
        }
    } else {
        const claims = /^eyJ[\w-]+\.(eyJ[\w-]+)\.[\w-]*$/.exec(value)?.[1];
        if (!claims) return null;
        try {
            const { exp } = JSON.parse(Buffer.from(claims, "base64url").toString("utf8")) as {
                exp?: unknown;
            };
            if (typeof exp === "number") until = new Date(exp * 1000);
        } catch {
            return null;
        }
    }
    if (!until || Number.isNaN(until.getTime())) return null;
    return { status: until <= now ? "expired" : "works", issuer: null, expires: day(until) };
}

/** Check one value. Never throws, and never repeats the value in what it says. */
export async function checkVariableValue(raw: string, now = new Date()): Promise<VariableCheck> {
    const value = raw.trim();
    const read = readHere(value.replaceAll("\\n", "\n"), now);
    if (read) return read;
    const issuer = ISSUERS.find((one) => one.matches.test(value));
    if (!issuer) return UNKNOWN;
    try {
        const answer = await configuredRequest(
            issuer.url(value),
            {
                method: "GET",
                headers: { accept: "application/json", ...(issuer.headers ?? bearer)(value) },
                timeoutMs: 10_000
            },
            { allowPrivate: false }
        );
        let status = statusOf(answer.status);
        if (issuer.read) {
            const body = (await answer.json().catch(() => null)) as unknown;
            const known = issuer.read(
                answer.status,
                body && typeof body === "object" ? (body as Record<string, unknown>) : {}
            );
            // An answer in a shape the issuer never sends proves nothing.
            status = known ?? (issuer.name === "Slack" ? "unanswered" : status);
        } else {
            await answer.body?.cancel().catch(() => undefined);
        }
        // GitHub names the day in a header, and sends none for a token without one.
        const expires = answer.headers.get("github-authentication-token-expiration");
        return {
            status,
            issuer: issuer.name,
            expires: /^\d{4}-\d{2}-\d{2}/.exec(expires ?? "")?.[0] ?? null
        };
    } catch {
        // The error may carry the address, and one issuer's holds the token.
        return { status: "unanswered", issuer: issuer.name, expires: null };
    }
}
