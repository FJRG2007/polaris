/**
 * Whether this tab's code is known to be behind the server: a newer build was
 * confirmed (`new-build`), or its data was drawn by the loaded code
 * (`hard-navigation-guard`). A render that fails after that is the update's
 * doing (`use-stale-recovery`).
 */

let skewed = false;

export function noteSkew(): void {
    skewed = true;
}

export function runningSkewed(): boolean {
    return skewed;
}
