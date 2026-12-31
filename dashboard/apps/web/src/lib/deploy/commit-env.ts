/**
 * What a release says about the code it was made from, so a program can show its
 * own version or tag its errors with it. Pure.
 */

export function commitEnv(from: {
    readonly commitSha: string | null;
    readonly branch?: string | null;
}): Record<string, string> {
    return {
        ...(from.commitSha ? { POLARIS_GIT_COMMIT_SHA: from.commitSha } : {}),
        ...(from.branch ? { POLARIS_GIT_BRANCH: from.branch } : {})
    };
}
