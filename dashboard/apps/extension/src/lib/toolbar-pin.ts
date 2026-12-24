/**
 * Whether Polaris sits on the toolbar, and how to put it there when it does not.
 *
 * No browser lets an extension pin itself. What each one offers instead:
 *
 * - Chromium (Chrome, Brave, Edge, Opera, Vivaldi) pins a newly installed
 *   extension on its own from Chromium 157 (`kExtensionsPinnedByDefault`, on by
 *   default, and a "Pin new extensions" switch in its extensions page). An
 *   earlier version, the switch turned off, or an install that predates it
 *   leaves Polaris under the puzzle piece.
 * - Firefox places the button where the manifest's `default_area` says, once, at
 *   install (`wxt.config.ts` asks for the toolbar). Somebody can move it after.
 * - Both say whether it is pinned now (`action.getUserSettings().isOnToolbar`,
 *   Chrome 91 and Firefox 116) and, on newer versions, when that changes
 *   (`onUserSettingsChanged`, Chrome 130 and Firefox 142). Neither has a setter.
 *
 * So the popup shows how to pin it while it is not pinned, and stops the moment
 * it is. Pure: the action namespace is handed in, so this runs in a test.
 */

/** The part of `action` (or Firefox's `browserAction`) this reads. */
export interface ToolbarActionApi {
    getUserSettings?: () => Promise<{ isOnToolbar?: boolean }>;
    onUserSettingsChanged?: {
        addListener: (listener: (change: { isOnToolbar?: boolean }) => void) => void;
        removeListener: (listener: (change: { isOnToolbar?: boolean }) => void) => void;
    };
}

/** Whether the button is on the toolbar, or null where the browser does not say. */
export async function readPinned(api: ToolbarActionApi | undefined): Promise<boolean | null> {
    try {
        const settings = await api?.getUserSettings?.();
        return typeof settings?.isOnToolbar === "boolean" ? settings.isOnToolbar : null;
    } catch {
        return null;
    }
}

/**
 * Calls back with each change to the pin, and returns what stops it. Where the
 * browser has no change event, the pin is read again whenever `refocus` fires
 * (the popup handing in its window's focus), which is when somebody comes back
 * from the puzzle menu.
 */
export function followPinned(
    api: ToolbarActionApi | undefined,
    onChange: (pinned: boolean) => void,
    refocus?: (read: () => void) => () => void
): () => void {
    const event = api?.onUserSettingsChanged;
    if (event) {
        const listener = (change: { isOnToolbar?: boolean }): void => {
            if (typeof change.isOnToolbar === "boolean") onChange(change.isOnToolbar);
        };
        event.addListener(listener);
        return () => event.removeListener(listener);
    }
    if (!refocus) return () => {};
    return refocus(() => {
        void readPinned(api).then((pinned) => {
            if (pinned !== null) onChange(pinned);
        });
    });
}

/** Which set of steps a browser's toolbar takes. Edge calls pinning "Show in
 *  toolbar" and draws an eye rather than a pin; Firefox pins from a right-click. */
export type PinSteps = "chromium" | "edge" | "firefox";

export function pinStepsFor(target: string | undefined, chromiumName: string): PinSteps {
    if (target === "firefox") return "firefox";
    return chromiumName === "Edge" ? "edge" : "chromium";
}

/** The hint is shown only when the browser said the button is not pinned, and
 *  nobody closed it. A browser that does not say gets no hint rather than one
 *  that may be wrong. */
export function showPinHint(pinned: boolean | null, dismissed: boolean): boolean {
    return pinned === false && !dismissed;
}
