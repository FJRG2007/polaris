"use client";

/**
 * Comet's quicklinks, under Settings > Search: the account's own and the ones
 * its organizations share, added and changed in a dialog, imported from and
 * exported to Raycast's JSON file.
 */

import * as core from "@polaris/core";
import { useMemo, useRef, useState } from "react";
import { DropZone } from "@/components/drop-zone";
import { QuicklinkIcon } from "@/components/quicklink-icon";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useQuicklinks, type Quicklinks } from "@/lib/search/use-quicklinks";
import { Download, FileUp, Pencil, Plus, Trash2, Upload } from "lucide-react";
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
    useToast
} from "@polaris/ui";

export const PERSONAL = "personal";

/** What the import dialog needs of a list: where it may share, and how to bring a file in. */
export interface ImportTarget {
    readonly orgs: readonly { id: string; name: string }[];
    readonly importFile: (entries: unknown, orgId: string | null) => Promise<{ added: number; skipped: number; rejected: number } | { error: string }>;
}

/** The i18n block a list's import dialog speaks from. */
export type ImportWords = "search.quicklinks" | "search.snippets";

export function QuicklinksSection() {
    const t = useTranslations("components");
    const toast = useToast();
    const store = useQuicklinks(true);
    const { quicklinks, loaded } = store;
    const [editing, setEditing] = useState<core.Quicklink | "new" | null>(null);
    const [deleting, setDeleting] = useState<core.Quicklink | null>(null);
    const [importing, setImporting] = useState(false);

    const exportFile = () => {
        const own = quicklinks.filter((quicklink) => !quicklink.orgId);
        const url = URL.createObjectURL(new Blob([JSON.stringify(core.quicklinkFile(own), null, 2)], { type: "application/json" }));
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = "quicklinks.json";
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                        <h2 className="text-sm font-medium">{t("search.quicklinks.title")}</h2>
                        <p className="text-xs text-muted-foreground">{t("search.quicklinks.intro")}</p>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-1.5">
                        <Button size="sm" variant="ghost" onClick={() => setImporting(true)}>
                            <Upload className="size-4" aria-hidden="true" />
                            {t("search.quicklinks.import")}
                        </Button>
                        <Button
                            size="sm"
                            variant="ghost"
                            onClick={exportFile}
                            disabled={!quicklinks.some((quicklink) => !quicklink.orgId)}
                            title={t("search.quicklinks.exportHint")}
                        >
                            <Download className="size-4" aria-hidden="true" />
                            {t("search.quicklinks.export")}
                        </Button>
                        <Button size="sm" onClick={() => setEditing("new")}>
                            <Plus className="size-4" aria-hidden="true" />
                            {t("search.quicklinks.add")}
                        </Button>
                    </div>
                </div>
                {quicklinks.length === 0 && !loaded ? (
                    <Skeleton className="h-10 w-full" />
                ) : quicklinks.length === 0 ? (
                    <EmptyState title={t("search.quicklinks.emptyTitle")} description={t("search.quicklinks.emptyBody")} />
                ) : (
                    <ul className="flex flex-col divide-y divide-border" data-testid="quicklinks">
                        {quicklinks.map((quicklink) => (
                            <li key={quicklink.id} className="flex min-w-0 items-center gap-3 py-2">
                                <QuicklinkIcon quicklink={quicklink} />
                                <div className="min-w-0 flex-1">
                                    <p className="truncate text-sm" title={quicklink.name}>
                                        {quicklink.name}
                                    </p>
                                    <p className="truncate font-mono text-xs text-muted-foreground" title={quicklink.link}>
                                        {quicklink.link}
                                    </p>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                    {quicklink.alias ? (
                                        <span className="max-w-24 truncate rounded-md border border-border px-1.5 py-0.5 font-mono text-xs" title={quicklink.alias}>
                                            {quicklink.alias}
                                        </span>
                                    ) : null}
                                    {quicklink.orgName ? (
                                        <span className="max-w-32 truncate rounded-md bg-muted px-1.5 py-0.5 text-xs" title={quicklink.orgName}>
                                            {quicklink.orgName}
                                        </span>
                                    ) : null}
                                    {quicklink.editable ? (
                                        <>
                                            <Button
                                                size="icon-sm"
                                                variant="ghost"
                                                aria-label={t("search.quicklinks.edit", { name: quicklink.name })}
                                                title={t("search.quicklinks.edit", { name: quicklink.name })}
                                                onClick={() => setEditing(quicklink)}
                                            >
                                                <Pencil className="size-4" aria-hidden="true" />
                                            </Button>
                                            <Button
                                                size="icon-sm"
                                                variant="ghost"
                                                aria-label={t("search.quicklinks.delete", { name: quicklink.name })}
                                                title={t("search.quicklinks.delete", { name: quicklink.name })}
                                                onClick={() => setDeleting(quicklink)}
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
                <QuicklinkDialog
                    key={editing === "new" ? "new" : editing.id}
                    store={store}
                    quicklink={editing === "new" ? null : editing}
                    onClose={() => setEditing(null)}
                />
            ) : null}
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && setDeleting(null)}
                name={deleting?.name ?? ""}
                requireTyping={false}
                kind={t("search.quicklinks.kind")}
                description={deleting?.orgName ? t("search.quicklinks.deleteShared", { org: deleting.orgName }) : undefined}
                onConfirm={() => {
                    const target = deleting;
                    setDeleting(null);
                    if (target) void store.remove(target.id).then((error) => error && toast.show({ key: "quicklinks", title: error }));
                }}
            />
            {importing ? <ImportDialog store={store} words="search.quicklinks" onClose={() => setImporting(false)} /> : null}
        </Card>
    );
}

export function useShareOptions(store: Pick<ImportTarget, "orgs">) {
    const t = useTranslations("components");
    return useMemo(
        () => [{ value: PERSONAL, label: t("search.quicklinks.justMe") }, ...store.orgs.map((org) => ({ value: org.id, label: org.name }))],
        [store.orgs, t]
    );
}

function QuicklinkDialog({ store, quicklink, onClose }: { store: Quicklinks; quicklink: core.Quicklink | null; onClose: () => void }) {
    const t = useTranslations("components");
    const share = useShareOptions(store);
    const [name, setName] = useState(quicklink?.name ?? "");
    const [link, setLink] = useState(quicklink?.link ?? "");
    const [icon, setIcon] = useState<string>(quicklink?.icon ?? "site");
    const [openWith, setOpenWith] = useState<string>(quicklink?.openWith ?? "default");
    const [alias, setAlias] = useState(quicklink?.alias ?? "");
    const [orgId, setOrgId] = useState(quicklink?.orgId ?? PERSONAL);
    const [saving, setSaving] = useState(false);
    const [refused, setRefused] = useState<string | null>(null);

    const input = {
        id: quicklink?.id ?? null,
        name,
        link,
        icon: icon === "site" ? null : (icon as core.QuicklinkIcon),
        openWith: openWith as core.QuicklinkBrowser,
        alias: alias.trim() ? alias : null,
        orgId: orgId === PERSONAL ? null : orgId
    };
    const parsed = core.quicklinkSaveSchema.safeParse(input);
    const issue = (field: string) => (parsed.success ? null : parsed.error.issues.find((one) => one.path[0] === field));
    // An emptied field is incomplete, not wrong: only a written one is judged.
    const linkError = link.trim() && issue("link") ? t("search.quicklinks.errors.link") : null;
    const aliasError = alias.trim() && issue("alias") ? t("search.items.errors.alias") : null;
    const args = parsed.success ? core.templateArguments(parsed.data.link) : [];
    const unchanged =
        quicklink !== null &&
        quicklink.name === name.trim() &&
        quicklink.link === link.trim() &&
        (quicklink.icon ?? "site") === icon &&
        quicklink.openWith === openWith &&
        (quicklink.alias ?? "") === core.normalizeLauncherAlias(alias) &&
        (quicklink.orgId ?? PERSONAL) === orgId;

    const submit = async () => {
        if (!parsed.success || unchanged || saving) return;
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
                    <DialogTitle>{quicklink ? t("search.quicklinks.editTitle") : t("search.quicklinks.addTitle")}</DialogTitle>
                    <DialogDescription>{t("search.quicklinks.placeholderHint")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    <Labeled label={`${t("search.quicklinks.name")} *`} htmlFor="quicklink-name">
                        <Input id="quicklink-name" value={name} maxLength={core.QUICKLINK_NAME_MAX} onChange={(event) => setName(event.target.value)} autoFocus />
                    </Labeled>
                    <Labeled label={`${t("search.quicklinks.link")} *`} htmlFor="quicklink-link" error={linkError}>
                        <Input
                            id="quicklink-link"
                            className="font-mono"
                            value={link}
                            maxLength={core.QUICKLINK_LINK_MAX}
                            placeholder="https://github.com/search?q={argument name=&quot;term&quot;}"
                            aria-invalid={linkError ? true : undefined}
                            onChange={(event) => setLink(event.target.value)}
                        />
                    </Labeled>
                    {args.length > 0 ? (
                        <p className="text-xs text-muted-foreground">
                            {t("search.quicklinks.asks", { names: args.map((argument) => argument.name).join(", ") })}
                        </p>
                    ) : null}
                    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                        <Labeled label={t("search.quicklinks.icon")}>
                            <Select
                                value={icon}
                                onValueChange={setIcon}
                                options={[
                                    { value: "site", label: t("search.quicklinks.siteIcon") },
                                    ...core.QUICKLINK_ICONS.map((value) => ({
                                        value,
                                        label: t(`search.quicklinks.icons.${value}`),
                                        icon: <QuicklinkIcon quicklink={{ icon: value, link: "", name: value }} size={14} />
                                    }))
                                ]}
                            />
                        </Labeled>
                        <Labeled label={t("search.quicklinks.openWith")} hint={t("search.quicklinks.openWithHint")}>
                            <Select
                                value={openWith}
                                onValueChange={setOpenWith}
                                options={core.QUICKLINK_BROWSERS.map((value) => ({ value, label: t(`search.quicklinks.browsers.${value}`) }))}
                            />
                        </Labeled>
                        <Labeled label={t("search.quicklinks.alias")} htmlFor="quicklink-alias" error={aliasError}>
                            <Input
                                id="quicklink-alias"
                                className="font-mono"
                                value={alias}
                                maxLength={core.LAUNCHER_ALIAS_MAX}
                                aria-invalid={aliasError ? true : undefined}
                                onChange={(event) => setAlias(event.target.value)}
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
                        <Button type="submit" disabled={!parsed.success || unchanged || saving} aria-disabled={!parsed.success || unchanged || saving}>
                            {t("search.quicklinks.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

export function ImportDialog({ store, words, onClose }: { store: ImportTarget; words: ImportWords; onClose: () => void }) {
    const t = useTranslations("components");
    const toast = useToast();
    const share = useShareOptions(store);
    const picker = useRef<HTMLInputElement>(null);
    const [orgId, setOrgId] = useState(PERSONAL);
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<string | null>(null);

    const read = async (file: File) => {
        setBusy(true);
        setRefused(null);
        let entries: unknown;
        try {
            entries = JSON.parse(await file.text());
        } catch {
            setBusy(false);
            setRefused(t(`${words}.errors.file`));
            return;
        }
        const answer = await store.importFile(entries, orgId === PERSONAL ? null : orgId);
        setBusy(false);
        if ("error" in answer) {
            setRefused(answer.error || t(`${words}.errors.failed`));
            return;
        }
        toast.show({
            key: "quicklinks-import",
            title: t(`${words}.imported`, { added: answer.added, skipped: answer.skipped, rejected: answer.rejected })
        });
        onClose();
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t(`${words}.importTitle`)}</DialogTitle>
                    <DialogDescription>{t(`${words}.importIntro`)}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    {share.length > 1 ? (
                        <Labeled label={t("search.quicklinks.sharedWith")}>
                            <Select value={orgId} onValueChange={setOrgId} options={share} />
                        </Labeled>
                    ) : null}
                    <DropZone
                        disabled={busy}
                        label={t(`${words}.importFile`)}
                        onChoose={() => picker.current?.click()}
                        onFiles={(files) => {
                            const file = files[0];
                            if (file) void read(file);
                        }}
                        className="flex flex-col items-center gap-2 rounded-lg px-4 py-5 text-center"
                    >
                        <FileUp className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="text-sm text-muted-foreground">{t(`${words}.importDrop`)}</span>
                    </DropZone>
                    <input
                        ref={picker}
                        type="file"
                        accept="application/json,.json"
                        className="hidden"
                        onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = "";
                            if (file) void read(file);
                        }}
                    />
                    {refused ? (
                        <p role="alert" className="text-xs text-destructive">
                            {refused}
                        </p>
                    ) : null}
                </div>
            </DialogContent>
        </Dialog>
    );
}

export function Labeled({
    label,
    htmlFor,
    hint,
    error,
    children
}: {
    label: string;
    htmlFor?: string;
    hint?: string;
    error?: string | null;
    children: React.ReactNode;
}) {
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={htmlFor} className="text-xs font-medium">
                {label}
            </label>
            {children}
            {error ? (
                <p className="text-xs text-destructive">{error}</p>
            ) : hint ? (
                <p className="text-xs text-muted-foreground">{hint}</p>
            ) : null}
        </div>
    );
}
