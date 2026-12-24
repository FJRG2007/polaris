/**
 * `<html data-phone-app>` inside Polaris's own phone apps, so CSS can drop what
 * a mid-range phone pays for on every frame and nobody asked for there:
 * decorations that loop forever and blurs behind overlays (globals.css,
 * BUG-0334). A desktop or phone browser is not marked and keeps all of it.
 *
 * Told by the User-Agent both apps send (`AppAgent.java`,
 * `WebViewController.swift`) rather than by the native bridge, because iOS
 * injects its bridge after the document starts and this has to hold from the
 * first paint. Runs inline in the document head, the way the input-modality
 * script does, so it is one self-contained function.
 */

/** What the phone apps add to the WebView's own User-Agent. */
export const PHONE_APP_AGENT = /\bPolarisMobile\/\S+\s+\((?:Android|iOS)\)/;

/** Whether a User-Agent is one of Polaris's phone apps. */
export function isPhoneAppAgent(agent: string): boolean {
    return PHONE_APP_AGENT.test(agent);
}

/** Marks the document when the agent matches `source` - the inline script's body. */
export function markPhoneApp(source: string): void {
    if (new RegExp(source).test(navigator.userAgent)) document.documentElement.setAttribute("data-phone-app", "");
}

export const PHONE_APP_SCRIPT = `(${markPhoneApp.toString()})(${JSON.stringify(PHONE_APP_AGENT.source)});`;
