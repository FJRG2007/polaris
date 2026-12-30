/**
 * What the main window does when its page crashes, and the words the app says
 * about a broken page. Pure, with no `electron` import, so the rules are tested
 * without a runtime; `page-failure.ts` decides when and `page-health.ts` wires
 * it to the window.
 *
 * Electron leaves a window whose page crashed showing its last frame, and one
 * whose page hangs showing nothing at all: either reads as Polaris frozen. A
 * crash is reloaded straight away; a second one within a minute shows the app's
 * recovery screen instead of reloading in a loop.
 */

import type { FailureKind } from "./page-failure";

/** A second crash this soon after the last asks rather than reloading again. */
export const CRASH_REPEAT_MS = 60_000;

export type CrashStep = "ignore" | "reload" | "ask";

/** A `render-process-gone` of the main window, given when the last one was. */
export function crashStep(reason: string, now: number, lastCrashAt: number | null, repeatMs: number = CRASH_REPEAT_MS): CrashStep {
    if (reason === "clean-exit") return "ignore";
    return lastCrashAt !== null && now - lastCrashAt < repeatMs ? "ask" : "reload";
}

export interface RecoveryWords {
    readonly titles: Readonly<Record<FailureKind, string>>;
    readonly details: Readonly<Record<FailureKind, string>>;
    readonly reload: string;
    readonly wait: string;
    readonly browser: string;
    readonly switchTo: string;
    readonly manage: string;
    readonly plugins: string;
    readonly report: string;
    readonly reportNote: string;
    readonly failed: string;
    readonly copy: string;
    readonly copied: string;
    readonly copiedDetail: string;
    readonly copyFailed: string;
    readonly copyFailedDetail: string;
}

const EN_US: RecoveryWords = {
    titles: {
        crashed: "The Polaris page stopped working",
        hung: "Polaris is not responding",
        "load-failed": "Polaris could not be opened",
        "load-timeout": "Polaris is taking too long to open",
        "app-error": "This Polaris ran into an error",
        blank: "This Polaris showed an empty page"
    },
    details: {
        crashed: "It stopped twice in a minute. Reload it to try again.",
        hung: "The page stopped answering. Reload it, or wait a little longer.",
        "load-failed": "The host did not answer. Reload, or use another host meanwhile.",
        "load-timeout": "The host did not send the page in time. Reload, or use another host meanwhile.",
        "app-error": "The page served by this host failed. This app still works: reload, open another host, or update Polaris from a browser.",
        blank: "The page served by this host drew nothing. Reload it, or open it in the browser."
    },
    reload: "Reload",
    wait: "Wait",
    browser: "Open in browser",
    switchTo: "Switch to another host",
    manage: "Manage hosts and app",
    plugins: "Manage device plugins",
    report: "Send a report",
    reportNote: "Copies diagnostics and opens a new report on GitHub. Paste them there; nothing is sent until you submit it.",
    failed: "That did not work. Try again.",
    copy: "Copy diagnostics",
    copied: "Diagnostics copied",
    copiedDetail: "Paste them into a message to whoever is helping you. They hold no addresses, names or messages.",
    copyFailed: "Diagnostics could not be copied",
    copyFailedDetail: "Try again in a moment."
};

const ES_ES: RecoveryWords = {
    titles: {
        crashed: "La página de Polaris dejó de funcionar",
        hung: "Polaris no responde",
        "load-failed": "No se pudo abrir Polaris",
        "load-timeout": "Polaris tarda demasiado en abrir",
        "app-error": "Este Polaris ha tenido un error",
        blank: "Este Polaris mostró una página vacía"
    },
    details: {
        crashed: "Se detuvo dos veces en un minuto. Recárgala para volver a intentarlo.",
        hung: "La página dejó de responder. Recárgala o espera un poco más.",
        "load-failed": "El host no respondió. Recarga o usa otro host mientras tanto.",
        "load-timeout": "El host no envió la página a tiempo. Recarga o usa otro host mientras tanto.",
        "app-error": "La página que sirve este host ha fallado. La app sigue funcionando: recarga, abre otro host o actualiza Polaris desde un navegador.",
        blank: "La página que sirve este host no mostró nada. Recárgala o ábrela en el navegador."
    },
    reload: "Recargar",
    wait: "Esperar",
    browser: "Abrir en el navegador",
    switchTo: "Cambiar a otro host",
    manage: "Gestionar hosts y app",
    plugins: "Gestionar plugins de dispositivo",
    report: "Enviar un informe",
    reportNote: "Copia el diagnóstico y abre un informe nuevo en GitHub. Pégalo allí; no se envía nada hasta que lo publiques.",
    failed: "No funcionó. Vuelve a intentarlo.",
    copy: "Copiar diagnóstico",
    copied: "Diagnóstico copiado",
    copiedDetail: "Pégalo en un mensaje para quien te esté ayudando. No incluye direcciones, nombres ni mensajes.",
    copyFailed: "No se pudo copiar el diagnóstico",
    copyFailedDetail: "Vuelve a intentarlo en un momento."
};

/** The words for an Electron locale (`app.getLocale()`): Spanish for any `es`, English otherwise. */
export function recoveryWords(locale: string): RecoveryWords {
    return /^es\b/i.test(locale) ? ES_ES : EN_US;
}
