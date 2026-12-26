/** Badge tones and links the Security screens share. */

import type { BadgeProps } from "@polaris/ui";

export function severityVariant(severity: string): BadgeProps["variant"] {
    if (severity === "critical" || severity === "high") return "danger";
    return severity === "medium" ? "warning" : "neutral";
}

export function riskVariant(level: string): BadgeProps["variant"] {
    if (level === "high") return "danger";
    return level === "moderate" ? "warning" : "success";
}

/** The file on GitHub at the commit it was read at. */
export function fileUrl(
    repoFullName: string,
    sha: string | null,
    path: string,
    line?: number
): string {
    const file = path.split("/").map(encodeURIComponent).join("/");
    return `https://github.com/${repoFullName}/blob/${sha ?? "HEAD"}/${file}${line ? `#L${line}` : ""}`;
}

export const cweUrl = (cwe: number) => `https://cwe.mitre.org/data/definitions/${cwe}.html`;
