/**
 * The page a guest sees before they are online, as one HTML string.
 *
 * Server-rendered with no script and no outside request: a phone's captive-portal
 * sheet is a stripped browser, and the guest has no internet to fetch anything
 * from. Mobile first, the text scale of the rest of Polaris, English and Spanish.
 * Everything that varies is escaped. Pure.
 */

import { signInHref } from "../../safe-redirect";
import { PORTAL_PATH, SIGN_IN_PATH } from "./hotspot";
import { takesAccounts, takesRegistration, takesVouchers, type PortalConfig } from "./schema";

export type PortalLanguage = "en-US" | "es-ES";

/** The language a browser asked for: Spanish when it prefers it, else English. */
export function portalLanguage(acceptLanguage: string | null): PortalLanguage {
    const first = (acceptLanguage ?? "").split(",")[0]?.trim().toLowerCase() ?? "";
    return first.startsWith("es") ? "es-ES" : "en-US";
}

export type PortalProblem =
    | "badCode"
    | "form"
    | "terms"
    | "router"
    | "limited"
    | "refused"
    | "account"
    | "code"
    | "expired"
    | null;

const WORDS = {
    "en-US": {
        title: "Welcome",
        lead: "Get online on {name}.",
        voucherTitle: "Have an access code?",
        code: "Access code",
        codeHint: "Letters and numbers, upper or lower case.",
        connect: "Connect",
        registerTitle: "New here?",
        registerLead: "Tell us who you are to get online.",
        name: "Full name",
        contact: "Email or phone",
        terms: "Terms of use",
        accept: "I accept the terms of use",
        or: "or",
        accountTitle: "Sign in with your {instance} account",
        accountLead: "Use your email and password.",
        accountHave: "Have a {instance} account?",
        accountOpen: "Sign in with {instance}",
        accountOther: "Use a passkey or another way to sign in",
        accountAway: "Account sign-in is not available on this network. Ask whoever runs it.",
        session: "You are signed in as {name}.",
        expired: "This page has expired. Go back to the Wi-Fi sign-in page and try again.",
        back: "You are signed in. Continue to get online.",
        next: "Continue",
        email: "Email",
        password: "Password",
        noAccount: "No account yet? Ask whoever runs this network.",
        codeTitle: "One more step",
        codeLead: "Enter the code from your authenticator app, or a recovery code.",
        secondCode: "Code",
        account: "Those details did not work. Check them and try again.",
        wrongCode: "That code did not work. Try again.",
        badCode: "That code is not valid. Check it and try again.",
        form: "Check your name and your email or phone.",
        termsMissing: "Accept the terms to continue.",
        router: "We could not connect you right now. Try again in a moment.",
        limited: "Too many tries. Wait a few minutes and try again.",
        refused: "This access could not be used. It may have reached its time or data limit.",
        privacy: "Your details are kept for {days} days and then deleted."
    },
    "es-ES": {
        title: "Bienvenido",
        lead: "Conéctate a {name}.",
        voucherTitle: "¿Tienes un código de acceso?",
        code: "Código de acceso",
        codeHint: "Letras y números, en mayúsculas o minúsculas.",
        connect: "Conectar",
        registerTitle: "¿Primera vez?",
        registerLead: "Dinos quién eres para conectarte.",
        name: "Nombre completo",
        contact: "Correo o teléfono",
        terms: "Condiciones de uso",
        accept: "Acepto las condiciones de uso",
        or: "o",
        accountTitle: "Entra con tu cuenta de {instance}",
        accountLead: "Usa tu correo y tu contraseña.",
        accountHave: "¿Tienes cuenta de {instance}?",
        accountOpen: "Entrar con {instance}",
        accountOther: "Usar una llave de acceso u otra forma",
        accountAway: "En esta red no se puede entrar con cuenta. Pregunta a quien la gestiona.",
        session: "Has iniciado sesión como {name}.",
        expired: "La página ha caducado. Vuelve a la página de acceso de la Wi-Fi e inténtalo de nuevo.",
        back: "Ya estás identificado. Continúa para conectarte.",
        next: "Continuar",
        email: "Correo",
        password: "Contraseña",
        noAccount: "¿Sin cuenta? Pídela a quien gestiona esta red.",
        codeTitle: "Un paso más",
        codeLead: "Escribe el código de tu app de autenticación, o un código de recuperación.",
        secondCode: "Código",
        account: "Esos datos no han funcionado. Revísalos e inténtalo de nuevo.",
        wrongCode: "Ese código no ha funcionado. Inténtalo de nuevo.",
        badCode: "Ese código no es válido. Revísalo e inténtalo de nuevo.",
        form: "Revisa tu nombre y tu correo o teléfono.",
        termsMissing: "Acepta las condiciones para continuar.",
        router: "No hemos podido conectarte ahora. Prueba de nuevo en un momento.",
        limited: "Demasiados intentos. Espera unos minutos e inténtalo de nuevo.",
        refused: "Este acceso no se pudo usar. Puede que haya llegado a su límite de tiempo o datos.",
        privacy: "Tus datos se guardan {days} días y después se borran."
    }
} as const;

export function escapeHtml(value: string): string {
    return value.replace(
        /[&<>"']/g,
        (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!
    );
}

/**
 * The sign-in screen's look (`app/oauth/login`): the same card on the same
 * background, the star and the name above the title, the same colors from the
 * design tokens (`packages/ui/src/styles/tokens.css`), dark unless the phone asks
 * for light. Inlined, since a guest reaches this one path of Polaris and nothing
 * else - not its scripts, its fonts or its stylesheets.
 */
const STYLE = `
:root{--bg:hsl(225 12% 5%);--card:hsl(225 11% 9%);--fg:hsl(220 14% 96%);--muted:hsl(222 10% 66%);--border:hsl(225 10% 16%);--input:hsl(225 12% 5%);--primary:hsl(258 82% 62%);--ring:hsl(258 88% 66%);--danger-ink:hsl(356 86% 72%);--danger-soft:hsl(356 68% 57% / .14);--danger-edge:hsl(356 68% 57% / .34);color-scheme:dark}
@media (prefers-color-scheme:light){:root{--bg:hsl(225 24% 97%);--card:#fff;--fg:hsl(225 22% 12%);--muted:hsl(225 10% 40%);--border:hsl(225 16% 89%);--input:#fff;--primary:hsl(258 78% 55%);--ring:hsl(258 78% 56%);--danger-ink:hsl(356 70% 40%);--danger-soft:hsl(356 64% 48% / .1);--danger-edge:hsl(356 64% 48% / .28);color-scheme:light}}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:1rem;font:14px/1.5 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--fg);-webkit-font-smoothing:antialiased}
.card{width:100%;max-width:24rem;background:var(--card);border:1px solid var(--border);border-radius:.5rem}
.head{display:flex;flex-direction:column;align-items:center;gap:.125rem;padding:.75rem 1rem;border-bottom:1px solid var(--border);text-align:center}
.mark{display:flex;align-items:center;gap:.5rem;margin-bottom:.25rem;font-size:13px;font-weight:600;letter-spacing:-.01em}
.mark svg{width:18px;height:18px;color:var(--primary);flex-shrink:0}
h1{font-size:17px;font-weight:600;letter-spacing:-.01em;margin:0}
.lead{margin:0;font-size:13px;color:var(--muted)}
.body{padding:1rem;display:flex;flex-direction:column;gap:1rem}
form{display:flex;flex-direction:column;gap:.75rem;margin:0}
h2{font-size:14px;font-weight:600;margin:0}
p{margin:0}
.field{display:flex;flex-direction:column;gap:.25rem}
label{font-size:13px;font-weight:500}
input[type=text],input[type=email],input[type=password]{width:100%;height:2.25rem;font:inherit;font-size:16px;padding:0 .75rem;border-radius:.375rem;border:1px solid var(--border);background:var(--input);color:var(--fg)}
input:focus-visible{outline:2px solid var(--ring);outline-offset:1px}
.check{display:flex;gap:.5rem;align-items:flex-start;font-size:13px;font-weight:400}
.check input{margin:.2rem 0 0;accent-color:var(--primary)}
.button{display:flex;align-items:center;justify-content:center;min-height:2.25rem;border-radius:.375rem;background:var(--primary);color:#fff;font-weight:500;text-decoration:none;text-align:center;padding:0 .75rem}
button{height:2.25rem;font:inherit;font-weight:500;border-radius:.375rem;border:0;background:var(--primary);color:#fff;cursor:pointer}
button:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
.hint{font-size:12px;color:var(--muted)}
.terms{max-height:8rem;overflow:auto;white-space:pre-wrap;font-size:12px;color:var(--muted);border:1px solid var(--border);border-radius:.375rem;padding:.5rem}
.error{background:var(--danger-soft);border:1px solid var(--danger-edge);color:var(--danger-ink);border-radius:.375rem;padding:.5rem .75rem;font-size:13px}
.or{display:flex;align-items:center;gap:.75rem;font-size:12px;color:var(--muted)}
.or::before,.or::after{content:"";flex:1;border-top:1px solid var(--border)}
`;

/** The Polaris star (`PolarisStar` in `@polaris/ui`). */
const STAR =
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 4l1.9 6.6L20 12l-6.1 1.4L12 20l-1.9-6.6L4 12l6.1-1.4L12 4z"/></svg>';

export interface PortalPageInput {
    readonly language: PortalLanguage;
    readonly name: string;
    readonly config: PortalConfig;
    readonly ref: { readonly r: string; readonly n: string };
    readonly mac: string;
    readonly dst: string;
    readonly problem: PortalProblem;
    /** What the guest typed, given back after a refusal. Never the code. */
    readonly typed?: { readonly name?: string; readonly contact?: string };
    /** The HTTPS page an account signs in on; null when there is none to offer. */
    readonly signInUrl?: string | null;
    /** What the accounts are called. */
    readonly instance?: string;
}

type Words = (typeof WORDS)[PortalLanguage];

function problemText(words: Words, problem: Exclude<PortalProblem, null>): string {
    const texts: Record<Exclude<PortalProblem, null>, string> = {
        badCode: words.badCode,
        form: words.form,
        terms: words.termsMissing,
        router: words.router,
        limited: words.limited,
        refused: words.refused,
        account: words.account,
        code: words.wrongCode,
        expired: words.expired
    };
    return texts[problem];
}

const termsBlock = (words: Words, terms: string) =>
    terms
        ? `<div class="field"><label>${words.terms}</label><div class="terms">${escapeHtml(terms)}</div></div>
<label class="check"><input type="checkbox" name="accept" value="on" required><span>${words.accept}</span></label>`
        : "";

/** The card both pages share. */
function shell(
    language: PortalLanguage,
    name: string,
    problem: PortalProblem,
    content: string,
    head = ""
): string {
    const words = WORDS[language];
    const error = problem
        ? `<div class="error" role="alert">${problemText(words, problem)}</div>`
        : "";
    const lead = name
        ? `<p class="lead">${escapeHtml(words.lead.replace("{name}", name))}</p>`
        : "";
    return `<!DOCTYPE html><html lang="${language === "es-ES" ? "es" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(name ? `Polaris - ${name}` : "Polaris")}</title><style>${STYLE}</style>${head}</head><body><main class="card"><header class="head"><span class="mark">${STAR}Polaris</span><h1>${words.title}</h1>${lead}</header><div class="body">${error}${content}</div></main></body></html>`;
}

/**
 * The page on the guest network. Plain HTTP, so it never asks for anything of a
 * Polaris account: it links to the HTTPS page that does.
 */
export function renderPortalPage(input: PortalPageInput): string {
    const words = WORDS[input.language];
    const { config } = input;
    const hidden = (action: string) =>
        [
            `<input type="hidden" name="action" value="${action}">`,
            `<input type="hidden" name="r" value="${escapeHtml(input.ref.r)}">`,
            `<input type="hidden" name="n" value="${escapeHtml(input.ref.n)}">`,
            `<input type="hidden" name="mac" value="${escapeHtml(input.mac)}">`,
            `<input type="hidden" name="dst" value="${escapeHtml(input.dst)}">`
        ].join("");
    const instance = input.instance ?? "Polaris";
    const have = escapeHtml(words.accountHave.replace("{instance}", instance));
    const open = escapeHtml(words.accountOpen.replace("{instance}", instance));
    const voucher = takesVouchers(config)
        ? `<form method="post" action="${PORTAL_PATH}">${hidden("voucher")}
<h2>${words.voucherTitle}</h2>
<div class="field"><label for="code">${words.code}</label>
<input id="code" name="code" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="24" required>
<p class="hint">${words.codeHint}</p></div>
<button type="submit">${words.connect}</button></form>`
        : "";
    const account = !takesRegistration(config)
        ? ""
        : input.signInUrl
          ? `<div class="field"><h2>${have}</h2>
<a class="button" href="${escapeHtml(input.signInUrl)}">${open}</a></div>`
          : takesAccounts(config)
            ? `<p class="hint">${words.accountAway}</p>`
            : "";
    // Where anyone may register, an account is the other way in, below the form.
    const register =
        takesRegistration(config) && !takesAccounts(config)
            ? `<form method="post" action="${PORTAL_PATH}">${hidden("register")}
<div><h2>${words.registerTitle}</h2><p class="hint">${words.registerLead}</p></div>
<div class="field"><label for="guest-name">${words.name}</label>
<input id="guest-name" name="name" type="text" autocomplete="name" maxlength="80" required value="${escapeHtml(input.typed?.name ?? "")}"></div>
<div class="field"><label for="guest-contact">${words.contact}</label>
<input id="guest-contact" name="contact" type="text" inputmode="email" autocomplete="email" maxlength="254" required value="${escapeHtml(input.typed?.contact ?? "")}"></div>
${termsBlock(words, config.terms)}
<button type="submit">${words.connect}</button>
<p class="hint">${words.privacy.replace("{days}", String(config.retentionDays))}</p></form>`
            : "";
    const forms = [voucher, register, account].filter(Boolean).join(`<p class="or">${words.or}</p>`);
    return shell(input.language, input.name, input.problem, forms);
}

export interface SignInPageInput {
    readonly language: PortalLanguage;
    readonly name: string;
    readonly config: PortalConfig;
    readonly ticket: string;
    readonly problem: PortalProblem;
    /** The email typed, given back after a refusal. Never the password. */
    readonly email?: string;
    /** The second step: what the first step handed back. */
    readonly challenge?: string;
    /** The visitor already signed in to Polaris in this browser. */
    readonly signedIn?: string;
    readonly instance?: string;
}

/** The HTTPS page an account signs in on, served from Polaris's public address only. */
export function renderSignInPage(input: SignInPageInput): string {
    const words = WORDS[input.language];
    const { config } = input;
    const hidden = (action: string) =>
        `<input type="hidden" name="action" value="${action}"><input type="hidden" name="ticket" value="${escapeHtml(input.ticket)}">`;
    const title = escapeHtml(words.accountTitle.replace("{instance}", input.instance ?? "Polaris"));
    const form = input.signedIn
        ? `<form method="post" action="${SIGN_IN_PATH}">${hidden("session")}
<p>${escapeHtml(words.session.replace("{name}", input.signedIn))}</p>
${termsBlock(words, config.terms)}
<button type="submit">${words.connect}</button></form>`
        : input.challenge
          ? `<form method="post" action="${SIGN_IN_PATH}">${hidden("account-code")}
<input type="hidden" name="challenge" value="${escapeHtml(input.challenge)}">
<div><h2>${words.codeTitle}</h2><p class="hint">${words.codeLead}</p></div>
<div class="field"><label for="second-code">${words.secondCode}</label>
<input id="second-code" name="code" type="text" inputmode="text" autocomplete="one-time-code" autocapitalize="none" spellcheck="false" maxlength="24" required></div>
${config.terms ? '<input type="hidden" name="accept" value="on">' : ""}
<button type="submit">${words.connect}</button></form>`
          : `<form method="post" action="${SIGN_IN_PATH}">${hidden("account")}
<div><h2>${title}</h2><p class="hint">${words.accountLead}</p></div>
<div class="field"><label for="account-email">${words.email}</label>
<input id="account-email" name="email" type="email" inputmode="email" autocomplete="username" maxlength="254" required value="${escapeHtml(input.email ?? "")}"></div>
<div class="field"><label for="account-password">${words.password}</label>
<input id="account-password" name="password" type="password" autocomplete="current-password" maxlength="256" required></div>
${termsBlock(words, config.terms)}
<button type="submit">${words.connect}</button>
<a class="hint" href="${escapeHtml(signInHref(`${SIGN_IN_PATH}?t=${input.ticket}`))}">${words.accountOther}</a>
<p class="hint">${words.noAccount}</p>
<p class="hint">${words.privacy.replace("{days}", String(config.retentionDays))}</p></form>`;
    return shell(input.language, input.name, input.problem, form);
}

/**
 * The way back to the guest network once the account has proved itself. A page
 * that moves on by itself rather than a redirect of the form post, which a
 * browser may warn about when it leaves HTTPS.
 */
export function renderReturnPage(language: PortalLanguage, to: string): string {
    const words = WORDS[language];
    const url = escapeHtml(to);
    return shell(
        language,
        "",
        null,
        `<p>${words.back}</p><a class="button" href="${url}">${words.next}</a>`,
        `<meta http-equiv="refresh" content="0; url=${url}">`
    );
}

/** A sign-in link that is forged or old. */
export function renderExpiredPage(language: PortalLanguage): string {
    return shell(language, "", "expired", "");
}
