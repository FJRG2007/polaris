"use client";

/**
 * Comet's snippets, under Settings > Search: the account's own and the ones its
 * organizations share, written in a dialog, imported from and exported to
 * Raycast's JSON file. Comet inserts them by name or keyword.
 */

import { useState } from "react";
import * as core from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useSnippets, type Snippets } from "@/lib/search/use-snippets";
import { Download, Pencil, Plus, TextQuote, Trash2, Upload } from "lucide-react";
import { ImportDialog, Labeled, PERSONAL, useShareOptions } from "@/components/quicklinks-section";
import {
    Button,
    Card,
    CardBody,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    Select,
    Skeleton,
    Textarea,
    useToast
} from "@polaris/ui";

export function SnippetsSection() {
    const t = useTranslations("components");
    const toast = useToast();
    const store = useSnippets(true);
    const { snippets, loaded } = store;
    const [editing, setEditing] = useState<core.LauncherSnippet | "new" | null>(null);
    const [deleting, setDeleting] = useState<core.LauncherSnippet | null>(null);
    const [importing, setImporting] = useState(false);
    const own = snippets.filter((snippet) => !snippet.orgId);

    const exportFile = () => {
        const url = URL.createObjectURL(new Blob([JSON.stringify(core.snippetFile(own), null, 2)], { type: "application/json" }));
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = "snippets.json";
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                        <h2 className="text-sm font-medium">{t("search.snippets.title")}</h2>
                        <p className="text-xs text-muted-foreground">{t("search.snippets.intro")}</p>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-1.5">
                        <Button size="sm" variant="ghost" onClick={() => setImporting(true)}>
                            <Upload className="size-4" aria-hidden="true" />
                            {t("search.quicklinks.import")}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={exportFile} disabled={own.length === 0} title={t("search.snippets.exportHint")}>
                            <Download className="size-4" aria-hidden="true" />
                            {t("search.quicklinks.export")}
                        </Button>
                        <Button size="sm" onClick={() => setEditing("new")}>
                            <Plus className="size-4" aria-hidden="true" />
                            {t("search.snippets.add")}
                        </Button>
                    </div>
                </div>
                {snippets.length === 0 && !loaded ? (
                    <Skeleton className="h-10 w-full" />
                ) : snippets.length === 0 ? (
                    <EmptyState title={t("search.snippets.emptyTitle")} description={t("search.snippets.emptyBody")} />
                ) : (
                    <ul className="flex flex-col divide-y divide-border" data-testid="snippets">
                        {snippets.map((snippet) => (
                            <li key={snippet.id} className="flex min-w-0 items-center gap-3 py-2">
                                <TextQuote className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                                <div className="min-w-0 flex-1">
                                    <p className="truncate text-sm" title={snippet.name}>
                                        {snippet.name}
                                    </p>
                                    <p className="truncate text-xs text-muted-foreground" title={snippet.text}>
                                        {snippet.text.replace(/\s+/g, " ")}
                                    </p>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                    {snippet.keyword ? (
                                        <span className="max-w-24 truncate rounded-md border border-border px-1.5 py-0.5 font-mono text-xs" title={snippet.keyword}>
                                            {snippet.keyword}
                                        </span>
                                    ) : null}
                                    {snippet.orgName ? (
                                        <span className="max-w-32 truncate rounded-md bg-muted px-1.5 py-0.5 text-xs" title={snippet.orgName}>
                                            {snippet.orgName}
                                        </span>
                                    ) : null}
                                    {snippet.editable ? (
                                        <>
                                            <Button
                                                size="icon-sm"
                                                variant="ghost"
                                                aria-label={t("search.quicklinks.edit", { name: snippet.name })}
                                                title={t("search.quicklinks.edit", { name: snippet.name })}
                                                onClick={() => setEditing(snippet)}
                                            >
                                                <Pencil className="size-4" aria-hidden="true" />
                                            </Button>
                                            <Button
                                                size="icon-sm"
                                                variant="ghost"
                                                aria-label={t("search.quicklinks.delete", { name: snippet.name })}
                                                title={t("search.quicklinks.delete", { name: snippet.name })}
                                                onClick={() => setDeleting(snippet)}
                                            >
                                                <Trash2 className="size-4" aria-hidden="true" />
                                            </Button>
                                        </>
                                    ) : (
                                        <span className="text-xs text-muted-foreground">{t("search.quicklinks.readOnly")}</span>
                                    )}
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </CardBody>
            {editing ? (
                <SnippetDialog key={editing === "new" ? "new" : editing.id} store={store} snippet={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
            ) : null}
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && setDeleting(null)}
                name={deleting?.name ?? ""}
                requireTyping={false}
                kind={t("search.snippets.kind")}
                description={deleting?.orgName ? t("search.quicklinks.deleteShared", { org: deleting.orgName }) : undefined}
                onConfirm={() => {
                    const target = deleting;
                    setDeleting(null);
                    if (target) void store.remove(target.id).then((error) => error && toast.show({ key: "snippets", title: error }));
                }}
            />
            {importing ? (
                <ImportDialog
                    store={{ orgs: store.orgs, importFile: (entries, orgId) => store.importFile(entries, orgId) }}
                    words="search.snippets"
                    onClose={() => setImporting(false)}
                />
            ) : null}
        </Card>
    );
}

function SnippetDialog({ store, snippet, onClose }: { store: Snippets; snippet: core.LauncherSnippet | null; onClose: () => void }) {
    const t = useTranslations("components");
    const share = useShareOptions(store);
    const [name, setName] = useState(snippet?.name ?? "");
    const [text, setText] = useState(snippet?.text ?? "");
    const [keyword, setKeyword] = useState(snippet?.keyword ?? "");
    const [orgId, setOrgId] = useState(snippet?.orgId ?? PERSONAL);
    const [saving, setSaving] = useState(false);
    const [refused, setRefused] = useState<string | null>(null);

    const input = { id: snippet?.id ?? null, name, text, keyword: keyword.trim() ? keyword : null, orgId: orgId === PERSONAL ? null : orgId };
    const parsed = core.snippetSaveSchema.safeParse(input);
    // An emptied field is incomplete, not wrong: only a written keyword is judged.
    const keywordError = keyword.trim() && !core.snippetKeywordSchema.safeParse(keyword).success ? t("search.snippets.errors.keyword") : null;
    const unchanged =
        snippet !== null &&
        snippet.name === name.trim() &&
        snippet.text === text &&
        (snippet.keyword ?? "") === keyword.trim() &&
        (snippet.orgId ?? PERSONAL) === orgId;
    const blocked = !parsed.success || unchanged || saving;

    const submit = async () => {
        if (blocked) return;
        setSaving(true);
        const error = await store.save(input);
        setSaving(false);
        if (error) setRefused(error);
        else onClose();
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{snippet ? t("search.snippets.editTitle") : t("search.snippets.addTitle")}</DialogTitle>
                    <DialogDescription>{t("search.snippets.placeholderHint")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    <Labeled label={`${t("search.quicklinks.name")} *`} htmlFor="snippet-name">
                        <Input id="snippet-name" value={name} maxLength={core.SNIPPET_NAME_MAX} onChange={(event) => setName(event.target.value)} autoFocus />
                    </Labeled>
                    <Labeled label={`${t("search.snippets.text")} *`} htmlFor="snippet-text">
                        <Textarea id="snippet-text" rows={6} value={text} maxLength={core.SNIPPET_TEXT_MAX} onChange={(event) => setText(event.target.value)} />
                    </Labeled>
                    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                        <Labeled label={t("search.snippets.keyword")} htmlFor="snippet-keyword" hint={t("search.snippets.keywordHint")} error={keywordError}>
                            <Input
                                id="snippet-keyword"
                                className="font-mono"
                                value={keyword}
                                maxLength={core.SNIPPET_KEYWORD_MAX}
                                aria-invalid={keywordError ? true : undefined}
                                onChange={(event) => setKeyword(event.target.value)}
                            />
                        </Labeled>
                        <Labeled label={t("search.quicklinks.sharedWith")}>
                            <Select value={orgId} onValueChange={setOrgId} options={share} disabled={share.length < 2} />
                        </Labeled>
                    </div>
                    {refused ? (
                        <p role="alert" className="text-xs text-destructive">
                            {refused}
                        </p>
                    ) : null}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("search.quicklinks.cancel")}
                        </Button>
                        <Button type="submit" disabled={blocked} aria-disabled={blocked}>
                            {t("search.quicklinks.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
