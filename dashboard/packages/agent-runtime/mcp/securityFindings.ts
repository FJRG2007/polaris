/**
 * How a security finding leaves a run: typed fields, checked against the
 * checkout before they are sent.
 *
 * A Polaris addition, not upstream. The agent's verifier decides whether a
 * finding is real; this tool re-opens the cited file and refuses one whose
 * quoted code is not at the cited line, so an invented location never reaches
 * the dashboard. The quote itself is never sent: only its hash, which is what
 * identifies the finding from one scan to the next.
 */

import { type } from "arktype";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { apiFetch } from "../utils/apiFetch.ts";
import { primaryRepoState } from "../toolState.ts";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import {
  cappedSeverity,
  EXPLOITABILITY,
  REACHABILITY,
  SECURITY_CATEGORIES,
  SECURITY_RISK_LEVELS,
  SECURITY_SEVERITIES,
  SURFACE_EXPOSURES,
} from "../utils/securityFindings.ts";
import { execute, tool } from "./shared.ts";
import type { ToolContext } from "./server.ts";

const Location = type({
  path: "string > 0",
  line: "number.integer > 0",
  "note?": "string",
});

const FindingParams = type({
  title: type.string.describe("one line naming the problem"),
  explanation: type.string.describe("what an attacker does, step by step, and why the code allows it (markdown)"),
  category: type.enumerated(...SECURITY_CATEGORIES),
  severity: type.enumerated(...SECURITY_SEVERITIES),
  reachability: type
    .enumerated(...REACHABILITY)
    .describe("who can reach the flaw: external (untrusted network input), internal (signed-in or internal caller), none"),
  exploitability: type.enumerated(...EXPLOITABILITY),
  "cwe?": type("number.integer > 0").describe("the CWE number, e.g. 79"),
  path: type.string.describe("repository-relative file of the flaw"),
  line: "number.integer > 0",
  quote: type.string.describe("the code at that line, copied exactly; checked against the file, never stored"),
  "attack_path?": Location.array().describe("the other places the attack passes through, in order"),
  blast_radius: type({
    "dependencies?": "string[]",
    "consumers?": "string[]",
    "tests?": "string[]",
    "sensitive_paths?": "string[]",
  }).describe("what the flawed code connects to"),
  "suggested_fix?": type.string.describe("a unified diff that fixes it"),
  fix_prompt: type.string.describe("instructions another agent can follow to fix it"),
  verification: type({
    verdict: "'confirmed'",
    evidence: "string > 0",
  }).describe("the verifier's verdict after reopening the code and looking for safeguards elsewhere"),
});

export const SecurityFindingsParams = type({
  risk: type({
    level: type.enumerated(...SECURITY_RISK_LEVELS),
    reason: "string > 0",
  }).describe("how much this change or codebase reaches trust boundaries and security controls"),
  findings: FindingParams.array(),
  "resolved?": type({ id: "string > 0", evidence: "string > 0" })
    .array()
    .describe("known findings from the request that the current code no longer has"),
  "attack_surface?": type({
    kind: type.string.describe("e.g. http route, webhook, queue consumer, cli, file upload"),
    name: "string > 0",
    path: "string > 0",
    "line?": "number.integer > 0",
    exposure: type.enumerated(...SURFACE_EXPOSURES),
  })
    .array()
    .describe("entry points into the code; deep scans report them"),
  "complete?": type("boolean").describe("true on the last call of a scan"),
});

/** How far from the cited line the quote may sit. */
const LINE_SLACK = 3;
const FILE_MAX = 2_000_000;
const PER_CALL = 25;

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/** Null when the quoted code is at the cited line of a file inside the
 *  checkout, else why the finding is refused. */
export async function checkCitation(
  repoDir: string,
  finding: { path: string; line: number; quote: string }
): Promise<string | null> {
  const quote = flat(finding.quote);
  if (quote.length < 4) return "the quote is too short to identify the code";
  if (isAbsolute(finding.path)) return "the path must be relative to the repository";
  let text: string;
  try {
    const [root, file] = await Promise.all([realpath(repoDir), realpath(join(repoDir, finding.path))]);
    const inside = relative(root, file);
    if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
      return "the path leaves the repository";
    }
    if ((await stat(file)).size > FILE_MAX) return "the file is too large to check";
    text = await readFile(file, "utf8");
  } catch {
    return "there is no such file";
  }
  const lines = text.split("\n");
  if (finding.line > lines.length) return "the file has no such line";
  const span = finding.quote.trim().split("\n").length;
  const window = lines.slice(Math.max(0, finding.line - 1 - LINE_SLACK), finding.line - 1 + span + LINE_SLACK);
  return flat(window.join("\n")).includes(quote) ? null : "the quoted code is not at that line";
}

export const quoteHash = (quote: string) => createHash("sha256").update(flat(quote)).digest("hex");

async function headSha(dir: string): Promise<string | null> {
  try {
    const { stdout } = await promisify(execFile)("git", ["-C", dir, "rev-parse", "HEAD"]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export function ReportSecurityFindingsTool(ctx: ToolContext) {
  return tool({
    name: "report_security_findings",
    mutates: true,
    description: [
      "Record verified security findings in Polaris. Nothing is posted to GitHub.",
      "Report only findings a verifier confirmed by reopening the code. Each one is re-checked here: the quote must be at the cited line.",
      `Send at most ${PER_CALL} findings per call; set complete on the last call. Never put a secret's value in any field.`,
    ].join("\n"),
    parameters: SecurityFindingsParams,
    execute: execute(async (params: typeof SecurityFindingsParams.infer) => {
      if (!ctx.apiToken) throw new Error("this run has no connection to Polaris");
      if (params.findings.length > PER_CALL) throw new Error(`at most ${PER_CALL} findings per call`);
      const repoDir = primaryRepoState(ctx.toolState).dir;
      const rejected: { title: string; reason: string }[] = [];
      const accepted: unknown[] = [];
      for (const { quote, severity, ...finding } of params.findings) {
        const reason = await checkCitation(repoDir, { path: finding.path, line: finding.line, quote });
        if (reason) {
          rejected.push({ title: finding.title, reason });
          continue;
        }
        accepted.push({
          ...finding,
          severity: cappedSeverity(severity, finding.reachability),
          quote_hash: quoteHash(quote),
        });
      }
      const response = await apiFetch({
        path: "/api/security-findings",
        method: "POST",
        headers: { authorization: `Bearer ${ctx.apiToken}`, "content-type": "application/json" },
        body: JSON.stringify({
          ...params,
          findings: accepted,
          head_sha: await headSha(repoDir),
          // A call with refused findings is not the last word on the scan.
          complete: params.complete === true && rejected.length === 0,
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        throw new Error(`Polaris refused the findings (${response.status}): ${(await response.text()).slice(0, 500)}`);
      }
      return { recorded: accepted.length, rejected };
    }),
  });
}
