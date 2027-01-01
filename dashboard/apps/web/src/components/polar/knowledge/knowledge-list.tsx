"use client";

/**
 * The collections: search them by name, see what each holds, who has it and how
 * far its reading got, and make a new one. Drawn from the last list at once and
 * refreshed behind it.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { BookOpen, Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { KnowledgeRow } from "@/lib/polar/knowledge/shared";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { createKnowledgeAction, listKnowledgeAction } from "@/app/(app)/polar/settings/knowledge-actions";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    Skeleton,
    Textarea
} from "@polaris/ui";

/** The last list, shown at once on the way back. */
let lastList: KnowledgeRow[] | null = null;

export function KnowledgeList() {
    const t = useTranslations("polar");
    const router = useRouter();
    const [rows, setRows] = useState<KnowledgeRow[] | null>(lastList);
    const [failed, setFailed] = useState(false);
    const [query, setQuery] = useState("");
    const [adding, setAdding] = useState(false);
    const [name, setName] = useState("");
    const [about, setAbout] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");

    const load = useCallback(async () => {
        const answer = await listKnowledgeAction().catch(() => null);
        if (!answer?.ok) return setFailed(true);
        setFailed(false);
        lastList = answer.value;
        setRows(answer.value);
    }, []);
    useEffect(() => void load(), [load]);

    const create = async () => {
        setPending(true);
        setError("");
        const answer = await createKnowledgeAction({ name, description: about }).catch(() => null);
        setPending(false);
        if (!answer?.ok) return setError(t(`knowledge.refusals.${answer?.error === "full" ? "full" : "failed"}`));
        router.push(`/polar/settings/knowledge/${answer.value}`);
    };

    const shown = rows?.filter((row) => row.name.toLowerCase().includes(query.trim().toLowerCase()));

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 basis-60">
                    <h1 className="text-lg font-semibold">{t("knowledge.title")}</h1>
                    <p className="text-sm text-muted-foreground">{t("knowledge.intro")}</p>
                </div>
                <Button
                    onClick={() => {
                        setName("");
                        setAbout("");
                        setError("");
                        setAdding(true);
                    }}
                >
                    <Plus className="size-4" />
                    {t("knowledge.new")}
                </Button>
            </div>
            {rows && rows.length > 0 ? (
                <Input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("knowledge.find")}
                    aria-label={t("knowledge.find")}
                />
            ) : null}
            {failed ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger">
                    {t("knowledge.refusals.load")}
                    <Button variant="ghost" onClick={() => void load()}>
                        {t("knowledge.retry")}
                    </Button>
                </div>
            ) : null}
            {!shown ? (
                failed ? null : (
                    <div className="flex flex-col gap-2" aria-hidden>
                        {[0, 1, 2].map((key) => (
                            <Skeleton key={key} className="h-16 w-full" />
                        ))}
                    </div>
                )
            ) : rows!.length === 0 ? (
                <EmptyState icon={<BookOpen className="size-5" />} title={t("knowledge.empty")} description={t("knowledge.emptyHint")} />
            ) : shown.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("knowledge.noMatch")}</p>
            ) : (
                <ul className="divide-y divide-border rounded-lg border border-border">
                    {shown.map((row) => (
                        <li key={row.id}>
                            <Link
                                href={`/polar/settings/knowledge/${row.id}`}
                                className="flex min-w-0 items-center gap-3 px-3 py-3 hover:bg-muted"
                            >
                                <BookOpen className="size-4 shrink-0 text-muted-foreground" />
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm font-medium" title={row.name}>
                                        {row.name}
                                    </span>
                                    <span className="block truncate text-xs text-muted-foreground">
                                        {[
                                            t("knowledge.sources", { count: row.sources }),
                                            row.ownerName
                                                ? t("knowledge.by", { name: row.ownerName })
                                                : row.sharedWith > 0
                                                  ? t("knowledge.sharedWith", { count: row.sharedWith })
                                                  : t("knowledge.onlyYou")
                                        ].join(" · ")}
                                    </span>
                                </span>
                                <Badge>{t(`knowledge.states.${row.state}`)}</Badge>
                            </Link>
                        </li>
                    ))}
                </ul>
            )}
            <Dialog open={adding} onOpenChange={setAdding}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("knowledge.new")}</DialogTitle>
                        <DialogDescription>{t("knowledge.newHint")}</DialogDescription>
                    </DialogHeader>
                    <form
                        className="flex flex-col gap-3"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (name.trim() && !pending) void create();
                        }}
                    >
                        <label className="flex flex-col gap-1.5 text-sm">
                            {t("knowledge.name")} *
                            <Input autoFocus value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
                        </label>
                        <label className="flex flex-col gap-1.5 text-sm">
                            {t("knowledge.about")}
                            <Textarea value={about} maxLength={300} onChange={(event) => setAbout(event.target.value)} />
                        </label>
                        {error ? <p className="text-sm text-danger">{error}</p> : null}
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
                                {t("knowledge.cancel")}
                            </Button>
                            <Button type="submit" disabled={!name.trim() || pending}>
                                {t("knowledge.create")}
                            </Button>
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </div>
    );
}
