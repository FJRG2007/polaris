import { ownTrackerKey, PRIVATE_PATHS } from "@/lib/analytics-own-tracker";

/**
 * Polaris' own visits, measured by the Analytics project named Polaris.
 *
 * Async and meant to sit inside a Suspense boundary, so the page never waits on
 * it. Renders nothing while the project is switched off or its record cannot be
 * read - measuring is never allowed to be the reason a screen fails.
 */
export async function OwnTracker({ user }: { user?: { id: string; name: string } } = {}) {
    const key = await ownTrackerKey().catch(() => null);
    if (!key) return null;
    // The signed-in account, so Polaris's own visitors are its people and not
    // anonymous browsers. Never set while an administrator views as somebody
    // (the layout does not draw this then).
    return (
        <script
            defer
            src="/analytics.js"
            data-key={key}
            data-private-paths={PRIVATE_PATHS.join(",")}
            data-user-id={user?.id}
            data-user-name={user?.name || undefined}
        />
    );
}
