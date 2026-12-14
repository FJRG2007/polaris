"use client";

/**
 * Bringing filters in: from a file, or as a copy of one somebody shared.
 *
 * What will be created is shown before anything is: each filter in a sentence,
 * which mailboxes it will apply to, and every folder and label it names that is
 * not here yet - each one mapped to one that is, made new, or left out. Nothing
 * is written until Import is pressed, and the server checks it all again.
 */

import * as core from "@polaris/core";
import { useMemo, useState } from "react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Select,
    cn,
    settingType,
    useToast
} from "@polaris/ui";
import * as words from "./filter-words";
import type { MailLabelView } from "@/lib/mailbox/labels";
import type { MailFolderView } from "@/lib/mailbox/views";
import { ScopePicker, type ScopeMailbox } from "./scope-picker";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { acceptSharedFilterAction, importFiltersAction } from "./actions";

/** Where the filters come from. */
export type ImportSource =
    | { readonly kind: "file"; readonly file: core.MailFilterFile }
    | { readonly kind: "shared"; readonly id: string; readonly from: string; readonly filter: core.MailFilterPortable };

/** A portable filter drawn as a sentence: its folder and label names stand in
 *  for the ids the sentence would look up. */
export function portableSentence(filter: core.MailFilterPortable, t: Parameters<typeof words.describeFilter>[2]) {
    const definition = core.mailFilterFromPortable(filter, {
        folder: (name) => `name:${name}`,
        label: (name) => `name:${name}`
    });
    const named = (id: string) => (id.startsWith("name:") ? id.slice(5) : undefined);
    return words.describeFilter(definition, { folderName: named, labelName: named }, t);
}

/** What each name becomes, as the select holds it. */
type Choice = "create" | "skip" | `existing:${string}`;

function targetOf(choice: Choice): core.MailFilterImportTarget {
    if (choice === "create") return { kind: "create" };
    if (choice === "skip") return { kind: "skip" };
    return { kind: "existing", id: choice.slice("existing:".length) };
}

export function ImportDialog({
    source,
    mailboxes,
    folders,
    labels,
    onClose,
    onDone
}: {
    source: ImportSource;
    /** The reader's own mailboxes: imported filters are always theirs. */
    mailboxes: readonly ScopeMailbox[];
    folders: readonly MailFolderView[];
    labels: readonly MailLabelView[];
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useTranslations("mailSettings");
    const toast = useToast();
    const list = source.kind === "file" ? source.file.filters : [source.filter];
    const needs = useMemo(() => core.mailFilterPortableNeeds(list), [list]);
    const [scope, setScope] = useState<core.MailFilterScope>(
        mailboxes.length === 1 ? { kind: "selected", mailboxes: [mailboxes[0]!.id] } : { kind: "all" }
    );
    const single = scope.kind === "selected" && scope.mailboxes.length === 1 ? scope.mailboxes[0]! : null;
    const mailboxFolders = useMemo(
        () => (single ? folders.filter((folder) => folder.accountId === single) : []),
        [folders, single]
    );
    const key = core.mailFilterNameKey;
    // A name that is already here maps to it; the rest are made, until chosen
    // otherwise. A folder is made only on the one mailbox it would be on.
    const [labelChoice, setLabelChoice] = useState<Record<string, Choice>>({});
    const [folderChoice, setFolderChoice] = useState<Record<string, Choice>>({});
    const labelFor = (name: string): Choice => {
        const held = labelChoice[key(name)];
        if (held) return held;
        const same = labels.find((label) => key(label.name) === key(name));
        return same ? `existing:${same.id}` : "create";
    };
    const folderFor = (name: string): Choice => {
        const held = folderChoice[key(name)];
        if (held && (held === "create" || held === "skip" || mailboxFolders.some((one) => `existing:${one.id}` === held)))
            return held;
        const same = mailboxFolders.find((folder) => key(folder.name) === key(name) || key(folder.path) === key(name));
        return same ? `existing:${same.id}` : "create";
    };
    const scopeIssue = scope.kind === "selected" && scope.mailboxes.length === 0 ? t("rules.scope.pickOne") : "";
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const submit = async () => {
        if (scopeIssue || busy) return;
        setBusy(true);
        setError("");
        const choice = {
            scope,
            labels: Object.fromEntries(needs.labels.map((name) => [key(name), targetOf(labelFor(name))])),
            folders: single
                ? Object.fromEntries(needs.folders.map((name) => [key(name), targetOf(folderFor(name))]))
                : {}
        };
        const answer = await (source.kind === "file"
            ? importFiltersAction({ ...choice, file: source.file })
            : acceptSharedFilterAction(source.id, choice)
        ).catch(() => ({ error: t("rules.list.unreachable") }));
        setBusy(false);
        if ("error" in answer && answer.error) {
            setError(answer.error);
            return;
        }
        const result = "result" in answer ? answer.result : undefined;
        toast.show({
            title: t("rules.import.done", { count: result?.created ?? 0 }),
            body: result?.skipped.length
                ? result.skipped.map((one) => `${one.name}: ${one.reason}`).join(" ")
                : undefined
        });
        onDone();
    };

    const labelOptions = (name: string) => [
        { value: "create", label: t("rules.import.createLabel", { name }) },
        ...labels.map((label) => ({ value: `existing:${label.id}`, label: t("rules.import.useExisting", { name: label.name }) })),
        { value: "skip", label: t("rules.import.skip") }
    ];
    const folderOptions = (name: string) => [
        { value: "create", label: t("rules.import.createFolder", { name }) },
        ...mailboxFolders.map((folder) => ({
            value: `existing:${folder.id}`,
            label: t("rules.import.useExisting", { name: folder.name })
        })),
        { value: "skip", label: t("rules.import.skip") }
    ];

    return (
        <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <DialogContent className="max-w-xl">
                <DialogHeader>
                    <DialogTitle>
                        {source.kind === "file"
                            ? t("rules.import.title", { count: list.length })
                            : t("rules.import.acceptTitle", { name: source.filter.name })}
                    </DialogTitle>
                    <DialogDescription>
                        {source.kind === "file"
                            ? t("rules.import.hint")
                            : t("rules.import.acceptHint", { from: source.from })}
                    </DialogDescription>
                </DialogHeader>

                <div className="flex min-w-0 flex-col gap-4">
                    <ol className="flex max-h-48 min-w-0 flex-col gap-2 overflow-y-auto">
                        {list.map((filter, index) => (
                            <li key={index} className="min-w-0 rounded-md border border-border px-3 py-2">
                                <p className={cn(settingType.body, "truncate font-medium")} title={filter.name}>
                                    {filter.name}
                                </p>
                                <p className={cn(settingType.hint, "break-words [overflow-wrap:anywhere]")}>
                                    {portableSentence(filter, t)}
                                </p>
                            </li>
                        ))}
                    </ol>

                    <ScopePicker
                        mailboxes={mailboxes}
                        value={scope}
                        onChange={setScope}
                        allLabel={t("rules.scope.allMine")}
                        issue={scopeIssue}
                    />

                    {needs.labels.length > 0 ? (
                        <section className="flex min-w-0 flex-col gap-2">
                            <h3 className={cn(settingType.body, "font-medium")}>{t("rules.import.labels")}</h3>
                            {needs.labels.map((name) => (
                                <label key={name} className="flex min-w-0 flex-wrap items-center gap-2">
                                    <span className={cn(settingType.body, "min-w-0 flex-[1_1_8rem] truncate")} title={name}>
                                        {name}
                                    </span>
                                    <Select
                                        className="w-56 max-w-full"
                                        aria-label={t("rules.import.labelFor", { name })}
                                        value={labelFor(name)}
                                        options={labelOptions(name)}
                                        onValueChange={(value) =>
                                            setLabelChoice((current) => ({ ...current, [key(name)]: value as Choice }))
                                        }
                                    />
                                </label>
                            ))}
                        </section>
                    ) : null}

                    {needs.folders.length > 0 ? (
                        <section className="flex min-w-0 flex-col gap-2">
                            <h3 className={cn(settingType.body, "font-medium")}>{t("rules.import.folders")}</h3>
                            {single ? (
                                needs.folders.map((name) => (
                                    <label key={name} className="flex min-w-0 flex-wrap items-center gap-2">
                                        <span
                                            className={cn(settingType.body, "min-w-0 flex-[1_1_8rem] truncate")}
                                            title={name}
                                        >
                                            {name}
                                        </span>
                                        <Select
                                            className="w-56 max-w-full"
                                            aria-label={t("rules.import.folderFor", { name })}
                                            value={folderFor(name)}
                                            options={folderOptions(name)}
                                            onValueChange={(value) =>
                                                setFolderChoice((current) => ({ ...current, [key(name)]: value as Choice }))
                                            }
                                        />
                                    </label>
                                ))
                            ) : (
                                <p className={cn(settingType.hint, "break-words")}>
                                    {t("rules.import.foldersNeedOne", { names: needs.folders.join(", ") })}
                                </p>
                            )}
                        </section>
                    ) : null}

                    {error ? (
                        <p role="alert" className={cn(settingType.body, "rounded-md bg-danger-soft px-3 py-2 text-danger-ink")}>
                            {error}
                        </p>
                    ) : null}

                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="ghost" onClick={onClose}>
                            {t("rules.import.cancel")}
                        </Button>
                        <Button
                            aria-disabled={Boolean(scopeIssue) || busy || undefined}
                            className={cn((scopeIssue || busy) && "opacity-60")}
                            onClick={() => void submit()}
                        >
                            {source.kind === "file"
                                ? t("rules.import.confirm", { count: list.length })
                                : t("rules.import.acceptConfirm")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
