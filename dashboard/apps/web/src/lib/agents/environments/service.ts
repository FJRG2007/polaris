/**
 * The doors to Code environments - the settings screen, the REST API, the MCP
 * tools - share these: who the caller is to the store, the write budget, and a
 * refusal in a sentence for the callers that read English (the API and the
 * tools; the screen reads its own words from the catalogs).
 *
 * Server-only.
 */

import { rateLimit } from "@/lib/rate-limit-service";
import type { EnvironmentActor, EnvironmentView, StoreRefusal } from "./store";
import type { EnvironmentIssue } from "./schema";

/** Changes one account may make in a minute, through every door together. */
export const WRITES_PER_MINUTE = 30;

/** A key or a tool call: the organization's only with that scope on the key. */
export function actorForScopes(userId: string, scopes: readonly string[]): EnvironmentActor {
    return { userId, manageOrganization: scopes.includes("agents.environments") };
}

/** Whether this account may make another change now. */
export async function mayWrite(userId: string): Promise<boolean> {
    return (await rateLimit(`agent-environments:${userId}`, WRITES_PER_MINUTE, 60_000)).ok;
}

/** One issue as a short English line, for the API and the tools. */
export function issueText(issue: EnvironmentIssue): string {
    const where = issue.at ? `${issue.field} (${issue.at})` : issue.field;
    const said: Record<EnvironmentIssue["problem"], string> = {
        required: "is required",
        tooLong: "is too long",
        tooMany: "has too many entries",
        control: "contains a control character",
        hostShape: "is not a host name, like api.example.com",
        hostWildcard: "may not be a wildcard; list each host",
        hostAddress: "may not be an IP address; list its host name",
        hostInternal: "names a private network, which a session never reaches",
        duplicate: "is listed twice, or as both a variable and a secret",
        nameShape: "must be letters, digits and underscores, not starting with a digit",
        reserved: "is a name Polaris sets itself",
        line: "is not a NAME=value line",
        unclosed: "opens a quote it never closes",
        repoShape: "is not a repository, like owner/name",
        headerShape: "is not a header name, like Authorization",
        headerReserved: "names a header that belongs to the connection, which cannot carry a secret",
        prefixShape: "must be one word, like Bearer, or empty",
        hostNotAllowed: "is bound to a host this environment never lets a session reach"
    };
    return `${where} ${said[issue.problem]}`;
}

/** A store refusal as an HTTP status and a sentence. */
export function refusalAnswer(refusal: StoreRefusal | { problem: "notContainer" }): { status: number; message: string } {
    switch (refusal.problem) {
        case "issues":
            return { status: 400, message: refusal.issues.slice(0, 10).map(issueText).join("; ") };
        case "notFound":
            // i18n-ignore: API and tool answers, in English like the rest of the API
            return { status: 404, message: "No environment with that id that this key can use." };
        case "forbidden":
            return {
                status: 403,
                // i18n-ignore: API and tool answers, in English like the rest of the API
                message: "Only an administrator, or a key with agents.environments, may change the organization's environments."
            };
        case "tooMany":
            // i18n-ignore: API and tool answers, in English like the rest of the API
            return { status: 409, message: "That is as many environments as may be kept. Delete one first." };
        case "nameTaken":
            // i18n-ignore: API and tool answers, in English like the rest of the API
            return { status: 409, message: "An environment with that name already exists." };
        case "secretsUnreadable":
            return {
                status: 409,
                // i18n-ignore: API and tool answers, in English like the rest of the API
                message: "Its stored secrets can no longer be opened (the master key changed). Remove them and enter them again."
            };
        case "inUse":
            return {
                status: 409,
                // i18n-ignore: API and tool answers, in English like the rest of the API
                message: `${refusal.count} session(s) that have not ended run in it. Stop them or move them to another environment first.`
            };
        case "notContainer":
            // i18n-ignore: API and tool answers, in English like the rest of the API
            return { status: 409, message: "Only a session in Polaris's own containers runs in an environment." };
    }
}

/** What the API and the tools answer for one environment. The same fields the
 *  screen reads; secrets by name only (a network secret with its host and
 *  header), as everywhere. */
export function publicEnvironment(view: EnvironmentView) {
    return {
        id: view.id,
        name: view.name,
        description: view.description,
        scope: view.scope,
        networkAccess: view.networkAccess,
        allowedHosts: view.allowedHosts,
        allowPackageManagers: view.allowPackageManagers,
        allowMcpServers: view.allowMcpServers,
        variables: view.variables,
        secretNames: view.secretNames,
        networkSecrets: view.networkSecrets,
        setupScript: view.setupScript,
        repositories: view.repositories,
        isDefault: view.isDefault,
        canEdit: view.canEdit,
        updatedAt: view.updatedAt
    };
}
