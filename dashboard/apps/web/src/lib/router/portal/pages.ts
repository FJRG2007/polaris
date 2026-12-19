/**
 * The page a guest sees before they are online, as one HTML string.
 *
 * Server-rendered with no script and no outside request: a phone's captive-portal
 * sheet is a stripped browser, and the guest has no internet to fetch anything
 * from. Mobile first, the text scale of the rest of Polaris, English and Spanish.
 * Everything that varies is escaped. Pure.
 */

import { PORTAL_PATH } from "./hotspot";
import { takesRegistration, takesVouchers, type PortalConfig } from "./schema";

export type PortalLanguage = "en-US" | "es-ES";

/** The language a browser asked for: Spanish when it prefers it, else English. */
export function portalLanguage(acceptLanguage: string | null): PortalLanguage {
    const first = (acceptLanguage ?? "").split(",")[0]?.trim().toLowerCase() ?? "";
    return first.startsWith("es") ? "es-ES" : "en-US";
}

export type PortalProblem = "badCode" | "form" | "terms" | "router" | "limited" | "refused" | null;

const WORDS = {
    "en-US": {
        title: "Welcome",
        lead: "Get online on {name}.",
        voucherTitle: "Have an access code?",
        code: "Access code",
        codeHint: "Ask the front desk. Letters and numbers, no case.",
        connect: "Connect",
        registerTitle: "New here?",
        registerLead: "Tell us who you are to get online.",
        name: "Full name",
        contact: "Email or phone",
        terms: "Terms of use",
        accept: "I accept the terms of use",
        or: "or",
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
        codeHint: "Pídelo en recepción. Letras y números, sin importar mayúsculas.",
        connect: "Conectar",
        registerTitle: "¿Primera vez?",
        registerLead: "Dinos quién eres para conectarte.",
        name: "Nombre completo",
        contact: "Correo o teléfono",
        terms: "Condiciones de uso",
        accept: "Acepto las condiciones de uso",
        or: "o",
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

const STYLE = `
*{box-sizing:border-box}
body{margin:0;font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:#0f1115;color:#e8eaee}
main{max-width:26rem;margin:0 auto;padding:1.5rem 1rem 2rem}
.brand{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#8d93a1;margin:0 0 1rem}
h1{font-size:18px;margin:0 0 .25rem}
h2{font-size:14px;margin:0 0 .5rem}
p{margin:0 0 .75rem;color:#b8bcc7;font-size:14px}
.card{background:#171a21;border:1px solid #262a33;border-radius:10px;padding:1rem;margin:0 0 1rem}
label{display:block;font-size:12px;color:#b8bcc7;margin:0 0 .25rem}
input[type=text],input[type=email],input[type=tel]{width:100%;font:inherit;font-size:16px;padding:.6rem .7rem;border-radius:8px;border:1px solid #333845;background:#0f1115;color:#e8eaee;margin:0 0 .75rem}
input:focus{outline:2px solid #6c8cff;outline-offset:1px}
.check{display:flex;gap:.5rem;align-items:flex-start;font-size:12px;margin:0 0 .75rem}
.check input{margin-top:.2rem}
button{width:100%;font:inherit;font-weight:600;padding:.7rem;border-radius:8px;border:0;background:#6c8cff;color:#0b0d12;cursor:pointer}
.hint,.small{font-size:12px;color:#8d93a1}
.terms{max-height:8rem;overflow:auto;white-space:pre-wrap;font-size:12px;color:#b8bcc7;border:1px solid #262a33;border-radius:8px;padding:.5rem;margin:0 0 .75rem}
.error{background:#2a1517;border:1px solid #5a2429;color:#ffb3b8;border-radius:8px;padding:.6rem .75rem;margin:0 0 1rem;font-size:13px}
.or{text-align:center;font-size:12px;color:#8d93a1;margin:0 0 1rem}
`;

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
}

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
    const problem: Record<Exclude<PortalProblem, null>, string> = {
        badCode: words.badCode,
        form: words.form,
        terms: words.termsMissing,
        router: words.router,
        limited: words.limited,
        refused: words.refused
    };
    const voucher = takesVouchers(config)
        ? `<form class="card" method="post" action="${PORTAL_PATH}">${hidden("voucher")}
<h2>${words.voucherTitle}</h2>
<label for="code">${words.code}</label>
<input id="code" name="code" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="24" required>
<p class="hint">${words.codeHint}</p>
<button type="submit">${words.connect}</button></form>`
        : "";
    const register = takesRegistration(config)
        ? `<form class="card" method="post" action="${PORTAL_PATH}">${hidden("register")}
<h2>${words.registerTitle}</h2>
<p>${words.registerLead}</p>
<label for="guest-name">${words.name}</label>
<input id="guest-name" name="name" type="text" autocomplete="name" maxlength="80" required value="${escapeHtml(input.typed?.name ?? "")}">
<label for="guest-contact">${words.contact}</label>
<input id="guest-contact" name="contact" type="text" inputmode="email" autocomplete="email" maxlength="254" required value="${escapeHtml(input.typed?.contact ?? "")}">
${
    config.terms
        ? `<label>${words.terms}</label><div class="terms">${escapeHtml(config.terms)}</div>
<label class="check"><input type="checkbox" name="accept" value="on" required><span>${words.accept}</span></label>`
        : ""
}
<button type="submit">${words.connect}</button>
<p class="small" style="margin-top:.75rem">${words.privacy.replace("{days}", String(config.retentionDays))}</p></form>`
        : "";
    const both = voucher && register ? `<p class="or">${words.or}</p>` : "";
    const error = input.problem ? `<div class="error" role="alert">${problem[input.problem]}</div>` : "";
    return `<!DOCTYPE html><html lang="${input.language === "es-ES" ? "es" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(input.name)}</title><style>${STYLE}</style></head><body><main><p class="brand">Polaris</p><h1>${words.title}</h1><p>${escapeHtml(words.lead.replace("{name}", input.name))}</p>${error}${voucher}${both}${register}</main></body></html>`;
}
