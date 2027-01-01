"use client";

/** The branch a session's checkout is on: pressing it lists the others, and a
 *  name that is not one of them makes it. */

import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import { refreshGit } from "./git-feed";
import { Check, GitBranch, Plus } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as checkout from "@/components/agents/sessions/checkout-client";

/** The most drawn at once: typing narrows the rest. */
const MOST = 100;

export function BranchSwitch({ sessionId, branch }: { sessionId: string; branch: string | null }) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [list, setList] = useState<readonly string[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);

    useEffect(() => {
        if (!open) return;
        setQuery("");
        setList(null);
        setProblem(null);
        const controller = new AbortController();
        void checkout
            .branches(sessionId, controller.signal)
            .catch(() => ({ ok: false as const, problem: "offline" as const }))
            .then((answer) => {
                if (controller.signal.aborted) return;
                if (answer.ok) setList(answer.branches);
                else setProblem(t(`bench.problem.${answer.problem}`));
            });
        return () => controller.abort();
    }, [open, sessionId, t]);

    const go = async (name: string, create: boolean) => {
        if (busy) return;
        setBusy(true);
        setProblem(null);
        const answer = await checkout
            .switchBranch(sessionId, name, create)
            .catch((): checkout.StepAnswer => ({ ok: false, problem: "offline" }));
        await refreshGit(sessionId);
        setBusy(false);
        if (answer.ok) setOpen(false);
        else setProblem(t(`bench.problem.${answer.problem ?? "failed"}`));
    };

    const typed = query.trim();
    const found = list?.filter((name) => name.toLowerCase().includes(typed.toLowerCase()));
    const fresh = typed && list && !list.includes(typed) ? typed : null;
    const label = branch ?? t("bench.problem.detached");
    return (
        <>
            <ui.Button
                variant="ghost"
                size="sm"
                className="min-w-0 shrink justify-start gap-1 px-1.5 max-sm:h-11"
                aria-label={t("bench.branch.switch", { branch: label })}
                onClick={() => setOpen(true)}
            >
                <GitBranch className="size-3.5 shrink-0" />
                <span className="min-w-0 truncate">{label}</span>
            </ui.Button>
            <ui.Dialog open={open} onOpenChange={setOpen}>
                <ui.DialogContent className="max-w-md">
                    <ui.DialogHeader>
                        <ui.DialogTitle>{t("bench.branch.title")}</ui.DialogTitle>
                    </ui.DialogHeader>
                    <ui.Input
                        autoFocus
                        value={query}
                        maxLength={255}
                        spellCheck={false}
                        placeholder={t("bench.branch.find")}
                        aria-label={t("bench.branch.find")}
                        onChange={(event) => setQuery(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                            const only = found?.length === 1 ? found[0] : undefined;
                            if (list?.includes(typed)) void go(typed, false);
                            else if (only) void go(only, false);
                            else if (fresh) void go(fresh, true);
                        }}
                    />
                    {problem ? (
                        <p role="alert" className="text-sm text-danger-ink">
                            {problem}
                        </p>
                    ) : null}
                    <div className="max-h-72 min-h-24 overflow-y-auto overscroll-contain">
                        {!list ? (
                            problem ? null : (
                                <div className="space-y-2" aria-busy>
                                    {[70, 45, 60].map((width) => (
                                        <ui.Skeleton
                                            key={width}
                                            className="h-5"
                                            style={{ width: `${width}%` }}
                                        />
                                    ))}
                                </div>
                            )
                        ) : (
                            <ul>
                                {fresh ? (
                                    <li>
                                        <ui.Button
                                            variant="ghost"
                                            className="w-full justify-start gap-2 [@media(pointer:coarse)]:h-11"
                                            disabled={busy}
                                            onClick={() => void go(fresh, true)}
                                        >
                                            <Plus className="size-4 shrink-0" />
                                            <span className="min-w-0 truncate">
                                                {t("bench.branch.create", { name: fresh })}
                                            </span>
                                        </ui.Button>
                                    </li>
                                ) : null}
                                {found?.slice(0, MOST).map((name) => (
                                    <li key={name}>
                                        <ui.Button
                                            variant="ghost"
                                            className="w-full justify-start gap-2 [@media(pointer:coarse)]:h-11"
                                            disabled={busy || name === branch}
                                            aria-current={name === branch ? "true" : undefined}
                                            onClick={() => void go(name, false)}
                                        >
                                            {name === branch ? (
                                                <Check className="size-4 shrink-0" />
                                            ) : (
                                                <GitBranch className="size-4 shrink-0" />
                                            )}
                                            <span className="min-w-0 truncate">{name}</span>
                                        </ui.Button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                </ui.DialogContent>
            </ui.Dialog>
        </>
    );
}
