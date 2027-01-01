/** The Polar pages drawn beside the workbench's rail and sidebar, by the first
 *  part of their path under /polar. */
const FRAMED = new Set([
    "artifacts",
    "board",
    "code-review",
    "issues",
    "live",
    "reviews",
    "scheduled",
    "sessions",
    "sites"
]);

/** The rail's entry for this address, or null where the page frames itself. */
export function framedPage(pathname: string | null): string | null {
    const [root, section] = (pathname ?? "").split("/").filter(Boolean);
    return root === "polar" && section && FRAMED.has(section) ? `/polar/${section}` : null;
}
