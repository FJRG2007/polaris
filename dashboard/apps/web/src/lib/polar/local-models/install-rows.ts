/**
 * The rows of a computer's model list: every catalogue model with the variant
 * that suits that computer, what the estimate says of it, and where it stands
 * there (installed, pulling, paused, failed, or not yet). Shared by the
 * screen and its tests; pure, so it runs on the client.
 */

import * as core from "@polaris/core";

export type InstallRowState =
    | { readonly kind: "available" }
    | { readonly kind: "installed"; readonly tag: string }
    | { readonly kind: "pulling"; readonly tag: string; readonly percent: number | null }
    | { readonly kind: "paused"; readonly tag: string }
    | { readonly kind: "failed"; readonly tag: string; readonly code: core.LocalJob["code"] };

export interface InstallRow {
    readonly model: core.CatalogueModel;
    /** The variant to install, or the one already there. */
    readonly variant: core.ModelVariant;
    /** Null while the computer has not reported its hardware. */
    readonly estimate: core.FitEstimate | null;
    readonly state: InstallRowState;
}

export interface InstallFacts {
    readonly hardware: core.LocalHardware | null;
    readonly jobs: readonly core.LocalJob[];
    readonly installed: readonly string[];
}

/** A job's share done, 0 to 100, or null when it has no size yet. Pure. */
export function jobPercent(job: Pick<core.LocalJob, "received" | "total">): number | null {
    if (!job.total || job.received === undefined) return null;
    return Math.min(100, Math.floor((job.received / job.total) * 100));
}

function stateOf(model: core.CatalogueModel, facts: InstallFacts): InstallRowState {
    const tags = new Set(model.variants.map((variant) => variant.tag));
    // Ollama names `x:latest` and `x` alike; the catalogue never uses the bare form.
    const present = facts.installed.find((tag) => tags.has(tag));
    const job = [...facts.jobs].reverse().find((one) => one.kind === "pull" && one.tag !== undefined && tags.has(one.tag));
    if (job?.tag && job.step === "pull") return { kind: "pulling", tag: job.tag, percent: jobPercent(job) };
    if (present) return { kind: "installed", tag: present };
    if (job?.tag && job.step === "paused") return { kind: "paused", tag: job.tag };
    if (job?.tag && job.step === "failed") return { kind: "failed", tag: job.tag, code: job.code };
    // Done but not listed yet: the runner announces it on its next look.
    if (job?.tag && job.step === "done") return { kind: "installed", tag: job.tag };
    return { kind: "available" };
}

const ORDER: Record<InstallRowState["kind"], number> = { pulling: 0, paused: 1, failed: 2, installed: 3, available: 4 };

/** Every catalogue model as a row: what is under way first, then what is
 *  installed, then the rest best fit first (`recommendModels`). Without
 *  hardware the smallest variant is offered and the order is the catalogue's
 *  by size. Pure. */
export function installRows(catalogue: core.ModelCatalogue, facts: InstallFacts): InstallRow[] {
    const rows: InstallRow[] = facts.hardware
        ? core.recommendModels(catalogue, facts.hardware).map((one) => ({ ...one, state: stateOf(one.model, facts) }))
        : [...catalogue.models]
              .sort((a, b) => a.params - b.params || a.name.localeCompare(b.name))
              .map((model) => ({
                  model,
                  variant: [...model.variants].sort((a, b) => a.sizeBytes - b.sizeBytes)[0]!,
                  estimate: null,
                  state: stateOf(model, facts)
              }));
    const placed = rows.map((row) => {
        const tag = "tag" in row.state ? row.state.tag : null;
        const variant = tag ? (row.model.variants.find((one) => one.tag === tag) ?? row.variant) : row.variant;
        const estimate = facts.hardware && variant !== row.variant ? core.estimateFit(row.model, variant, facts.hardware) : row.estimate;
        return { ...row, variant, estimate };
    });
    return placed
        .map((row, index) => ({ row, index }))
        .sort((a, b) => ORDER[a.row.state.kind] - ORDER[b.row.state.kind] || a.index - b.index)
        .map(({ row }) => row);
}

/** Whether a row belongs in the first view: anything installed or under way,
 *  and every model that runs at all. Pure. */
export function shownByDefault(row: InstallRow): boolean {
    return row.state.kind !== "available" || row.estimate === null || row.estimate.fit !== "no";
}

/** The runtime's install job, when one is under way or just failed. Pure. */
export function runtimeJob(jobs: readonly core.LocalJob[]): core.LocalJob | null {
    return [...jobs].reverse().find((job) => job.kind === "runtime" && job.step !== "done") ?? null;
}
