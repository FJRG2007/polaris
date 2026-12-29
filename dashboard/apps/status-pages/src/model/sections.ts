/** A status page's sections, as they appear in its address. */

export const SECTIONS = ["overview", "monitors", "incidents", "maintenance", "settings"] as const;
export type Section = (typeof SECTIONS)[number];

export function sectionPath(pageId: string, section: Section): string {
    return section === "overview" ? `/status-pages/${pageId}` : `/status-pages/${pageId}/${section}`;
}
