/**
 * The change that makes a repository's workflow follow the choice made on the
 * Runners screen: a `polaris-pick` job, and `runs-on` on the chosen jobs reading
 * its answer.
 *
 * Spliced into the text by the parser's positions rather than re-written from the
 * parsed tree, so the diff the operator reads is the lines that change and every
 * comment stays where it was.
 */

import { isMap, isScalar, isSeq, parseDocument } from "yaml";

export const PICK_JOB = "polaris-pick";
export const PICK_ACTION = "./.github/actions/polaris-runner";

/** Where the deciding job itself runs: the runner `POLARIS_QUICK` names, which
 *  Polaris sets while the repository prefers its own servers, and otherwise
 *  GitHub's machines. The conditions are the pick action's `trusted`: nothing a
 *  stranger wrote is ever sent to an own machine. */
export const PICK_RUNS_ON =
    "${{ (github.event_name == 'workflow_dispatch'" +
    " || (github.event_name == 'push' && (startsWith(github.ref, 'refs/tags/')" +
    " || github.ref == format('refs/heads/{0}', github.event.repository.default_branch)))" +
    " || (github.event_name == 'pull_request'" +
    " && github.event.pull_request.head.repo.full_name == github.repository" +
    " && github.event.pull_request.base.repo.full_name == github.repository" +
    " && github.event.pull_request.user.type == 'User'" +
    " && contains(fromJSON('[\"OWNER\",\"MEMBER\",\"COLLABORATOR\"]'), github.event.pull_request.author_association)))" +
    " && vars.POLARIS_QUICK || 'ubuntu-latest' }}";

/** Why a job is left on GitHub's machines. */
export type SkipReason = "notLinux" | "engine" | "reusable";

export interface WorkflowPlan {
    /** Why the whole file is left alone, or null. */
    readonly refused: "untrustedTrigger" | "unreadable" | null;
    readonly adopted: boolean;
    readonly eligible: readonly string[];
    readonly skipped: ReadonlyArray<{ job: string; reason: SkipReason }>;
}

/** Steps and settings a runner with no container engine cannot serve. */
const NEEDS_ENGINE = /uses:\s*docker\/|(^|[\s|;&])docker\s+(build|buildx|run|compose|push)\b/m;

const PICK_JOB_YAML = `# Where the jobs that need it run: GitHub's machines or this repository's
# Polaris runners. Chosen in Polaris under Apps > Runners.
${PICK_JOB}:
  runs-on: ${PICK_RUNS_ON}
  timeout-minutes: 5
  permissions:
    contents: read
    actions: read
  outputs:
    label: \${{ steps.pick.outputs.label }}
    vm_label: \${{ steps.pick.outputs.vm_label }}
  steps:
    - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      with:
        sparse-checkout: .github/actions
        persist-credentials: false
    - id: pick
      uses: ${PICK_ACTION}
      with:
        choice: \${{ vars.POLARIS_CI }}`;

function parse(text: string) {
    const doc = parseDocument(text);
    const jobs = doc.errors.length === 0 ? doc.get("jobs") : null;
    return isMap(jobs) ? { doc, jobs } : null;
}

/** A pick job written before it could run on an own server, brought up to date.
 *  The same text back when there is none, or somebody chose its machine. */
export function upgradePickJob(text: string): string {
    const job = parse(text)?.jobs.get(PICK_JOB);
    if (!isMap(job) || !text.includes(PICK_ACTION)) return text;
    const runsOn = job.get("runs-on", true);
    if (!isScalar(runsOn) || runsOn.value !== "ubuntu-latest" || !runsOn.range) return text;
    return text.slice(0, runsOn.range[0]) + PICK_RUNS_ON + text.slice(runsOn.range[1]);
}

/** `vm`: the repository has a virtual-machine pool, which has a container engine
 *  of its own, so jobs that need one can move too. */
export function planWorkflow(text: string, vm = false): WorkflowPlan {
    const none = { eligible: [], skipped: [] };
    const parsed = parse(text);
    if (!parsed) return { refused: "unreadable", adopted: false, ...none };
    const adopted = text.includes(PICK_ACTION);
    // Events that run with the repository's own rights over a stranger's code.
    const on = String(JSON.stringify(parsed.doc.toJS().on ?? ""));
    if (/pull_request_target|workflow_run/.test(on)) return { refused: "untrustedTrigger", adopted, ...none };

    const eligible: string[] = [];
    const skipped: Array<{ job: string; reason: SkipReason }> = [];
    for (const pair of parsed.jobs.items) {
        const id = String(isScalar(pair.key) ? pair.key.value : pair.key);
        const job = pair.value;
        if (id === PICK_JOB || !isMap(job)) continue;
        if (job.has("uses")) {
            skipped.push({ job: id, reason: "reusable" });
            continue;
        }
        const runsOn = job.get("runs-on");
        if (typeof runsOn !== "string" || !/^ubuntu-[a-z0-9.]+$/.test(runsOn)) {
            // Already reading the pick's answer is not something to report.
            if (!String(runsOn).includes("needs.")) skipped.push({ job: id, reason: "notLinux" });
            continue;
        }
        const range = job.range;
        const body = range ? text.slice(range[0], range[2]) : "";
        if (!vm && needsEngine(job, body)) {
            skipped.push({ job: id, reason: "engine" });
            continue;
        }
        eligible.push(id);
    }
    return { refused: null, adopted, eligible, skipped };
}

function needsEngine(job: { has(key: string): boolean }, body: string): boolean {
    return job.has("container") || job.has("services") || NEEDS_ENGINE.test(body);
}

/** The workflow with `chosen` jobs (only eligible ones count) moved onto the
 *  pick. The same text back when there is nothing to change. */
export function adoptWorkflow(text: string, chosen: readonly string[], vm = false): string {
    const plan = planWorkflow(text, vm);
    const parsed = parse(text);
    const wanted = plan.eligible.filter((id) => chosen.includes(id));
    if (plan.refused || !parsed || wanted.length === 0) return text;

    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const edits: Array<{ from: number; to: number; put: string }> = [];
    const lineStart = (at: number) => text.lastIndexOf("\n", at - 1) + 1;
    const columnOf = (at: number) => at - lineStart(at);

    for (const pair of parsed.jobs.items) {
        if (!isScalar(pair.key) || !wanted.includes(String(pair.key.value)) || !isMap(pair.value)) continue;
        const runsOn = pair.value.items.find((item) => isScalar(item.key) && item.key.value === "runs-on");
        if (!runsOn || !isScalar(runsOn.key) || !isScalar(runsOn.value) || !runsOn.value.range || !runsOn.key.range) {
            continue;
        }
        const hosted = String(runsOn.value.value);
        const range = pair.value.range;
        // A job that needs a container engine only ever goes to a virtual machine.
        const engine = range ? needsEngine(pair.value, text.slice(range[0], range[2])) : false;
        const output = engine ? "vm_label" : "label";
        edits.push({
            from: runsOn.value.range[0],
            to: runsOn.value.range[1],
            put: `\${{ needs.${PICK_JOB}.outputs.${output} || '${hosted}' }}`
        });

        const needs = pair.value.get("needs", true);
        if (needs === undefined) {
            const at = lineStart(runsOn.key.range[0]);
            const indent = " ".repeat(columnOf(runsOn.key.range[0]));
            edits.push({ from: at, to: at, put: `${indent}needs: ${PICK_JOB}${eol}` });
        } else if (isScalar(needs) && needs.range) {
            edits.push({ from: needs.range[0], to: needs.range[1], put: `[${String(needs.value)}, ${PICK_JOB}]` });
        } else if (isSeq(needs) && needs.range) {
            if (needs.flow) {
                const close = text.lastIndexOf("]", needs.range[1]);
                edits.push({ from: close, to: close, put: `, ${PICK_JOB}` });
            } else {
                const last = needs.items.at(-1);
                if (isScalar(last) && last.range) {
                    const indent = " ".repeat(columnOf(last.range[0]) - 2);
                    edits.push({ from: last.range[1], to: last.range[1], put: `${eol}${indent}- ${PICK_JOB}` });
                }
            }
        }
    }

    const first = parsed.jobs.items[0];
    if (!plan.adopted && !parsed.jobs.has(PICK_JOB) && first && isScalar(first.key) && first.key.range) {
        const at = lineStart(first.key.range[0]);
        const indent = " ".repeat(columnOf(first.key.range[0]));
        // Comments above the first job belong to it, so the new one goes above them.
        let above = at;
        while (above > 0) {
            const previous = lineStart(above - 1);
            if (!text.slice(previous, above).trim().startsWith("#")) break;
            above = previous;
        }
        const block = PICK_JOB_YAML.split("\n")
            .map((line) => indent + line)
            .join(eol);
        edits.push({ from: above, to: above, put: `${block}${eol}${eol}` });
    }

    const out = edits
        .sort((a, b) => b.from - a.from)
        .reduce((done, edit) => done.slice(0, edit.from) + edit.put + done.slice(edit.to), text);
    // A pick job written before virtual machines existed does not pass their label on.
    if (!out.includes(`.outputs.vm_label ||`) || out.includes("steps.pick.outputs.vm_label")) return out;
    return out.replace(/^([ \t]*)label: \$\{\{ steps\.pick\.outputs\.label \}\}/m, (line, indent) =>
        `${line}${eol}${indent}vm_label: \${{ steps.pick.outputs.vm_label }}`
    );
}
