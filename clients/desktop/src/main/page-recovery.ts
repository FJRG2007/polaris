/**
 * What the main window does when its page crashes or stops answering, and the
 * words it says it in. Pure, with no `electron` import, so the rules are tested
 * without a runtime; `page-health.ts` wires them to the window.
 *
 * Electron leaves a window whose page crashed showing its last frame, and one
 * whose page hangs showing nothing at all: either reads as Polaris frozen, with
 * quitting the only way out. A crash is reloaded straight away; a second one
 * within a minute asks instead of reloading in a loop. A page that stops
 * answering gets a dialog that offers to reload it, which goes away by itself
 * if the page answers again.
 */

/** A second crash this soon after the last asks rather than reloading again. */
export const CRASH_REPEAT_MS = 60_000;

export type CrashStep = "ignore" | "reload" | "ask";

/** A `render-process-gone` of the main window, given when the last one was. */
export function crashStep(reason: string, now: number, lastCrashAt: number | null, repeatMs: number = CRASH_REPEAT_MS): CrashStep {
    if (reason === "clean-exit") return "ignore";
    return lastCrashAt !== null && now - lastCrashAt < repeatMs ? "ask" : "reload";
}

export interface RecoveryWords {
    readonly hungMessage: string;
    readonly hungDetail: string;
    readonly crashedMessage: string;
    readonly crashedDetail: string;
    readonly reload: string;
    readonly wait: string;
    readonly close: string;
    readonly copy: string;
    readonly copied: string;
    readonly copiedDetail: string;
    readonly copyFailed: string;
    readonly copyFailedDetail: string;
}

const EN_US: RecoveryWords = {
    hungMessage: "Polaris is not responding",
    hungDetail: "The page stopped answering. Reload it, or wait a little longer.",
    crashedMessage: "The Polaris page stopped working",
    crashedDetail: "It stopped twice in a minute. Reload it to try again.",
    reload: "Reload",
    wait: "Wait",
    close: "Close",
    copy: "Copy diagnostics",
    copied: "Diagnostics copied",
    copiedDetail: "Paste them into a message to whoever is helping you. They hold no addresses, names or messages.",
    copyFailed: "Diagnostics could not be copied",
    copyFailedDetail: "Try again in a moment."
};

const ES_ES: RecoveryWords = {
    hungMessage: "Polaris no responde",
    hungDetail: "La página dejó de responder. Recárgala o espera un poco más.",
    crashedMessage: "La página de Polaris dejó de funcionar",
    crashedDetail: "Se detuvo dos veces en un minuto. Recárgala para volver a intentarlo.",
    reload: "Recargar",
    wait: "Esperar",
    close: "Cerrar",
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
