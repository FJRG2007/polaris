import * as scoping from "@/lib/github-installation-scope";
import { githubAppUserTokenFor } from "@/lib/github-access";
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

/**
 * The token a session clones with: the installation's, scoped to the one
 * repository, or the starter's own App sign-in when the installation this
 * instance knows does not cover it. That sign-in is already what the session
 * pushes with, so a repository it reaches is not refused at the clone. The
 * installation's own refusal stands when neither reaches it.
 */
export async function sessionRepositoryToken(
    userId: string | null,
    repoFullName: string,
    permissions: scoping.InstallationScope["permissions"]
): Promise<string> {
    try {
        return await repositoryToken(repoFullName, permissions);
    } catch (error) {
        const [owner, repo] = repoFullName.split("/");
        if (!userId || !owner || !repo || !(error instanceof RepositoryTokenRefusal)) throw error;
        const own = await githubAppUserTokenFor(userId, owner, repo).catch(() => null);
        if (!own) throw error;
        return own;
    }
}
