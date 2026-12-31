/**
 * Whether the tag this build reads its CircleCI configuration from exists yet.
 *
 * The publish workflow creates it beside the image, never before it, so a build
 * can run without it for a while. CircleCI takes no jobs from this install until
 * then, and the other members of a group do.
 */

import { CIRCLECI_CONFIG_SOURCE, circleciConfigFile } from "./circleci";

/** A tag never moves, so finding it holds; missing it is asked again soon. */
const FOUND_FOR_MS = 60 * 60_000;
const MISSING_FOR_MS = 5 * 60_000;

let last: { found: boolean; at: number } | null = null;

export async function circleciConfigPublished(now = Date.now()): Promise<boolean> {
    if (last && now - last.at < (last.found ? FOUND_FOR_MS : MISSING_FOR_MS)) return last.found;
    const { tag, path } = CIRCLECI_CONFIG_SOURCE;
    let found = last?.found ?? false;
    try {
        // The file itself rather than the API, which limits anonymous callers.
        const res = await fetch(`https://raw.githubusercontent.com/FJRG2007/polaris/refs/tags/${tag}/${path}`, {
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.timeout(5_000)
        });
        if (res.ok) found = (await res.text()) === circleciConfigFile();
        else if (res.status === 404) found = false;
    } catch {
        // No answer says nothing new about the tag.
    }
    last = { found, at: now };
    return found;
}
