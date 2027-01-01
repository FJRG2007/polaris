/**
 * Whether nothing a stranger wrote can run: the rule of the pick action
 * (`.github/actions/polaris-runner/pick.mjs`, `trusted`), which runs alone in a
 * repository and so cannot be imported here. A test holds the two to the same
 * answers. A pool's own repository policy is applied on top, never instead.
 */

const WRITERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

export interface TrustFacts {
    readonly event: string;
    readonly ref: string;
    readonly repository: string;
    readonly payload: {
        readonly repository?: { readonly default_branch?: string };
        readonly pull_request?: {
            readonly head?: { readonly repo?: { readonly full_name?: string } | null };
            readonly base?: { readonly repo?: { readonly full_name?: string } | null };
            readonly author_association?: string;
            readonly user?: { readonly type?: string } | null;
        };
    };
}

export function trustedRun({ event, ref, repository, payload }: TrustFacts): boolean {
    if (event === "workflow_dispatch") return true;
    if (event === "push") {
        const main = payload.repository?.default_branch;
        return ref.startsWith("refs/tags/") || (Boolean(main) && ref === `refs/heads/${main}`);
    }
    if (event !== "pull_request") return false;
    const pr = payload.pull_request;
    return (
        Boolean(repository) &&
        pr?.head?.repo?.full_name === repository &&
        pr?.base?.repo?.full_name === repository &&
        WRITERS.has(pr?.author_association ?? "") &&
        pr?.user?.type === "User"
    );
}
