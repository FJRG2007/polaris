"use client";

/**
 * Which mailboxes a filter applies to: all of them, or the ones ticked. The
 * list is searched in place, because somebody running an organization's mail
 * can have hundreds to choose from.
 */

import * as core from "@polaris/core";
import { useDeferredValue, useMemo, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Checkbox, SearchField, SegmentedControl, cn, settingType } from "@polaris/ui";
import { searchItems, type SearchField as SearchSpec } from "@polaris/core/search-text";

/** One mailbox a filter can name. */
export interface ScopeMailbox {
    readonly id: string;
    readonly address: string;
    /** What else tells it apart: its rail name, or who holds it. */
    readonly hint: string;
}

const FIELDS: readonly SearchSpec<ScopeMailbox>[] = [{ text: (one) => one.address }, { text: (one) => one.hint }];

/** At most this many rows are drawn; a search narrows the rest. */
const SHOWN_AT_ONCE = 100;

/** The list stays this short before it scrolls. */
const LIST_HEIGHT = "max-h-56";

export function ScopePicker({
    mailboxes,
    value,
    onChange,
    allLabel,
    issue
}: {
    mailboxes: readonly ScopeMailbox[];
    value: core.MailFilterScope;
    onChange: (scope: core.MailFilterScope) => void;
    /** What "all" means here: all of mine, or all of an organization's. */
    allLabel: string;
    /** What is wrong with the choice, said under it. */
    issue?: string;
}) {
    const t = useTranslations("mailSettings");
    const [search, setSearch] = useState("");
    const typed = useDeferredValue(search);
    const chosen = value.kind === "selected" ? value.mailboxes : [];
    const shown = useMemo(() => searchItems(mailboxes, typed, FIELDS), [mailboxes, typed]);
    const toggle = (id: string, on: boolean) => {
        const next = on ? [...chosen, id] : chosen.filter((one) => one !== id);
        onChange({ kind: "selected", mailboxes: next });
    };

    return (
        <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className={cn(settingType.body, "mb-1 font-medium")}>{t("rules.scope.title")}</legend>
            <SegmentedControl<core.MailFilterScope["kind"]>
                size="sm"
                value={value.kind}
                aria-label={t("rules.scope.title")}
                onValueChange={(kind) =>
                    onChange(kind === "all" ? { kind: "all" } : { kind: "selected", mailboxes: chosen })
                }
                options={[
                    { value: "all", label: allLabel },
                    { value: "selected", label: t("rules.scope.chosen") }
                ]}
            />
            {value.kind === "selected" ? (
                <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-2">
                    {mailboxes.length > 6 ? (
                        <SearchField
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                            placeholder={t("rules.scope.search")}
                            aria-label={t("rules.scope.search")}
                            maxLength={200}
                        />
                    ) : null}
                    <ul className={cn(LIST_HEIGHT, "flex min-w-0 flex-col gap-1 overflow-y-auto")}>
                        {shown.slice(0, SHOWN_AT_ONCE).map((mailbox) => (
                            <li key={mailbox.id} className="min-w-0">
                                <label className={cn(settingType.body, "flex min-w-0 items-center gap-2 py-0.5")}>
                                    <Checkbox
                                        checked={chosen.includes(mailbox.id)}
                                        onChange={(event) => toggle(mailbox.id, event.target.checked)}
                                        aria-label={mailbox.address}
                                    />
                                    <span className="min-w-0 truncate" title={mailbox.address}>
                                        {mailbox.address}
                                    </span>
                                    {mailbox.hint ? (
                                        <span
                                            className={cn(settingType.hint, "min-w-0 shrink truncate")}
                                            title={mailbox.hint}
                                        >
                                            {mailbox.hint}
                                        </span>
                                    ) : null}
                                </label>
                            </li>
                        ))}
                        {shown.length === 0 ? (
                            <li className={settingType.hint}>
                                {mailboxes.length === 0 ? t("rules.scope.none") : t("rules.scope.noMatch")}
                            </li>
                        ) : null}
                    </ul>
                    {shown.length > SHOWN_AT_ONCE ? (
                        <p className={settingType.hint}>
                            {t("rules.scope.more", { count: shown.length - SHOWN_AT_ONCE })}
                        </p>
                    ) : null}
                    <p className={settingType.hint}>{t("rules.scope.count", { count: chosen.length })}</p>
                </div>
            ) : null}
            {issue ? (
                <p role="alert" className={cn(settingType.small, "text-danger-ink")}>
                    {issue}
                </p>
            ) : null}
        </fieldset>
    );
}
