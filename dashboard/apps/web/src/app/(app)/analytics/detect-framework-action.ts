"use server";

/** Reads a deployed service's repository to say which setup steps fit it. */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { siteAccess } from "./site-access";
import { userHasManage } from "@/lib/session";
import { requireAnalyticsReader } from "./reader";
import { parseGithubRepo } from "@/lib/repo-reference";
import { githubTokenForUser } from "@/lib/github-access";
import { readGithubRepoSetup } from "@/lib/github-service";
import { frameworkFromDetected, type TrackerFramework } from "./site-input";

const scopeSchema = z.object({ scopeType: z.literal("application"), scopeId: z.string().min(1).max(64) });

/**
 * The setup variant a deployed service's own repository calls for, read as the
 * person asking. Null when it is not a GitHub repository or nothing is recognized.
 */
export async function detectSiteFrameworkAction(input: unknown): Promise<{ framework: TrackerFramework | null }> {
    const { user } = await requireAnalyticsReader();
    const parsed = scopeSchema.safeParse(input);
    if (!parsed.success) return { framework: null };
    const access = await siteAccess(user.id, await userHasManage(user, "system.manage"), "application", parsed.data.scopeId);
    if (!access) return { framework: null };
    const app = await prisma.application.findUnique({
        where: { id: parsed.data.scopeId },
        select: { sourceType: true, sourceConfig: true, deployBranch: true }
    });
    if (!app) return { framework: null };
    const config = z
        .object({ repoUrl: z.string().optional(), image: z.string().optional(), branch: z.string().optional(), rootDirectory: z.string().optional() })
        .safeParse(parseJson(app.sourceConfig));
    if (!config.success) return { framework: null };
    if (/(^|\/)wordpress([:@]|$)/i.test(config.data.image ?? "")) return { framework: "wordpress" };
    const repo = config.data.repoUrl ? parseGithubRepo(config.data.repoUrl) : null;
    const branch = app.deployBranch ?? config.data.branch;
    if (!repo || !branch) return { framework: null };
    const setup = await readGithubRepoSetup(
        repo.owner,
        repo.repo,
        branch,
        config.data.rootDirectory ?? "",
        await githubTokenForUser(user.id, repo.owner)
    ).catch(() => null);
    return { framework: frameworkFromDetected(setup?.framework ?? null) };
}

/** Stored JSON, anything unreadable read as nothing. */
function parseJson(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}
