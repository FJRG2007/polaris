/**
 * Signing in to the page in a tab with a login from the person's vault, for
 * Polar. The vault is end-to-end encrypted, so this is the only place it can
 * happen: here the logins are open, and the model only ever learns how it ended.
 *
 * What holds, whatever the command says:
 * - The page's origin is read from the browser, never from the command, which
 *   carries no user name, password or address.
 * - Only a top-level https page (or one on this network over http) that the
 *   saved login matches, through the same matcher filling uses.
 * - The person allows it here, in the extension's own window, once or always
 *   for that asker, site and item.
 * - Everything filled is remembered so no page read gives it back.
 * - The answer is a state, a site and, to choose between several, opaque ids
 *   with the item's name and a masked user name.
 */

import type { Hidden } from "@/lib/polar-hidden";
import { baseDomain, hostOf } from "@polaris/core/vault-uris";
import { rankForPage, matchesPage, type SavedUri } from "@/lib/matching";
import type { SignInAsker, SignInReport, SignInNeed } from "@polaris/core/browser-agent";
import { URI_MATCH_NEVER, URI_MATCH_REGEX, URI_MATCH_STARTS_WITH } from "@polaris/core/vault";

/** Under the server's two minutes, so the answer is always the one heard. */
export const SIGN_IN_DEADLINE_MS = 105_000;
/** The most pages one sign-in walks: name, password, code and one more. */
const STEPS_MOST = 4;
export const SIGN_IN_SITES_KEY = "polar.signInSites";
/** "Always" answers kept. */
const GRANTS_MOST = 200;

/** A saved login, as much of it as signing in needs. */
export interface SignInLogin {
    readonly id: string;
    readonly name: string;
    readonly username: string | null;
    readonly email: string | null;
    readonly password: string | null;
    readonly totp: string | null;
    readonly uris: readonly SavedUri[];
    /** The person asks to retype their master password before it is used. */
    readonly reprompt?: boolean;
}

/** What the page shows, as booleans only. */
export interface SignInProbe {
    readonly user: boolean;
    readonly password: boolean;
    readonly code: boolean;
    /** A code that is sent to a phone or an email, which only they have. */
    readonly codeSent: boolean;
    readonly captcha: boolean;
    readonly passkey: boolean;
}

export interface FillValues {
    readonly username: string | null;
    readonly email: string | null;
    readonly password: string | null;
    readonly code: string | null;
}

/** What signing in needs from the worker. */
export interface SignInVault {
    /** Whether the vault is open right now. */
    open(): Promise<boolean>;
    logins(): Promise<readonly SignInLogin[]>;
    /** A site the person shut this extension out of, or one whose page code it
     *  is warning about. */
    refusedPage(url: string): Promise<"blocked-site" | "warning" | null>;
    /** Types into the top page only, and only while it is still at `origin`. */
    fill(
        tab: number,
        values: FillValues,
        origin: string
    ): Promise<{ user?: boolean; pass?: boolean; code?: boolean } | null>;
    probe(tab: number): Promise<SignInProbe | null>;
    code(secret: string): Promise<string | null>;
}

/** An "always" answer: this asker may use this item on this site. */
export interface SignInGrant {
    readonly asker: string;
    readonly origin: string;
    readonly item: string;
    /** The item's and asker's names, for the list it is withdrawn from. */
    readonly label: string;
}

export interface SignInContext {
    readonly vault: SignInVault;
    readonly hidden: Hidden;
    /** The opaque id a choice is named by, both ways. */
    readonly ids: LoginIds;
    readonly grants: {
        list(): Promise<SignInGrant[]>;
        add(grant: SignInGrant): Promise<void>;
    };
    /** Opens the unlock in the extension's window; true once it is open. */
    unlock(site: string, waitMs: number): Promise<boolean>;
    ask(
        question: { site: string; item: string; by: string },
        waitMs: number
    ): Promise<"once" | "always" | "deny" | "unanswered">;
    tabUrl(tab: number): Promise<string | null>;
    /** Waits for what a submit started. */
    settle(tab: number): Promise<void>;
    stopped(): boolean;
    now(): number;
}

/** Opaque ids for saved logins, meaningful only to this worker. */
export class LoginIds {
    private readonly byId = new Map<string, string>();
    private readonly byItem = new Map<string, string>();

    of(item: string): string {
        let id = this.byItem.get(item);
        if (id) return id;
        const bytes = crypto.getRandomValues(new Uint8Array(9));
        id = `l_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
        this.byItem.set(item, id);
        this.byId.set(id, item);
        return id;
    }

    item(id: string): string | null {
        return this.byId.get(id) ?? null;
    }
}

/** Whether a host is this machine or this network, where http is ordinary. */
export function isLocalHost(host: string): boolean {
    const name = host.toLowerCase().replace(/^\[|\]$/g, "");
    if (name === "localhost" || name === "::1") return true;
    if (name.endsWith(".localhost") || name.endsWith(".local")) return true;
    const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name);
    if (!octets) return false;
    const [a, b] = [Number(octets[1]), Number(octets[2])];
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** The page's origin when a password may be typed on it, or null. */
export function signInOrigin(url: string): URL | null {
    try {
        const at = new URL(url);
        if (at.protocol === "https:") return at;
        return at.protocol === "http:" && isLocalHost(at.hostname) ? at : null;
    } catch {
        return null;
    }
}

/** Whether a rule the person wrote (`example.com` or `*.example.com`) covers a host. */
function blockedBy(patterns: readonly string[], host: string): boolean {
    return patterns.some((pattern) => {
        const wide = pattern.startsWith("*.");
        const base = (wide ? pattern.slice(2) : pattern).toLowerCase();
        return host === base || (wide && host.endsWith(`.${base}`));
    });
}

/**
 * The logins that may be typed on this page, closest first: what filling offers,
 * less the strategies that can reach a host nobody saved - a pattern, and a
 * prefix that runs on into another host.
 */
export function loginsFor<T extends SignInLogin>(logins: readonly T[], url: string): T[] {
    const host = hostOf(url) ?? "";
    const safe = logins.map((login) => ({
        ...login,
        uris: login.uris.filter(
            (entry) =>
                entry.match !== URI_MATCH_NEVER &&
                entry.match !== URI_MATCH_REGEX &&
                (entry.match !== URI_MATCH_STARTS_WITH ||
                    baseDomain(hostOf(entry.uri) ?? "") === baseDomain(host))
        )
    }));
    const fits = rankForPage(safe, url).filter((login) => matchesPage(login.uris, url));
    return fits
        .map((login) => logins.find((one) => one.id === login.id)!)
        .filter((login) => login.password);
}

/** A user name as the model may see it: enough to tell two apart, never whole. */
export function maskUser(value: string | null): string {
    if (!value) return "";
    const at = value.indexOf("@");
    const local = at > 0 ? value.slice(0, at) : value;
    const kept = local.length > 3 ? local.slice(0, 2) : local.slice(0, local.length > 1 ? 1 : 0);
    const domain = at > 0 ? `@${value.slice(at + 1)}` : "";
    return `${kept}***${domain}`.slice(0, 80);
}

/** An item's name, with anything secret somebody put in it taken out. */
function shownName(login: SignInLogin): string {
    let name = login.name;
    for (const value of [login.password, login.totp, login.username, login.email]) {
        if (value && value.length >= 3) name = name.split(value).join("***");
    }
    // Any other address in it is somebody's user name too.
    name = name.replace(/[^\s@()<>]+@[^\s@()<>]+/g, (found) => maskUser(found));
    return name.slice(0, 120);
}

/** The one-time secret inside an `otpauth` address, which is a value of its own. */
function secretIn(totp: string | null): string | null {
    return totp ? (/[?&]secret=([^&]+)/i.exec(totp)?.[1] ?? null) : null;
}

export interface SignInRequest {
    readonly tab: number;
    readonly login?: string;
    readonly asker: SignInAsker;
    readonly blocked?: readonly string[];
}

/** Run one sign-in. Every way it ends is a report; nothing in it is a value. */
export async function signIn(
    request: SignInRequest,
    context: SignInContext
): Promise<SignInReport> {
    const { vault, hidden } = context;
    const deadline = context.now() + SIGN_IN_DEADLINE_MS;
    const left = () => Math.max(0, deadline - context.now());

    const first = await context.tabUrl(request.tab);
    const at = first ? signInOrigin(first) : null;
    if (!first || !at) return { state: "refused", reason: "insecure-page" };
    const origin = at.origin;
    const site = at.host.toLowerCase();
    const report = (rest: Omit<SignInReport, "site">): SignInReport => ({ ...rest, site });

    if (blockedBy(request.blocked ?? [], at.hostname.toLowerCase()))
        return report({ state: "refused", reason: "blocked-site" });
    const refused = await vault.refusedPage(first);
    if (refused) return report({ state: "refused", reason: refused });

    if (!(await vault.open())) {
        if (!(await context.unlock(site, Math.min(60_000, left()))) || !(await vault.open()))
            return report({ state: "locked" });
    }

    const matching = loginsFor(await vault.logins(), first);
    if (matching.length === 0) return report({ state: "no-login" });
    const wanted = request.login ? context.ids.item(request.login) : null;
    const login =
        wanted !== null
            ? matching.find((one) => one.id === wanted)
            : !request.login && matching.length === 1
              ? matching[0]
              : undefined;
    if (!login) {
        return report({
            state: "choose",
            choices: matching.slice(0, 20).map((one) => ({
                login: context.ids.of(one.id),
                name: shownName(one),
                user: maskUser(one.username || one.email)
            }))
        });
    }
    if (login.reprompt) return report({ state: "needs-person", need: "password-check" });

    const before = await vault.probe(request.tab);
    if (before && !before.user && !before.password && !before.code) {
        if (before.captcha) return report({ state: "needs-person", need: "captcha" });
        if (before.passkey) return report({ state: "needs-person", need: "passkey" });
        return report({ state: "refused", reason: "no-form" });
    }

    const asker = `${request.asker.kind}:${request.asker.id}`;
    const granted = (await context.grants.list()).some(
        (grant) => grant.asker === asker && grant.origin === origin && grant.item === login.id
    );
    if (!granted) {
        const answer = await context.ask(
            { site, item: login.name, by: request.asker.kind === "agent" ? request.asker.name : "" },
            Math.min(90_000, left())
        );
        if (answer === "unanswered") return report({ state: "needs-person", need: "approval" });
        if (answer === "deny") return report({ state: "refused", reason: "denied" });
        if (answer === "always") {
            await context.grants.add({
                asker,
                origin,
                item: login.id,
                label: [login.name, request.asker.name].filter(Boolean).join(" - ").slice(0, 160)
            });
        }
    }

    const done = { user: false, pass: false, code: false };
    const end = (rest: Omit<SignInReport, "site" | "used">): SignInReport =>
        report({ ...rest, ...(done.user || done.pass || done.code ? { used: login.id } : {}) });
    hidden.add([login.password, login.username, login.email, login.totp, secretIn(login.totp)]);

    let page = before;
    for (let step = 0; step < STEPS_MOST; step += 1) {
        if (context.stopped() || left() === 0) break;
        const current = await context.tabUrl(request.tab);
        // Somewhere else now: nothing more is typed without asking about it.
        if (!current || signInOrigin(current)?.origin !== origin) {
            if (step === 0) return end({ state: "refused", reason: "page-changed" });
            break;
        }
        const code = login.totp && !done.code ? await vault.code(login.totp) : null;
        hidden.add([code]);
        const typed = await vault.fill(
            request.tab,
            {
                username: done.pass ? null : login.username,
                email: done.pass ? null : login.email,
                password: done.pass ? null : login.password,
                code
            },
            origin
        );
        const moved = Boolean(typed?.user || typed?.pass || typed?.code);
        if (!moved) {
            if (step === 0) return end({ state: "refused", reason: "no-form" });
            break;
        }
        done.user ||= Boolean(typed?.user);
        done.pass ||= Boolean(typed?.pass);
        done.code ||= Boolean(typed?.code);
        await context.settle(request.tab);
        page = await vault.probe(request.tab);
        if (!page || page.captcha) break;
        const nextPassword = page.password && !done.pass;
        const nextCode = page.code && !done.code && Boolean(login.totp);
        if (!nextPassword && !nextCode) break;
    }

    const need = waitingFor(page, done, Boolean(login.totp));
    if (need) return end({ state: "needs-person", need });
    const through =
        page !== null && (done.pass || done.code) && !page.password && !page.code && !page.codeSent;
    return end({ state: through ? "signed-in" : "filled-waiting" });
}

/** What is on the page that only the person can do, or null. */
function waitingFor(
    page: SignInProbe | null,
    done: { code: boolean },
    hasCode: boolean
): SignInNeed | null {
    if (!page) return null;
    if (page.captcha) return "captcha";
    if ((page.code && !done.code && !hasCode) || (page.codeSent && !page.password)) return "code";
    if (page.passkey && !page.password && !page.code && !page.user) return "passkey";
    return null;
}

/**
 * What the page asks for, run inside it. Serialized and handed to the browser,
 * so it imports and closes over nothing.
 */
export function probeSignIn(): SignInProbe {
    const shown = (element: Element): boolean => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return (
            box.width > 0 &&
            box.height > 0 &&
            style.visibility !== "hidden" &&
            style.display !== "none"
        );
    };
    const words = (element: Element): string =>
        [
            element.getAttribute("autocomplete"),
            element.getAttribute("name"),
            element.id,
            element.getAttribute("placeholder"),
            element.getAttribute("aria-label")
        ]
            .join(" ")
            .toLowerCase();
    const inputs = [...document.querySelectorAll("input")].filter(
        (input) => !input.disabled && !input.readOnly && shown(input)
    );
    const password = inputs.some((input) => input.type === "password");
    const code = inputs.some(
        (input) =>
            ["text", "tel", "number", "password"].includes(input.type) &&
            (input.maxLength === 1 ||
                /one-time-code|otp|totp|2fa|mfa|verification.?code|auth.?code|c[oó]digo/.test(
                    words(input)
                ))
    );
    const user = inputs.some(
        (input) =>
            ["text", "email", "tel"].includes(input.type) &&
            /user|e-?mail|login|identifier|correo|usuario|account|phone/.test(
                `${input.type} ${words(input)}`
            )
    );
    const text = (document.body?.innerText || document.body?.textContent || "").slice(0, 20_000);
    const captcha = [
        ...document.querySelectorAll(
            "iframe[src*='recaptcha'], iframe[src*='hcaptcha'], iframe[src*='challenges.cloudflare'], iframe[src*='arkoselabs'], .g-recaptcha, .h-captcha, .cf-turnstile"
        )
    ].some((element) => shown(element) && element.getBoundingClientRect().height > 30);
    return {
        user,
        password,
        code,
        codeSent:
            /(code|c[oó]digo)[^.\n]{0,60}(sent|texted|emailed|enviado|enviamos)|(sent|texted|emailed|enviamos|enviado)[^.\n]{0,60}(code|c[oó]digo)/i.test(
                text
            ),
        captcha,
        passkey: /passkey|security key|llave de acceso|llave de seguridad/i.test(text)
    };
}

/** The "always" answers as stored, with anything malformed left out. */
export function readGrants(value: unknown): SignInGrant[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter((entry): entry is SignInGrant => {
            const grant = entry as Partial<SignInGrant> | null;
            return [grant?.asker, grant?.origin, grant?.item, grant?.label].every(
                (field) => typeof field === "string"
            );
        })
        .slice(-GRANTS_MOST);
}
