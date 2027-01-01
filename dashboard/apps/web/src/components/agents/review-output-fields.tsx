"use client";

/**
 * What a review says, for one tier: how hard it pushes, the extras it adds,
 * the pre-merge checks it runs, per-path instructions and the named jobs
 * people can ask for. Every field inherits until this tier sets it, and the
 * inherited option names what that means. The controls are the shared ones
 * (`inherited-choice`, `inherited-list`) every repository page uses.
 */

import * as core from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { InheritedEntries, InheritedStrings } from "@/components/agents/inherited-list";
import {
    InheritedChoice,
    InheritedCount,
    InheritedSwitch,
    InheritedText
} from "@/components/agents/inherited-choice";

type BoolKey =
    | "describePr"
    | "walkthrough"
    | "collapseWalkthrough"
    | "changedFiles"
    | "sequenceDiagrams"
    | "effortEstimate"
    | "linkedIssues"
    | "suggestLabels"
    | "applyLabels"
    | "suggestReviewers"
    | "scanners"
    | "verifyFindings"
    | "webSearch";

type CheckKey = "titleCheck" | "descriptionCheck" | "issueCheck" | "docstringCheck";

const BOOLS: readonly BoolKey[] = [
    "describePr",
    "walkthrough",
    "collapseWalkthrough",
    "changedFiles",
    "sequenceDiagrams",
    "effortEstimate",
    "linkedIssues",
    "suggestLabels",
    "applyLabels",
    "suggestReviewers",
    "scanners",
    "verifyFindings"
];
const CHECKS: readonly CheckKey[] = [
    "titleCheck",
    "descriptionCheck",
    "issueCheck",
    "docstringCheck"
];

export type ReviewOutputPart = "content" | "checks" | "knowledge";

/** The rows each object list is edited as, and back. */
const named = (rows: ReadonlyArray<{ name: string; instructions: string }>) =>
    rows.map((row) => ({ key: row.name, instructions: row.instructions }));
const unnamed = (rows: Array<{ key: string; instructions: string }>) =>
    rows.map((row) => ({ name: row.key, instructions: row.instructions }));
const pathed = (rows: ReadonlyArray<{ path: string; instructions: string }>) =>
    rows.map((row) => ({ key: row.path, instructions: row.instructions }));
const unpathed = (rows: Array<{ key: string; instructions: string }>) =>
    rows.map((row) => ({ path: row.key, instructions: row.instructions }));
const checked = (
    rows: ReadonlyArray<{ name: string; instructions: string; level: core.ReviewCheckLevel }>
) => rows.map((row) => ({ key: row.name, instructions: row.instructions, level: row.level }));

export function ReviewOutputFields({
    value,
    inherited,
    onChange,
    part
}: {
    /** One block of the three, for a page of its own; every block when absent. */
    part?: ReviewOutputPart;
    value: core.ReviewSettings;
    inherited: core.ResolvedReview;
    onChange: (next: core.ReviewSettings) => void;
}) {
    const t = useTranslations("agents");
    const set = <K extends keyof core.ReviewSettings>(key: K, next: core.ReviewSettings[K]) =>
        onChange({ ...value, [key]: next });

    const bool = (key: BoolKey) => (
        <InheritedSwitch
            key={key}
            label={t(`reviewOutput.bools.${key}`)}
            value={value[key]}
            inherited={inherited[key]}
            onChange={(next) => set(key, next)}
        />
    );

    const check = (key: CheckKey) => (
        <InheritedChoice<core.ReviewCheckLevel>
            key={key}
            label={t(`reviewOutput.checks.${key}`)}
            value={value[key]}
            inherited={t(`reviewOutput.levels.${inherited[key]}`)}
            options={core.REVIEW_CHECK_LEVELS.map((level) => ({
                value: level,
                label: t(`reviewOutput.levels.${level}`)
            }))}
            onChange={(next) => set(key, next)}
        />
    );

    const show = (block: ReviewOutputPart) => part === undefined || part === block;
    const titled = part === undefined;

    return (
        <div className="flex min-w-0 flex-col gap-4">
            {show("content") ? (
                <>
                    {titled ? (
                        <div className="min-w-0 border-t border-border pt-4">
                            <p className="text-[0.8125rem] font-medium">
                                {t("reviewOutput.title")}
                            </p>
                            <p className="text-[0.6875rem] text-muted-foreground">
                                {t("reviewOutput.intro")}
                            </p>
                        </div>
                    ) : null}
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <InheritedChoice<core.ReviewProfile>
                            label={t("reviewOutput.profile")}
                            hint={t(
                                `reviewOutput.profileNotes.${value.profile ?? inherited.profile}`
                            )}
                            value={value.profile}
                            inherited={t(`reviewOutput.profiles.${inherited.profile}`)}
                            options={core.REVIEW_PROFILES.map((profile) => ({
                                value: profile,
                                label: t(`reviewOutput.profiles.${profile}`)
                            }))}
                            onChange={(next) => set("profile", next)}
                        />
                        {BOOLS.map(bool)}
                    </div>
                    <InheritedText
                        label={t("reviewOutput.tone")}
                        hint={t("reviewOutput.toneHint")}
                        value={value.tone}
                        inherited={inherited.tone}
                        placeholder={t("reviewOutput.tonePlaceholder")}
                        maxLength={core.REVIEW_PROSE_MAX}
                        onChange={(next) => set("tone", next)}
                    />
                </>
            ) : null}

            {show("checks") ? (
                <>
                    {titled ? (
                        <div className="min-w-0">
                            <p className="text-[0.8125rem] font-medium">
                                {t("reviewOutput.checksTitle")}
                            </p>
                            <p className="text-[0.6875rem] text-muted-foreground">
                                {t("reviewOutput.checksIntro")}
                            </p>
                        </div>
                    ) : null}
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        {CHECKS.map(check)}
                        <InheritedCount
                            label={t("reviewOutput.docstringThreshold")}
                            hint={t("reviewOutput.docstringThresholdHint")}
                            value={value.docstringThreshold}
                            inherited={inherited.docstringThreshold}
                            max={100}
                            onChange={(next) => set("docstringThreshold", next)}
                        />
                    </div>
                    <InheritedEntries
                        label={t("reviewOutput.customChecks")}
                        hint={t("reviewOutput.customChecksHint")}
                        keyLabel={t("reviewOutput.checkName")}
                        withLevel
                        value={value.customChecks === null ? null : checked(value.customChecks)}
                        inherited={checked(inherited.customChecks)}
                        onChange={(next) =>
                            set(
                                "customChecks",
                                next === null
                                    ? null
                                    : next.map((row) => ({
                                          name: row.key,
                                          instructions: row.instructions,
                                          level: row.level ?? "warning"
                                      }))
                            )
                        }
                    />
                    <InheritedStrings
                        label={t("reviewOutput.pathFilters")}
                        hint={t("reviewOutput.pathFiltersHint")}
                        placeholder={t("reviewOutput.pathFiltersPlaceholder")}
                        caseInsensitive={false}
                        value={value.pathFilters}
                        inherited={inherited.pathFilters}
                        onChange={(next) => set("pathFilters", next)}
                    />
                    <InheritedEntries
                        label={t("reviewOutput.pathInstructions")}
                        hint={t("reviewOutput.pathInstructionsHint")}
                        keyLabel={t("reviewOutput.path")}
                        value={
                            value.pathInstructions === null ? null : pathed(value.pathInstructions)
                        }
                        inherited={pathed(inherited.pathInstructions)}
                        onChange={(next) =>
                            set("pathInstructions", next === null ? null : unpathed(next))
                        }
                    />
                    <InheritedEntries
                        label={t("reviewOutput.recipes")}
                        hint={t("reviewOutput.recipesHint")}
                        keyLabel={t("reviewOutput.recipeName")}
                        value={value.recipes === null ? null : named(value.recipes)}
                        inherited={named(inherited.recipes)}
                        onChange={(next) => set("recipes", next === null ? null : unnamed(next))}
                    />
                </>
            ) : null}

            {show("knowledge") ? (
                <>
                    {titled ? (
                        <div className="min-w-0">
                            <p className="text-[0.8125rem] font-medium">
                                {t("reviewOutput.knowledgeTitle")}
                            </p>
                            <p className="text-[0.6875rem] text-muted-foreground">
                                {t("reviewOutput.knowledgeIntro")}
                            </p>
                        </div>
                    ) : null}
                    <InheritedStrings
                        label={t("reviewOutput.guidelineFiles")}
                        hint={t("reviewOutput.guidelineFilesHint")}
                        placeholder={t("reviewOutput.guidelineFilesPlaceholder")}
                        caseInsensitive={false}
                        value={value.guidelineFiles}
                        inherited={inherited.guidelineFiles}
                        onChange={(next) => set("guidelineFiles", next)}
                    />
                    <InheritedStrings
                        label={t("reviewOutput.linkedRepos")}
                        hint={t("reviewOutput.linkedReposHint")}
                        placeholder={t("reviewOutput.linkedReposPlaceholder")}
                        value={value.linkedRepos}
                        inherited={inherited.linkedRepos}
                        onChange={(next) => set("linkedRepos", next)}
                    />
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{bool("webSearch")}</div>
                </>
            ) : null}
        </div>
    );
}
