"use client";

/** The word in front of the branches the person's sessions work on. */

import * as ui from "@polaris/ui";
import { useState } from "react";
import * as core from "@polaris/core";
import { sendAction } from "@/lib/poll-fetch";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function BranchPrefixSetting({ initial, readOnly }: { initial: string; readOnly: boolean }) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [saved, setSaved] = useState(initial);
    const [value, setValue] = useState(initial);
    const [busy, setBusy] = useState(false);
    const typed = value.trim();
    const wrong = typed !== "" && !core.BRANCH_PREFIX.test(typed);
    const save = async () => {
        if (wrong || busy || typed === saved) return;
        setBusy(true);
        const answer = await sendAction<{ prefix?: string }>("/api/polar/code/branch-prefix", {
            prefix: typed
        }).catch(() => null);
        setBusy(false);
        if (answer?.prefix === undefined) toast.show({ title: t("settings.branch.failed") });
        else setSaved(answer.prefix);
    };
    return (
        <section className="flex flex-col gap-2">
            <div className="min-w-0">
                <h2 className="text-sm font-medium text-foreground">{t("settings.branch.title")}</h2>
                <p className="text-xs text-muted-foreground">{t("settings.branch.intro")}</p>
            </div>
            <form
                className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2"
                onSubmit={(event) => {
                    event.preventDefault();
                    void save();
                }}
            >
                <ui.Input
                    value={value}
                    maxLength={20}
                    placeholder="agent"
                    disabled={readOnly}
                    aria-label={t("settings.branch.title")}
                    aria-invalid={wrong}
                    onChange={(event) => setValue(event.target.value)}
                    className="w-40 min-w-0 font-mono"
                />
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
                    {core.sessionBranchName("1a2b3c4d", "fix login", typed)}
                </span>
                <ui.Button
                    type="submit"
                    size="sm"
                    variant="outline"
                    disabled={readOnly || busy || wrong || typed === saved}
                >
                    {t("settings.branch.save")}
                </ui.Button>
                {wrong ? (
                    <p role="alert" className="w-full text-xs text-danger-ink">
                        {t("settings.branch.wrong")}
                    </p>
                ) : null}
            </form>
        </section>
    );
}
