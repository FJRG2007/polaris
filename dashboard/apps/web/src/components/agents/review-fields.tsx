"use client";

/**
 * Which pull requests the repository bot reviews on its own, for one tier.
 *
 * Shared by every tier editor - the instance, a person's general and
 * organization tiers, and one repository - because they decide the same thing
 * and differ only in what an inherited value falls through to. Every field
 * offers "inherit" and names what that currently means.
 */

import * as core from "@polaris/core";
import { InheritedStrings } from "@/components/agents/inherited-list";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { InheritedChoice, InheritedCount, InheritedSwitch } from "@/components/agents/inherited-choice";

type ListKey = "baseBranches" | "labels" | "ignoreTitleKeywords" | "ignoreAuthors" | "ignoreMentionsFrom";
type BoolKey = "drafts" | "incremental" | "mentionsFromAnyone" | "autoReply";

export function ReviewFields({
    value,
    inherited,
    onChange
}: {
    value: core.ReviewSettings;
    /** What every field resolves to when this tier says nothing. */
    inherited: core.ResolvedReview;
    onChange: (next: core.ReviewSettings) => void;
}) {
    const t = useTranslations("agents");
    const set = <K extends keyof core.ReviewSettings>(key: K, next: core.ReviewSettings[K]) =>
        onChange({ ...value, [key]: next });

    const bool = (key: BoolKey) => (
        <InheritedSwitch
            label={t(`review.${key}`)}
            hint={t(`review.${key}Hint`)}
            value={value[key]}
            inherited={inherited[key]}
            onChange={(next) => set(key, next)}
        />
    );

    const list = (key: ListKey, caseInsensitive = true) => (
        <InheritedStrings
            label={t(`review.${key}`)}
            hint={t(`review.${key}Hint`)}
            placeholder={t(`review.${key}Placeholder`)}
            value={value[key]}
            inherited={inherited[key]}
            caseInsensitive={caseInsensitive}
            onChange={(next) => set(key, next)}
        />
    );

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {bool("drafts")}
                {bool("incremental")}
                <InheritedCount
                    label={t("review.pauseAfter")}
                    hint={t("review.pauseAfterHint")}
                    value={value.pauseAfter}
                    inherited={inherited.pauseAfter}
                    max={core.REVIEW_PAUSE_MAX}
                    onChange={(next) => set("pauseAfter", next)}
                />
                <InheritedChoice<core.ReviewConfigSource>
                    label={t("review.source")}
                    hint={t(`review.sourceNotes.${value.configSource ?? inherited.configSource}`, {
                        path: core.REVIEW_CONFIG_PATH
                    })}
                    value={value.configSource}
                    inherited={t(`review.sources.${inherited.configSource}`)}
                    options={core.REVIEW_CONFIG_SOURCES.map((source) => ({
                        value: source,
                        label: t(`review.sources.${source}`)
                    }))}
                    onChange={(next) => set("configSource", next)}
                />
            </div>
            {list("baseBranches", false)}
            {list("labels")}
            {list("ignoreTitleKeywords")}
            {list("ignoreAuthors")}

            <div className="min-w-0 border-t border-border pt-4">
                <p className="text-[0.8125rem] font-medium">{t("review.askingTitle")}</p>
                <p className="text-[0.6875rem] text-muted-foreground">{t("review.askingIntro")}</p>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {bool("mentionsFromAnyone")}
                {bool("autoReply")}
                <InheritedCount
                    label={t("review.mentionsPerHour")}
                    hint={t("review.mentionsPerHourHint")}
                    value={value.mentionsPerHour}
                    inherited={inherited.mentionsPerHour}
                    max={core.MENTIONS_PER_HOUR_MAX}
                    onChange={(next) => set("mentionsPerHour", next)}
                />
            </div>
            {list("ignoreMentionsFrom")}
        </div>
    );
}
