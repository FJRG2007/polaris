/**
 * The phone app's word about itself on the end of the WebView's user-agent
 * (`mobile/android` AppAgent, `mobile/ios` WebViewController).
 */
export const APP_MARKER = / PolarisMobile\/[\d.]+(?: \([^)]*\))?/;

/** The WebView's own user-agent: the app's with its marker taken off. */
export function withoutAppMarker(userAgent: string): string {
    return userAgent.replace(APP_MARKER, "");
}
