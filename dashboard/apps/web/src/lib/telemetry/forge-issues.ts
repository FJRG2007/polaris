/**
 * Turning an error into an issue on GitHub, GitLab or Gitea, or pointing it at
 * one that already exists.
 *
 * Filed with the account of the person asking, from the connections they already
 * have, so nothing is written anywhere they could not write themselves.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { parseGithubRepo } from "@/lib/telemetry/repo-address";
import { createForgeIssue, ForgeError } from "@/lib/forges/client";
import { forgeRepoList, forgeRepository } from "@/lib/forges/access";
import { githubTokenForUser, listReposForUser } from "@/lib/github-access";

/** A link to an issue (or GitLab work item) on a Git server. */
export const issueUrlSchema = z
    .string()
    .trim()
    .url()
    .max(500)
    .regex(/^https?:\/\/[^?#\s@]+\/(issues|work_items)\/\d+\/?$/);

export interface IssueRepo {
    readonly name: string;
    readonly url: string;
}

/** Every repository this person's connections reach, and whether they have any. */
export async function issueRepos(userId: string): Promise<IssueRepo[]> {
    const [github, forges] = await Promise.all([
        listReposForUser(userId).catch(() => []),
        forgeRepoList(userId).catch(() => ({ repos: [] }))
    ]);
    return [
        ...github.map((repo) => ({ name: repo.fullName, url: `https://github.com/${repo.fullName}` })),
        // Bitbucket no longer has issues to file.
        ...forges.repos.filter((repo) => repo.host !== "bitbucket").map((repo) => ({ name: repo.fullName, url: repo.url }))
    ];
}

export class IssueRefusal extends Error {
    public constructor(public readonly reason: "noAccount" | "refused") {
        super(reason);
        this.name = "IssueRefusal";
    }
}

const githubAnswer = z.object({ html_url: z.string().url() });

/** File an issue and return its address. */
export async function fileIssue(
    userId: string,
    input: { repoUrl: string; title: string; body: string }
): Promise<string> {
    const github = parseGithubRepo(input.repoUrl);
    if (github) {
        const token = await githubTokenForUser(userId, github.owner);
        if (!token) throw new IssueRefusal("noAccount");
        const response = await fetch(`https://api.github.com/repos/${github.owner}/${github.repo}/issues`, {
            method: "POST",
            headers: {
                Accept: "application/vnd.github+json",
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ title: input.title, body: input.body }),
            signal: AbortSignal.timeout(15_000)
        }).catch(() => null);
        const read = response?.ok ? githubAnswer.safeParse(await response.json().catch(() => null)) : null;
        if (!read?.success) throw new IssueRefusal("refused");
        return read.data.html_url;
    }
    const repository = await forgeRepository(userId, input.repoUrl);
    if (!repository?.forge.token) throw new IssueRefusal("noAccount");
    try {
        return await createForgeIssue(repository.forge, repository.path, input.title, input.body);
    } catch (error) {
        if (error instanceof ForgeError) throw new IssueRefusal("refused");
        throw error;
    }
}

/** Most repositories named: past this a project says little about where an error is. */
const NAMED_REPOS = 3;

/**
 * The repositories behind the services a telemetry project reports for. Addresses only:
 * whatever signs in to one is dropped.
 */
export async function projectRepositories(projectId: string): Promise<string[]> {
    const project = await prisma.telemetryProject.findUnique({
        where: { id: projectId },
        select: { deployProjectId: true }
    });
    if (!project?.deployProjectId) return [];
    const apps = await prisma.application.findMany({
        where: { environment: { projectId: project.deployProjectId } },
        select: { sourceConfig: true },
        orderBy: { id: "asc" },
        take: 200
    });
    const found = new Set<string>();
    for (const app of apps) {
        const address = repositoryAddress(app.sourceConfig);
        if (address) found.add(address);
    }
    return [...found].slice(0, NAMED_REPOS);
}

/** `https://github.com/owner/name` out of a service's source, or null. */
export function repositoryAddress(sourceConfig: string): string | null {
    try {
        const { repoUrl } = JSON.parse(sourceConfig) as { repoUrl?: unknown };
        if (typeof repoUrl !== "string" || !/^https?:\/\//i.test(repoUrl.trim())) return null;
        const url = new URL(repoUrl.trim());
        const path = url.pathname.replace(/(?:\.git)?\/*$/, "");
        return path.length > 1 ? `${url.protocol}//${url.host}${path}` : null;
    } catch {
        return null;
    }
}

export interface IssueLink {
    readonly id: string;
    readonly url: string;
}

export async function listLinks(projectId: string, issueId: string): Promise<IssueLink[]> {
    return prisma.telemetryIssueLink.findMany({
        where: { projectId, issueId },
        select: { id: true, url: true },
        orderBy: { createdAt: "asc" },
        take: 50
    });
}

/** Keep a link on an issue of this project. False when the issue is not in it. */
export async function addLink(projectId: string, issueId: string, url: string, userId: string): Promise<boolean> {
    const issue = await prisma.telemetryIssue.findFirst({ where: { id: issueId, projectId }, select: { id: true } });
    if (!issue) return false;
    await prisma.telemetryIssueLink.upsert({
        where: { issueId_url: { issueId, url } },
        create: { projectId, issueId, url, createdById: userId },
        update: {}
    });
    return true;
}

export async function removeLink(projectId: string, id: string): Promise<void> {
    await prisma.telemetryIssueLink.deleteMany({ where: { id, projectId } });
}
