"use client";

/**
 * The Git issues an error is tracked in: file a new one from it, or link one
 * that exists.
 */

import Link from "next/link";
import * as actions from "./actions";
import { runAction } from "@/lib/run-action";
import { ExternalLink, GitBranch, Unlink } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { IssueLink, IssueRepo } from "@/lib/telemetry/forge-issues";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    Skeleton,
    Textarea
} from "@polaris/ui";

/** The most repositories drawn at once; typing narrows to the rest. */
const SHOWN = 30;

export function IssueLinks({
    projectId,
    issueId,
    readOnly,
    title,
    body
}: {
    projectId: string;
    issueId: string;
    readOnly: boolean;
    /** What a new issue starts with. */
    title: string;
    body: () => string;
}) {
    const t = useTranslations("telemetry");
    const [links, setLinks] = useState<readonly IssueLink[]>([]);
    const [open, setOpen] = useState(false);
    const [error, setError] = useState("");

    const load = useCallback(async () => {
        const result = await runAction(() => actions.issueLinksAction({ projectId, issueId }), setError);
        if (result?.links) setLinks(result.links);
    }, [projectId, issueId]);

    useEffect(() => {
        setLinks([]);
        void load();
    }, [load]);

    if (readOnly && links.length === 0) return null;
    return (
        <section className="flex flex-col gap-2">
            {links.map((link) => (
                <div key={link.id} className="flex min-w-0 items-center gap-2 text-xs">
                    <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
                    <a
                        href={link.url}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="flex min-w-0 items-center gap-1 text-primary hover:underline"
                        title={link.url}
                    >
                        <span className="truncate">{link.url.replace(/^https?:\/\//, "")}</span>
                        <ExternalLink className="size-3 shrink-0" />
                    </a>
                    {!readOnly && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t("links.unlink")}
                            title={t("links.unlink")}
                            onClick={async () => {
                                const result = await runAction(
                                    () => actions.unlinkIssueAction({ projectId, linkId: link.id }),
                                    setError
                                );
                                if (result?.error) setError(result.error);
                                else await load();
                            }}
                        >
                            <Unlink className="size-3.5" />
                        </Button>
                    )}
                </div>
            ))}
            {error && (
                <p role="alert" className="text-xs text-danger">
                    {error}
                </p>
            )}
            {!readOnly && (
                <Button type="button" size="sm" variant="secondary" className="self-start" onClick={() => setOpen(true)}>
                    <GitBranch className="size-3.5" />
                    {t("links.add")}
                </Button>
            )}
            {open && (
                <LinkDialog
                    projectId={projectId}
                    issueId={issueId}
                    title={title}
                    body={body()}
                    onClose={() => setOpen(false)}
                    onDone={async () => {
                        setOpen(false);
                        await load();
                    }}
                />
            )}
        </section>
    );
}

function LinkDialog({
    projectId,
    issueId,
    onClose,
    onDone,
    ...initial
}: {
    projectId: string;
    issueId: string;
    title: string;
    body: string;
    onClose: () => void;
    onDone: () => Promise<void>;
}) {
    const t = useTranslations("telemetry");
    const [mode, setMode] = useState<"create" | "link">("create");
    const [repos, setRepos] = useState<readonly IssueRepo[] | null>(null);
    const [search, setSearch] = useState("");
    const [repo, setRepo] = useState<IssueRepo | null>(null);
    const [title, setTitle] = useState(initial.title);
    const [body, setBody] = useState(initial.body);
    const [url, setUrl] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        void runAction(() => actions.issueReposAction({ projectId }), setError).then((result) => {
            if (result?.error) setError(result.error);
            setRepos(result?.repos ?? []);
        });
    }, [projectId]);

    const matching = (repos ?? []).filter((one) => one.name.toLowerCase().includes(search.trim().toLowerCase()));
    const ready = mode === "link" ? url.trim() !== "" : repo !== null && title.trim() !== "";

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (!ready) return;
        setBusy(true);
        const result = await runAction(
            () =>
                mode === "link"
                    ? actions.linkIssueAction({ projectId, issueId, url })
                    : actions.createGitIssueAction({ projectId, issueId, repoUrl: repo!.url, title, body }),
            setError
        );
        setBusy(false);
        if (!result) return;
        if (result.error) return setError(result.error);
        await onDone();
    };

    return (
        <Dialog open onOpenChange={(next) => !next && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("links.add")}</DialogTitle>
                </DialogHeader>
                <form className="flex flex-col gap-3" onSubmit={submit}>
                    <div className="flex gap-2">
                        {(["create", "link"] as const).map((one) => (
                            <Button
                                key={one}
                                type="button"
                                size="sm"
                                variant={mode === one ? "secondary" : "ghost"}
                                aria-pressed={mode === one}
                                onClick={() => {
                                    setMode(one);
                                    setError("");
                                }}
                            >
                                {t(`links.${one}`)}
                            </Button>
                        ))}
                    </div>
                    {mode === "link" ? (
                        <Input
                            type="url"
                            value={url}
                            onChange={(change) => setUrl(change.target.value)}
                            placeholder={t("links.url")}
                            aria-label={t("links.url")}
                        />
                    ) : repos === null ? (
                        <Skeleton className="h-32 w-full" />
                    ) : repos.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                            {t("links.noRepos")}{" "}
                            <Link href="/account/connections" className="text-primary hover:underline">
                                {t("links.connect")}
                            </Link>
                        </p>
                    ) : (
                        <>
                            <Input
                                value={search}
                                onChange={(change) => setSearch(change.target.value)}
                                placeholder={t("links.search")}
                                aria-label={t("links.search")}
                            />
                            <ul className="max-h-36 overflow-y-auto overscroll-contain rounded-md border border-border">
                                {matching.slice(0, SHOWN).map((one) => (
                                    <li key={one.url}>
                                        <button
                                            type="button"
                                            aria-pressed={repo?.url === one.url}
                                            onClick={() => setRepo(one)}
                                            className={`w-full truncate px-3 py-1.5 text-start text-xs hover:bg-muted ${repo?.url === one.url ? "bg-muted font-medium" : ""}`}
                                            title={one.url}
                                        >
                                            {one.name}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                            <Input
                                value={title}
                                maxLength={250}
                                onChange={(change) => setTitle(change.target.value)}
                                aria-label={t("links.title")}
                            />
                            <Textarea
                                rows={6}
                                value={body}
                                maxLength={20_000}
                                onChange={(change) => setBody(change.target.value)}
                                aria-label={t("links.body")}
                            />
                        </>
                    )}
                    {error && (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    )}
                    <Button type="submit" size="sm" className="self-end" disabled={!ready || busy}>
                        {mode === "link" ? t("links.link") : t("links.create")}
                    </Button>
                </form>
            </DialogContent>
        </Dialog>
    );
}
