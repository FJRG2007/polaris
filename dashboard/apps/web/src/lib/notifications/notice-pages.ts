/**
 * Polaris's own screens a notice may be set to open: what the app switcher and
 * the rails list, and nothing typed. Client-safe.
 */

import { APP_SECTIONS, POLARIS_APPS } from "@/lib/apps";

/** Whether `href` is one of the screens the navigation declares. */
export function isNoticePage(href: string): boolean {
    return (
        POLARIS_APPS.some((app) => app.href === href) ||
        Object.values(APP_SECTIONS).some((sections) => sections.some((section) => section.href === href))
    );
}
