/**
 * A password in front of a service: the edge guard asks for it before a request
 * reaches the app, so it covers every page, file and call without the app knowing.
 *
 * It can cover the whole service or only its previews - the address each release has
 * of its own, and the copies made for pull requests - and leave some paths open for
 * the programs that call them.
 *
 * What travels to the guard is the scrypt hash, never the password. Checking the
 * password itself is `link-password.ts`, and the cookie it earns is in `waf.ts`; this
 * file is what both the screens and the guard read.
 */

import { z } from "zod";
import { edgePage, edgeText } from "./edge-page.js";
import { fillBlockCopy, wafBlockLocale } from "./waf-block-cause.js";

export const SERVICE_PASSWORD_MIN = 8;
export const SERVICE_PASSWORD_MAX = 128;
export const SERVICE_PASSWORD_OPEN_MAX = 20;

export const SERVICE_PASSWORD_SCOPES = ["all", "previews"] as const;
export type ServicePasswordScope = (typeof SERVICE_PASSWORD_SCOPES)[number];

/** An absolute path prefix left open. No encoded or doubled separators: those are
 *  what a request uses to look like it is under a prefix it is not under. */
export const servicePasswordPathSchema = z
    .string()
    .trim()
    .max(256)
    .regex(/^\/[A-Za-z0-9._~!$&'()*+,;=:@-][A-Za-z0-9._~!$&'()*+,;=:@/-]*$/)
    .refine((path) => !path.includes("//") && !path.split("/").some((part) => /^\.+$/.test(part)));

const HASH = /^scrypt\$\d{1,7}\$\d{1,2}\$\d{1,2}\$[A-Za-z0-9+/=]{8,64}\$[A-Za-z0-9+/=]{40,128}$/;

/** As it is stored on the service. */
export const servicePasswordSchema = z.object({
    hash: z.string().max(256).regex(HASH),
    scope: z.enum(SERVICE_PASSWORD_SCOPES).default("all"),
    open: z.array(servicePasswordPathSchema).max(SERVICE_PASSWORD_OPEN_MAX).default([])
});
export type ServicePassword = z.infer<typeof servicePasswordSchema>;

/** The password for while nobody can sign in, as it is stored. */
export const serviceReserveSchema = z.object({ hash: z.string().max(256).regex(HASH) });

/** As its screen sends it. */
export const serviceReserveInputSchema = z
    .string()
    .min(SERVICE_PASSWORD_MIN)
    .max(SERVICE_PASSWORD_MAX)
    .nullable();

/** As the screen sends it. No password keeps the one it has. */
export const servicePasswordInputSchema = z.object({
    scope: z.enum(SERVICE_PASSWORD_SCOPES),
    password: z.string().min(SERVICE_PASSWORD_MIN).max(SERVICE_PASSWORD_MAX).optional(),
    open: z.array(servicePasswordPathSchema).max(SERVICE_PASSWORD_OPEN_MAX)
});
export type ServicePasswordInput = z.infer<typeof servicePasswordInputSchema>;

/* -------------------------------------------------------------------------- */
/* In the guard's rule                                                         */
/* -------------------------------------------------------------------------- */

/** What the guard is told. */
export interface GuardPassword {
    readonly hash: string;
    readonly open: readonly string[];
}

/** The password one address of a service asks for, or nothing. */
export function guardPassword(
    password: ServicePassword | null,
    preview: boolean
): GuardPassword | undefined {
    if (!password || (password.scope === "previews" && !preview)) return undefined;
    return { hash: password.hash, open: password.open };
}

/** Read back in the guard; nothing when it is not one it can check. */
export function decodeGuardPassword(raw: unknown): GuardPassword | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const value = raw as Record<string, unknown>;
    if (typeof value.h !== "string" || !HASH.test(value.h)) return undefined;
    return {
        hash: value.h,
        open: (Array.isArray(value.o) ? value.o : [])
            .filter((path) => servicePasswordPathSchema.safeParse(path).success)
            .slice(0, SERVICE_PASSWORD_OPEN_MAX) as string[]
    };
}

/**
 * Whether a request's path, exactly as it was sent, is under one left open.
 *
 * An address that could mean one path here and another to the app - an encoded slash
 * or dot, a backslash, a doubled slash, a dot segment - is under none of them.
 */
export function passwordLeavesOpen(open: readonly string[], uri: string | undefined): boolean {
    if (open.length === 0 || !uri) return false;
    const path = uri.split(/[?#]/, 1)[0] ?? "";
    if (!path.startsWith("/") || path.includes("//") || path.includes("\\")) return false;
    if (/%(2e|2f|5c|00|25)/i.test(path)) return false;
    if (path.split("/").some((part) => /^\.+(;|$)/.test(part))) return false;
    return open.some((prefix) => {
        const base = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
        return path === base || path.startsWith(`${base}/`);
    });
}

/* -------------------------------------------------------------------------- */
/* The page                                                                    */
/* -------------------------------------------------------------------------- */

/** Where a link that opens a site without its password carries its proof. Taken out of
 *  the address before the app sees it. */
export const PASSWORD_LINK_PARAM = "polaris-access";

/** How long such a link may work, in hours. */
export const PASSWORD_LINK_HOURS = [1, 24, 168, 720] as const;

/** The proof in a request's address and the address without it, or null. The rest of the
 *  query is left exactly as it was sent. */
export function takePasswordLink(uri: string | undefined): { proof: string; rest: string } | null {
    if (!uri || uri.length > 8192) return null;
    const at = uri.indexOf("?");
    if (at < 0) return null;
    const parts = uri.slice(at + 1).split("&");
    const mine = parts.find((part) => part.startsWith(`${PASSWORD_LINK_PARAM}=`));
    if (!mine) return null;
    const rest = parts.filter((part) => !part.startsWith(`${PASSWORD_LINK_PARAM}=`)).join("&");
    return {
        proof: mine.slice(PASSWORD_LINK_PARAM.length + 1),
        rest: `${uri.slice(0, at)}${rest ? `?${rest}` : ""}`
    };
}

/** What the guard's answer header says on this page. */
export const PASSWORD_ANSWER = "password";

/** The header the page sends its attempt with. A header rather than a path of its
 *  own, so it works on an address that only covers part of a site. */
export const PASSWORD_ATTEMPT_HEADER = "x-polaris-password";

interface Copy {
    readonly badge: string;
    readonly heading: string;
    readonly lead: string;
    readonly thisSite: string;
    readonly reserveHeading: string;
    readonly reserveLead: string;
    readonly label: string;
    readonly open: string;
    readonly wrong: string;
    readonly limited: string;
    readonly failed: string;
    readonly noScript: string;
    readonly note: string;
}

const EN: Copy = {
    badge: "Password",
    heading: "This site needs a password",
    lead: "Enter the password you were given to open {host}.",
    thisSite: "this site",
    reserveHeading: "Sign-in is unavailable right now",
    reserveLead: "Enter the backup password to open {host}, or try again in a few minutes.",
    label: "Password",
    open: "Open",
    wrong: "That is not the password.",
    limited: "Too many attempts. Wait a few minutes and try again.",
    failed: "Could not check it. Try again.",
    noScript: "Turn on JavaScript to continue.",
    note: "Protected by Polaris"
};

const ES: Copy = {
    badge: "Contraseña",
    heading: "Este sitio pide una contraseña",
    lead: "Escribe la contraseña que te han dado para abrir {host}.",
    thisSite: "este sitio",
    reserveHeading: "Ahora no se puede iniciar sesión",
    reserveLead: "Escribe la contraseña de reserva para abrir {host}, o vuelve a probar en unos minutos.",
    label: "Contraseña",
    open: "Abrir",
    wrong: "Esa no es la contraseña.",
    limited: "Demasiados intentos. Espera unos minutos y vuelve a probar.",
    failed: "No se ha podido comprobar. Vuelve a probar.",
    noScript: "Activa JavaScript para continuar.",
    note: "Protegido por Polaris"
};

/** A key, as the contents of a stroked 24x24 viewBox. */
const KEY =
    '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m11.4 11.6 9.6-9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>';

export interface PasswordPageInput {
    readonly host?: string;
    readonly acceptLanguage?: string;
    /** Asked because nobody can sign in right now. */
    readonly reserve?: boolean;
    /** The nonce the response's CSP allows the script by. */
    readonly nonce: string;
}

const FIELD =
    "flex:1 1 12rem;min-width:0;min-height:2.25rem;padding:0 0.75rem;border:1px solid hsl(var(--border));border-radius:0.5rem;background:transparent;color:hsl(var(--fg));font:inherit;font-size:1rem";

/**
 * The page that asks. The attempt goes back to the address the visitor is on, as the
 * header every browser and program already has for this, and the guard answers it
 * without the app ever seeing it.
 */
export function passwordPage(input: PasswordPageInput): string {
    const { locale, dir } = wafBlockLocale(input.acceptLanguage);
    const copy = locale === "es-ES" ? ES : EN;
    const heading = input.reserve ? copy.reserveHeading : copy.heading;
    const lead = input.reserve ? copy.reserveLead : copy.lead;
    const words = JSON.stringify({
        w: copy.wrong,
        l: copy.limited,
        f: copy.failed,
        h: PASSWORD_ATTEMPT_HEADER
    }).replace(/</g, "\\u003c");
    const source = `(function(){var t=${words},f=document.getElementById("polaris-form"),i=document.getElementById("polaris-password"),b=document.getElementById("polaris-open"),s=document.getElementById("polaris-status");function say(x){s.textContent=x;b.disabled=false;i.select();}f.addEventListener("submit",function(e){e.preventDefault();if(!i.value||b.disabled)return;b.disabled=true;s.textContent="";var h={Authorization:"Basic "+btoa(unescape(encodeURIComponent(":"+i.value)))};h[t.h]="1";fetch(location.pathname+location.search,{headers:h,redirect:"manual",cache:"no-store",credentials:"same-origin"}).then(function(r){if(r.status===401)say(t.w);else if(r.status===429)say(t.l);else if(r.type==="opaqueredirect"||r.ok)location.reload();else say(t.f);}).catch(function(){say(t.f);});});i.focus();})();`;
    return edgePage({
        lang: locale,
        dir,
        title: heading,
        badge: copy.badge,
        tone: "muted",
        icon: KEY,
        heading,
        lead: fillBlockCopy(lead, { host: edgeText(input.host, copy.thisSite) }),
        sections: [
            {
                heading: `<label for="polaris-password">${copy.label}</label>`,
                body: `</p><form id="polaris-form" style="display:flex;flex-wrap:wrap;gap:0.5rem;margin:0.5rem 0"><input id="polaris-password" type="password" name="password" autocomplete="current-password" required maxlength="${SERVICE_PASSWORD_MAX}" aria-describedby="polaris-status" style="${FIELD}"><button id="polaris-open" type="submit" class="action primary">${copy.open}</button></form><p id="polaris-status" role="alert" style="min-height:1.5em;color:hsl(var(--danger))"></p><noscript><p>${copy.noScript}</p></noscript><p hidden>`
            }
        ],
        facts: [],
        note: copy.note,
        script: { nonce: input.nonce, source }
    });
}
