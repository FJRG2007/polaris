/**
 * Whether this page shows somebody else's account (an administrator's view as
 * them). Read from a mark the server renders into the page, so it is known
 * before any effect runs, whatever order they run in. Nothing sealed is opened,
 * registered or made there; the server refuses it either way (VULN-0067), this
 * is so the page does not ask.
 */

export const VIEW_ONLY_ATTRIBUTE = "data-polaris-view-only";

export function viewingAsSomebody(): boolean {
    return typeof document !== "undefined" && document.querySelector(`[${VIEW_ONLY_ATTRIBUTE}]`) !== null;
}
