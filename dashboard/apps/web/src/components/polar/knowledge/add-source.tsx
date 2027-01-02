"use client";

/**
 * The dialog that adds one source that is not a dropped file: from Drive, typed
 * text, a note, a web page or a connected database. Opens empty each time.
 */

import { useEffect, useState } from "react";
import { FileText, Folder } from "lucide-react";
import type { AddSource } from "@/lib/polar/knowledge/shared";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as actions from "@/app/(app)/polar/settings/knowledge-actions";
import {
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Skeleton,
    Textarea
} from "@polaris/ui";

export type AddKind = "drive" | "text" | "note" | "web" | "database";

type Table = { namespace: string | null; name: string };

const LIST = "flex max-h-60 flex-col overflow-y-auto overscroll-contain rounded-md border border-border p-1";
const ROW = "flex min-w-0 items-center gap-2 rounded px-2 py-1.5 text-start text-sm hover:bg-muted";

export function AddSourceDialog({
    knowledgeId,
    kind,
    onClose,
    onAdded
}: {
    knowledgeId: string;
    kind: AddKind;
    onClose: () => void;
    onAdded: () => void;
}) {
    const t = useTranslations("polar");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");

    const add = async (source: AddSource) => {
        setPending(true);
        setError("");
        const answer = await actions.addSourceAction(knowledgeId, source).catch(() => null);
        setPending(false);
        if (answer?.ok) {
            onAdded();
            return onClose();
        }
        const code = answer?.error;
        setError(
            t(
                `knowledge.refusals.${
                    code === "full" || code === "web" || code === "database" || code === "not_allowed" ? code : "failed"
                }`
            )
        );
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t(`knowledge.add.${kind}`)}</DialogTitle>
                    <DialogDescription>{t(`knowledge.addHint.${kind}`)}</DialogDescription>
                </DialogHeader>
                {kind === "drive" ? <FromDrive pending={pending} add={add} /> : null}
                {kind === "text" ? <FromText pending={pending} add={add} /> : null}
                {kind === "note" ? <FromNote pending={pending} add={add} /> : null}
                {kind === "web" ? <FromWeb pending={pending} add={add} /> : null}
                {kind === "database" ? <FromDatabase pending={pending} add={add} /> : null}
                {error ? (
                    <p role="alert" className="text-sm text-danger">
                        {error}
                    </p>
                ) : null}
            </DialogContent>
        </Dialog>
    );
}

interface FormProps {
    pending: boolean;
    add: (source: AddSource) => Promise<void>;
}

function Submit({ ready, onClick }: { ready: boolean; onClick: () => void }) {
    const t = useTranslations("polar");
    return (
        <div className="flex justify-end">
            <Button disabled={!ready} onClick={onClick}>
                {t("knowledge.addButton")}
            </Button>
        </div>
    );
}

function FromText({ pending, add }: FormProps) {
    const t = useTranslations("polar");
    const [title, setTitle] = useState("");
    const [text, setText] = useState("");
    return (
        <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1.5 text-sm">
                {t("knowledge.name")} *
                <Input value={title} maxLength={80} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
                {t("knowledge.text")} *
                <Textarea rows={8} value={text} onChange={(event) => setText(event.target.value)} />
            </label>
            <Submit
                ready={!pending && !!title.trim() && !!text.trim()}
                onClick={() => void add({ kind: "text", title, text })}
            />
        </div>
    );
}

function FromWeb({ pending, add }: FormProps) {
    const t = useTranslations("polar");
    const [url, setUrl] = useState("");
    const [sitemap, setSitemap] = useState(false);
    const valid = /^https?:\/\/[^\s/]+\.[^\s]+$/i.test(url.trim());
    return (
        <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1.5 text-sm">
                {t("knowledge.address")} *
                <Input
                    value={url}
                    inputMode="url"
                    placeholder="https://example.com/help"
                    onChange={(event) => setUrl(event.target.value)}
                />
            </label>
            <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={sitemap} onChange={(event) => setSitemap(event.target.checked)} />
                {t("knowledge.sitemap")}
            </label>
            <Submit ready={!pending && valid} onClick={() => void add({ kind: "web", url: url.trim(), sitemap })} />
        </div>
    );
}

function FromNote({ pending, add }: FormProps) {
    const t = useTranslations("polar");
    const [query, setQuery] = useState("");
    const [notes, setNotes] = useState<{ id: string; title: string }[] | null>(null);
    useEffect(() => {
        let live = true;
        const wait = setTimeout(async () => {
            const answer = await actions.noteChoicesAction(query);
            if (live) setNotes(answer.ok ? answer.value : []);
        }, 200);
        return () => {
            live = false;
            clearTimeout(wait);
        };
    }, [query]);
    return (
        <div className="flex flex-col gap-3">
            <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("knowledge.findNote")}
                aria-label={t("knowledge.findNote")}
            />
            {!notes ? (
                <Skeleton className="h-24 w-full" />
            ) : notes.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("knowledge.noNotes")}</p>
            ) : (
                <div className={LIST}>
                    {notes.map((note) => (
                        <button
                            key={note.id}
                            type="button"
                            className={ROW}
                            disabled={pending}
                            onClick={() => void add({ kind: "note", noteId: note.id })}
                        >
                            <FileText className="size-4 shrink-0 text-muted-foreground" />
                            <span className="truncate" title={note.title}>
                                {note.title || t("knowledge.untitled")}
                            </span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

function FromDrive({ pending, add }: FormProps) {
    const t = useTranslations("polar");
    const [source, setSource] = useState("");
    const [path, setPath] = useState("");
    const [choice, setChoice] = useState<actions.DriveChoice | null>(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let live = true;
        setFailed(false);
        void actions.driveFolderAction({ connectionId: source || null, path }).then((answer) => {
            if (!live) return;
            if (!answer.ok) return setFailed(true);
            setChoice(answer.value);
        });
        return () => {
            live = false;
        };
    }, [source, path]);
    if (!choice) return <Skeleton className="h-40 w-full" />;
    if (choice.sources.length === 0) return <p className="text-sm text-muted-foreground">{t("knowledge.noDrive")}</p>;
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <Select
                value={source}
                onValueChange={(value) => {
                    setSource(value);
                    setPath("");
                }}
                placeholder={t("knowledge.chooseStorage")}
                options={choice.sources.map((entry) => ({ value: entry.id, label: entry.name }))}
            />
            {source ? (
                <>
                    <p className="truncate text-xs text-muted-foreground" title={path}>
                        /{path}
                    </p>
                    {failed ? <p className="text-sm text-danger">{t("knowledge.errors.no_access")}</p> : null}
                    <div className={LIST}>
                        {path ? (
                            <button
                                type="button"
                                className={ROW}
                                onClick={() => setPath(path.split("/").slice(0, -1).join("/"))}
                            >
                                ..
                            </button>
                        ) : null}
                        {choice.entries.map((entry) => (
                            <button
                                key={entry.path}
                                type="button"
                                className={ROW}
                                disabled={pending}
                                onClick={() =>
                                    entry.dir
                                        ? setPath(entry.path)
                                        : void add({ kind: "drive", connectionId: source, path: entry.path, dir: false })
                                }
                            >
                                {entry.dir ? (
                                    <Folder className="size-4 shrink-0 text-muted-foreground" />
                                ) : (
                                    <FileText className="size-4 shrink-0 text-muted-foreground" />
                                )}
                                <span className="truncate" title={entry.name}>
                                    {entry.name}
                                </span>
                            </button>
                        ))}
                    </div>
                    <div className="flex justify-end">
                        <Button
                            disabled={pending || !path}
                            onClick={() => void add({ kind: "drive", connectionId: source, path, dir: true })}
                        >
                            {t("knowledge.addFolder")}
                        </Button>
                    </div>
                </>
            ) : null}
        </div>
    );
}

function FromDatabase({ pending, add }: FormProps) {
    const t = useTranslations("polar");
    const [connections, setConnections] = useState<{ id: string; name: string }[] | null>(null);
    const [connection, setConnection] = useState("");
    const [tables, setTables] = useState<Table[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [picked, setPicked] = useState<Table[]>([]);
    const [statement, setStatement] = useState("");
    useEffect(() => {
        void actions.databaseChoicesAction().then((answer) => setConnections(answer.ok ? answer.value : []));
    }, []);
    useEffect(() => {
        setTables(null);
        setPicked([]);
        setFailed(false);
        if (!connection) return;
        let live = true;
        void actions.tableChoicesAction(connection).then((answer) => {
            if (!live) return;
            setFailed(!answer.ok);
            setTables(answer.ok ? answer.value : []);
        });
        return () => {
            live = false;
        };
    }, [connection]);
    if (!connections) return <Skeleton className="h-24 w-full" />;
    if (connections.length === 0) return <p className="text-sm text-muted-foreground">{t("knowledge.noDatabase")}</p>;
    const keyOf = (table: Table) => `${table.namespace ?? ""}.${table.name}`;
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <p className="rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-sm">
                {t("knowledge.rowsWarning")}
            </p>
            <Select
                value={connection}
                onValueChange={setConnection}
                placeholder={t("knowledge.chooseDatabase")}
                options={connections.map((entry) => ({ value: entry.id, label: entry.name }))}
            />
            {connection ? (
                <>
                    {!tables ? (
                        <Skeleton className="h-24 w-full" />
                    ) : failed ? (
                        <p className="text-sm text-danger">{t("knowledge.errors.db_unreachable")}</p>
                    ) : (
                        <div className={LIST}>
                            {tables.map((table) => (
                                <label key={keyOf(table)} className={ROW}>
                                    <Checkbox
                                        disabled={!!statement.trim()}
                                        checked={picked.some((one) => keyOf(one) === keyOf(table))}
                                        onChange={(event) => {
                                            const on = event.target.checked;
                                            setPicked((now) =>
                                                on
                                                    ? [...now, table].slice(0, 20)
                                                    : now.filter((one) => keyOf(one) !== keyOf(table))
                                            );
                                        }}
                                    />
                                    <span className="truncate" title={keyOf(table)}>
                                        {table.name}
                                    </span>
                                </label>
                            ))}
                        </div>
                    )}
                    <label className="flex flex-col gap-1.5 text-sm">
                        {t("knowledge.statement")}
                        <Textarea
                            rows={3}
                            value={statement}
                            placeholder="SELECT ..."
                            onChange={(event) => setStatement(event.target.value)}
                        />
                    </label>
                </>
            ) : null}
            <Submit
                ready={!pending && !!connection && (picked.length > 0 || !!statement.trim())}
                onClick={() =>
                    void add({
                        kind: "database",
                        connectionId: connection,
                        tables: statement.trim() ? [] : picked,
                        statement: statement.trim()
                    })
                }
            />
        </div>
    );
}
