"use client";

/**
 * "When tapped, open": where a notice's tap leads. The automation unless the
 * step says otherwise; never a typed address - only a screen of Polaris or a
 * record picked from a list.
 */

import * as core from "@polaris/core";
import { useCallback, useState } from "react";
import { AsyncSelect, Select, type AsyncLoad } from "@polaris/ui";
import { PagedPicker } from "@/components/paged-picker";
import { useNavLabel } from "@/components/i18n/use-nav-label";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { noticePagesAction, noticeRecordsAction } from "@/app/(app)/automations/actions";

type Choice = "automation" | "none" | "page" | core.NoticeRecordType;

const CHOICES: readonly Choice[] = ["automation", "none", ...core.NOTICE_RECORD_TYPES, "page"];

/** The app whose records are offered: Places, by its install id. */
const PLACES = "home";

interface Page {
    readonly href: string;
    readonly app: string;
    readonly label: string;
}

const choiceOf = (open: core.NoticeOpen | undefined): Choice =>
    !open ? "automation" : open.kind === "record" ? open.type : open.kind;

export function NoticeOpenFields({
    value,
    onChange,
    disabled = false
}: {
    readonly value: core.NoticeOpen | undefined;
    readonly onChange: (open: core.NoticeOpen | undefined) => void;
    readonly disabled?: boolean;
}) {
    const t = useTranslations("automations");
    const label = useNavLabel();
    const [choice, setChoice] = useState<Choice>(() => choiceOf(value));
    const chosen = value && choiceOf(value) === choice ? value : undefined;

    const pick = (next: Choice) => {
        setChoice(next);
        // A choice that still needs a record or a screen leaves the automation until one is picked.
        onChange(next === "none" ? { kind: "none" } : undefined);
    };

    const pageName = useCallback(
        (page: Page) => (page.app === page.label ? label(page.label) : `${label(page.app)} - ${label(page.label)}`),
        [label]
    );
    const loadPages = useCallback<AsyncLoad<Page>>(
        async ({ query }) => {
            const result = await noticePagesAction();
            if (!result.ok) throw new Error(result.error);
            const wanted = query.trim().toLowerCase();
            return {
                items: result.pages.filter((page) => pageName(page).toLowerCase().includes(wanted)),
                next: null
            };
        },
        [pageName]
    );

    return (
        <div className="min-w-0 space-y-1 text-sm">
            <span>{t("delivery.open.label")}</span>
            <Select
                value={choice}
                disabled={disabled}
                aria-label={t("delivery.open.label")}
                options={CHOICES.map((entry) => ({ value: entry, label: t(`delivery.open.${entry}`) }))}
                onValueChange={(next) => pick(next as Choice)}
            />
            {choice === "page" ? (
                <AsyncSelect<Page>
                    value={chosen?.kind === "page" ? chosen.href : null}
                    disabled={disabled}
                    load={loadPages}
                    resolve={async (href) => {
                        const result = await noticePagesAction();
                        return result.ok ? (result.pages.find((page) => page.href === href) ?? null) : null;
                    }}
                    cacheKey="notice-pages"
                    itemValue={(page) => page.href}
                    itemLabel={pageName}
                    placeholder={t("delivery.open.choose")}
                    searchPlaceholder={t("delivery.open.search")}
                    emptyText={t("delivery.open.empty")}
                    aria-label={t("delivery.open.page")}
                    onValueChange={(href) => onChange({ kind: "page", href })}
                />
            ) : choice === "device" || choice === "camera" || choice === "panel" ? (
                <PagedPicker
                    key={choice}
                    read={noticeRecordsAction}
                    scope={{ type: choice }}
                    cache="notice-records"
                    value={chosen?.kind === "record" ? chosen.id : null}
                    disabled={disabled}
                    itemDetail={(item: { id: string; name: string; detail?: string | null }) => item.detail}
                    placeholder={t("delivery.open.choose")}
                    searchPlaceholder={t("delivery.open.search")}
                    emptyText={t("delivery.open.empty")}
                    aria-label={t(`delivery.open.${choice}`)}
                    onValueChange={(id) => onChange({ kind: "record", app: PLACES, type: choice, id })}
                />
            ) : null}
            {choice !== "automation" && choice !== "none" && !chosen ? (
                <p className="text-xs text-muted-foreground">{t("delivery.open.incomplete")}</p>
            ) : null}
        </div>
    );
}
