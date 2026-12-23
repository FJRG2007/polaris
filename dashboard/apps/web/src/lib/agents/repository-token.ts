import * as scoping from "@/lib/github-installation-scope";
import { githubAppInstallationToken, GitHubStatusError } from "@/lib/github-service";

export class RepositoryTokenRefusal extends Error {
    /** The sentence the run is told: written for the reader here, never an internal error. */
    readonly sentence: string;

    constructor(
        message: string,
        readonly retryable: boolean
    ) {
        super(message);
        this.sentence = message;
        this.name = "RepositoryTokenRefusal";
    }
}

/**
 * An installation token for one repository, or a refusal a person can act on: an
 * owner without the App and a repository the installation does not reach (GitHub
 * answers 422) are an administrator's to change, anything else is worth retrying.
 */
export async function repositoryToken(
    repoFullName: string,
    permissions: scoping.InstallationScope["permissions"]
): Promise<string> {
    const scoped = scoping.repositoryScope(repoFullName, permissions);
    if (!scoped)
        throw new RepositoryTokenRefusal(
            `Polaris cannot read ${repoFullName} as a GitHub repository name.`,
            false
        );
    let token: string | null;
    try {
        token = await githubAppInstallationToken(scoped.owner, scoped.scope);
    } catch (error) {
        console.error(`[agents] scoped token for ${repoFullName}:`, error);
        if (error instanceof GitHubStatusError && error.status === 422)
            throw new RepositoryTokenRefusal(
                `The GitHub App installed on ${scoped.owner} does not reach ${repoFullName}. The administrators have to add it to the installation.`,
                false
            );
        throw new RepositoryTokenRefusal(
            `GitHub did not hand Polaris a token for ${repoFullName}. Try again in a moment.`,
            true
        );
    }
    if (!token)
        throw new RepositoryTokenRefusal(
            `Polaris has no GitHub App installation for ${scoped.owner}. An administrator connects one under Integrations.`,
            false
        );
    return token;
}
