"use client";

/**
 * The model of one repository, chosen in the picker Polar Code uses.
 *
 * Every source the person connected is listed - keys, the Claude and ChatGPT
 * plans, their machines and servers. A plan or a computer's models run through
 * this instance's own model API; the ones that cannot run on the repository's
 * execution are grayed and explained. "Automatic" is the default: Polaris picks the best
 * model a connected key serves each time a run starts. The stored value is the
 * `provider/model` a run takes, or the word Automatic stores.
 */

import { useMemo } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CodeModelPicker } from "@/components/polar/code-model-picker";
import type { RepoModelChoices } from "@/lib/agents/repo-model-service";
import { AUTOMATIC_PICK, isAutomaticPick, type CodePick } from "@/lib/polar/agents/code-sources";
import {
    AUTOMATIC_REPO_MODEL,
    isAutomaticRepoModel,
    repoSlugKey,
    unavailableFor
} from "@/lib/agents/repo-model";

/** The look of a form field, for a picker that is not a chip on a composer. */
const FIELD =
    "flex h-8 w-full min-w-0 max-w-full items-center justify-start gap-2 rounded-md border border-border bg-field px-2.5 text-[0.8125rem] hover:border-border-strong";

/** The pick a stored model is, when a listed source holds it. */
export function pickFor(value: string, choices: RepoModelChoices | null): CodePick | null {
    if (isAutomaticRepoModel(value)) return AUTOMATIC_PICK;
    if (!choices) return null;
    for (const source of choices.sources) {
        // A source the run could never use is not where a stored model is read from.
        if (choices.unavailable[source.key]) continue;
        for (const model of source.models) {
            if (choices.slugs[repoSlugKey(source.key, model.model)] === value)
                return { source: source.key, provider: model.provider, model: model.model };
        }
    }
    return null;
}

/** The model a pick stores, or null when it is not one a repository can run. */
export function slugOf(pick: CodePick, choices: RepoModelChoices): string | null {
    if (isAutomaticPick(pick)) return AUTOMATIC_REPO_MODEL;
    const listed = choices.slugs[repoSlugKey(pick.source, pick.model)];
    if (listed) return listed;
    // A model id typed by hand reaches the provider as is, under its prefix.
    const prefix = choices.prefixes[pick.source];
    return prefix && pick.model ? `${prefix}/${pick.model}` : null;
}

export function RepoModelField({
    value,
    onChange,
    choices,
    execution,
    disabled = false
}: {
    /** The stored model: `provider/model`, or Automatic. */
    value: string;
    onChange: (model: string) => void;
    /** Null while they are on their way. */
    choices: RepoModelChoices | null;
    /** Where the repository's runs happen: decides which sources are reachable. */
    execution?: string | null;
    disabled?: boolean;
}) {
    const t = useTranslations("agents");
    const reasons = useMemo(() => {
        const out: Record<string, string> = {};
        for (const [key, why] of Object.entries(choices ? unavailableFor(choices, execution) : {}))
            out[key] = t(`repoModel.refusals.${why}`);
        return out;
    }, [choices, execution, t]);
    const pick = pickFor(value, choices);
    return (
        <CodeModelPicker
            sources={choices?.sources ?? null}
            problems={choices?.problems ?? null}
            modelIds={choices?.slugs ?? null}
            value={pick}
            onChange={(next) => {
                const slug = choices ? slugOf(next, choices) : null;
                if (slug) onChange(slug);
            }}
            automatic
            automaticHint={t("repoModel.automaticHint")}
            unavailable={reasons}
            // A model typed or stored before this list knew it still reads as itself.
            unknownLabel={value || t("repoModel.automatic")}
            triggerClassName={FIELD}
            disabled={disabled}
        />
    );
}
