import { primaryRepoState, type ToolState } from "../toolState.ts";
import { getApiUrl } from "./apiUrl.ts";
import { buildPolarisFooter } from "./buildPolarisFooter.ts";
import { log } from "./cli.ts";
import { createOctokit, parseRepoContext } from "./github.ts";
import { deleteProgressCommentApi, updateProgressComment } from "./progressComment.ts";
import { getGitHubInstallationToken, getMcpTokenRefresh } from "./token.ts";

interface ReportErrorParams {
  toolState: ToolState;
  error: string;
  title?: string;
  /**
   * When the run has no pre-existing progress comment to update (silent
   * IncrementalReview / pull_request_synchronize, mode-less polls), create
   * a fresh issue comment on the primary repo state's `issueNumber` instead of returning
   * silently. Used for terminal errors (BillingError, TransientError) where
   * the GH job summary is the only other surface and most users never open
   * it. see #775.
   */
  createIfMissing?: boolean;
}

/**
 * Set by the Polaris server on the runs it starts itself: the server keeps one
 * status comment on the pull request and says there why a run failed, so the
 * run posting its own failure comment would only put a second one beside it.
 */
export function serverOwnsStatusComment(): boolean {
  return process.env.POLARIS_STATUS_COMMENT === "1";
}

export async function reportErrorToComment(ctx: ReportErrorParams): Promise<void> {
  if (serverOwnsStatusComment()) {
    // The run's own progress comment would be left saying it is working, or
    // carry a second failure notice: it goes, and the status comment speaks.
    const comment = ctx.toolState.progressComment;
    if (!comment) return;
    const repoContext = parseRepoContext();
    const octokit = createOctokit(getGitHubInstallationToken(), getMcpTokenRefresh());
    try {
      await deleteProgressCommentApi(
        { octokit, owner: repoContext.owner, repo: repoContext.name },
        comment
      );
    } catch (error) {
      log.warning(
        `[errorReport] progress comment delete failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    ctx.toolState.progressComment = null;
    return;
  }
  const formattedError = ctx.title ? `${ctx.title}\n\n${ctx.error}` : ctx.error;

  const repoContext = parseRepoContext();
  const octokit = createOctokit(getGitHubInstallationToken(), getMcpTokenRefresh());
  const runId = process.env.GITHUB_RUN_ID
    ? Number.parseInt(process.env.GITHUB_RUN_ID, 10)
    : undefined;

  const customParts: string[] = [];
  if (runId) {
    const apiUrl = getApiUrl();
    customParts.push(
      `[Rerun failed job ➔](${apiUrl}/trigger/${repoContext.owner}/${repoContext.name}/${runId}?action=rerun)`
    );
  }

  const footer = buildPolarisFooter({
    triggeredBy: true,
    workflowRun: runId ? { owner: repoContext.owner, repo: repoContext.name, runId } : undefined,
    customParts,
    model: ctx.toolState.model,
    fallbackFrom: ctx.toolState.modelFallback?.from,
  });

  const body = `${formattedError}${footer}`;

  const comment = ctx.toolState.progressComment;
  if (comment) {
    await updateProgressComment(
      { octokit, owner: repoContext.owner, repo: repoContext.name },
      comment,
      body
    );
    ctx.toolState.wasUpdated = true;
    return;
  }

  // silent triggers (pull_request_synchronize IncrementalReview, etc.)
  // intentionally have no progress comment. for terminal errors that need
  // user action - billing exhaustion, transient billing-service outage -
  // surface a fresh issue comment instead of leaving the GH job summary as
  // the only signal. see #775.
  if (!ctx.createIfMissing) return;
  const issueNumber = primaryRepoState(ctx.toolState).issueNumber;
  if (!issueNumber) return;

  try {
    const created = await octokit.rest.issues.createComment({
      owner: repoContext.owner,
      repo: repoContext.name,
      issue_number: issueNumber,
      body,
    });
    ctx.toolState.progressComment = { id: created.data.id, type: "issue" };
    ctx.toolState.wasUpdated = true;
  } catch (error) {
    log.warning(
      `[errorReport] fallback comment create failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}
