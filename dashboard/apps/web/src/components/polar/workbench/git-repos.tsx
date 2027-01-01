"use client";

/**
 * The repositories of a session that has more than one: which one the git panel
 * is looking at, why one is not there, and a pull request for one of the others.
 */

import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import { GitPullRequest } from "lucide-react";
import type { ExtraState } from "@/lib/agents/session-extra";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as checkout from "@/components/agents/sessions/checkout-client";

/** None while loading and for a session with one repository, and none when the
 *  machine cannot be asked: the panel then says why for the first one. */
export function useExtraRepos(sessionId: string, live: boolean): readonly ExtraState[] {
    const [repos, setRepos] = useState<readonly ExtraState[]>([]);
    useEffect(() => {
        if (!live) return;
        const controller = new AbortController();
        void checkout
            .extraRepos(sessionId, controller.signal)
            .then((answer) => setRepos(answer.ok ? answer.repos : []))
            .catch(() => undefined);
        return () => controller.abort();
    }, [sessionId, live]);
    return repos;
}

export function RepoPicker({
    repos,
    value,
    onChange
}: {
    repos: readonly ExtraState[];
    value: string;
    onChange: (dir: string) => void;
}) {
    const t = useTranslations("polar");
    const here = repos.filter((each) => !each.problem);
    const missing = repos.filter((each) => each.problem);
    const choice = (dir: string, label: string, title: string) => (
        <button
            key={dir}
            type="button"
            aria-pressed={value === dir}
            title={title}
            onClick={() => onChange(dir)}
            className={ui.cn(
                "h-6 min-w-0 max-w-40 truncate rounded-md px-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:h-11",
                value === dir
                    ? "bg-foreground/10 font-medium text-foreground"
                    : "text-muted-foreground hover:bg-foreground/[0.06]"
            )}
        >
            {label}
        </button>
    );
    return (
        <div className="shrink-0 space-y-1 px-3 py-1">
            {here.length ? (
                <div
                    role="group"
                    aria-label={t("bench.git.repos.label")}
                    className="flex flex-wrap gap-1"
                >
                    {choice("", t("bench.git.repos.own"), t("bench.git.repos.own"))}
                    {here.map((each) => choice(each.dir, each.dir, each.repo))}
                </div>
            ) : null}
            {missing.map((each) => (
                <p key={each.dir} role="status" className="break-words text-xs text-warning-ink">
                    {t(`bench.git.repos.problem.${each.problem!}`, { repo: each.repo })}
                </p>
            ))}
        </div>
    );
}

/** The dialog says what will happen before anything does. */
export function ExtraPull({ checkoutKey }: { checkoutKey: string }) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const [title, setTitle] = useState("");
    const [body, setBody] = useState("");
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState("");
    const [made, setMade] = useState<{ number: number; url: string; existing: boolean } | null>(
        null
    );
    const send = async () => {
        if (busy || !title.trim()) return;
        setBusy(true);
        setProblem("");
        const answer = await checkout
            .openExtraPull(checkoutKey, { title: title.trim(), body })
            .catch(() => ({ ok: false as const, problem: "offline" as const }));
        setBusy(false);
        if (answer.ok) {
            setMade(answer);
            setOpen(false);
            return;
        }
        const own = ["noAuth", "noChanges", "github"].find((each) => each === answer.problem);
        setProblem(
            own
                ? t(`bench.git.repos.refused.${own as "noAuth" | "noChanges" | "github"}`)
                : t(`bench.problem.${answer.problem as "failed"}`)
        );
    };
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2 px-3 pb-2">
            <ui.Button
                size="sm"
                variant="outline"
                className="[@media(pointer:coarse)]:h-11"
                onClick={() => {
                    setTitle("");
                    setBody("");
                    setProblem("");
                    setOpen(true);
                }}
            >
                <GitPullRequest className="size-3.5 shrink-0" />
                {t("bench.git.repos.pull")}
            </ui.Button>
            {made ? (
                <a
                    href={made.url}
                    target="_blank"
                    rel="noreferrer"
                    className="min-w-0 truncate text-xs text-primary underline"
                >
                    {t(made.existing ? "bench.git.repos.existing" : "bench.git.repos.opened", {
                        number: made.number
                    })}
                </a>
            ) : null}
            <ui.Dialog open={open} onOpenChange={setOpen}>
                <ui.DialogContent>
                    <ui.DialogHeader>
                        <ui.DialogTitle>{t("bench.git.repos.pull")}</ui.DialogTitle>
                        <ui.DialogDescription>{t("bench.git.repos.pullWill")}</ui.DialogDescription>
                    </ui.DialogHeader>
                    <div className="space-y-2">
                        <ui.Input
                            value={title}
                            maxLength={256}
                            aria-label={t("bench.git.repos.title")}
                            placeholder={t("bench.git.repos.title")}
                            onChange={(event) => setTitle(event.target.value)}
                        />
                        <ui.Textarea
                            value={body}
                            rows={4}
                            maxLength={60_000}
                            aria-label={t("bench.git.repos.body")}
                            placeholder={t("bench.git.repos.body")}
                            onChange={(event) => setBody(event.target.value)}
                        />
                        {problem ? (
                            <p role="alert" className="text-xs text-danger-ink">
                                {problem}
                            </p>
                        ) : null}
                    </div>
                    <ui.DialogFooter>
                        <ui.Button variant="ghost" onClick={() => setOpen(false)}>
                            {t("bench.git.repos.cancel")}
                        </ui.Button>
                        <ui.Button disabled={busy || !title.trim()} onClick={() => void send()}>
                            {t("bench.git.repos.confirm")}
                        </ui.Button>
                    </ui.DialogFooter>
                </ui.DialogContent>
            </ui.Dialog>
        </div>
    );
}
