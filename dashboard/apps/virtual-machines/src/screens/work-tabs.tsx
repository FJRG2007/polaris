"use client";

/**
 * Working inside a machine without a terminal: run a command and read what it
 * said, and open, bring in and delete files.
 */

import { useVmT } from "./i18n";
import * as actions from "../actions/machines";
import { hostUi } from "@polaris/app-host/client";
import { Badge, Button, Input } from "@polaris/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Download, Trash2, Upload } from "lucide-react";
import { commandSchema, machinePath, MAX_UPLOAD } from "../model/catalog";

type Target = { connectionId: string; name: string };
type OnError = (error: string | null) => void;

// --- Commands -----------------------------------------------------------------

interface Ran {
    readonly id: number;
    readonly command: string;
    /** Null while it runs. */
    readonly result: { exitCode: number; stdout: string; stderr: string; truncated: boolean } | null;
}

/** What `timeout` answers for a command it had to end. */
const TOOK_TOO_LONG = 124;

export function CommandTab({ target, onError }: { target: Target; onError: OnError }) {
    const t = useVmT();
    const [command, setCommand] = useState("");
    const [ran, setRan] = useState<Ran[]>([]);
    const next = useRef(0);
    const working = ran.some((one) => one.result === null);
    const ready = commandSchema.safeParse({ ...target, command }).success && !working;

    const run = async () => {
        if (!ready) return;
        const id = next.current++;
        const line = command.trim();
        setRan((all) => [{ id, command: line, result: null }, ...all].slice(0, 20));
        setCommand("");
        const answer = await actions.commandAction({ ...target, command: line });
        if (!answer.ok) {
            setRan((all) => all.filter((one) => one.id !== id));
            setCommand((typed) => typed || line);
            return onError(answer.error);
        }
        onError(null);
        setRan((all) => all.map((one) => (one.id === id ? { ...one, result: answer.result } : one)));
    };

    return (
        <div className="flex flex-col gap-3">
            <form
                className="flex gap-2"
                onSubmit={(event) => {
                    event.preventDefault();
                    void run();
                }}
            >
                <Input
                    value={command}
                    onChange={(event) => setCommand(event.target.value)}
                    className="min-w-0 flex-1 font-mono"
                    placeholder="uname -a"
                    aria-label={t("command.label")}
                    autoComplete="off"
                    spellCheck={false}
                />
                <Button type="submit" aria-disabled={!ready} disabled={working}>
                    {t(working ? "command.working" : "command.run")}
                </Button>
            </form>
            <p className="text-xs text-muted-foreground">{t("command.hint")}</p>
            <ul className="flex flex-col gap-3">
                {ran.map((one) => (
                    <li key={one.id} className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3">
                        <div className="flex items-center gap-2">
                            <code className="min-w-0 flex-1 truncate text-xs" title={one.command}>
                                <hostUi.jsonView.CodeLine value={one.command} language="bash" />
                            </code>
                            {one.result && (
                                <Badge variant={one.result.exitCode === 0 ? "success" : "danger"}>
                                    {one.result.exitCode === TOOK_TOO_LONG ? t("command.tooLong") : t("command.exit", { code: one.result.exitCode })}
                                </Badge>
                            )}
                        </div>
                        {one.result === null ? (
                            <div className="h-8 animate-pulse rounded-md bg-muted" />
                        ) : (
                            <>
                                {one.result.truncated && <p className="text-xs text-muted-foreground">{t("command.truncated")}</p>}
                                <Output text={one.result.stdout} label={t("command.output")} />
                                <Output text={one.result.stderr} label={t("command.errors")} />
                                {!one.result.stdout && !one.result.stderr && <p className="text-xs text-muted-foreground">{t("command.silent")}</p>}
                            </>
                        )}
                    </li>
                ))}
            </ul>
        </div>
    );
}

function Output({ text, label }: { text: string; label: string }) {
    if (!text) return null;
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>{label}</span>
                <hostUi.copyButton.CopyButton value={text} />
            </div>
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted p-2 text-xs">{text}</pre>
        </div>
    );
}

// --- Files --------------------------------------------------------------------

/** What is open: a folder's names, or a file's bytes. */
type Open = { readonly path: string; readonly entries: string[] } | { readonly path: string; readonly bytes: Uint8Array };

const SHOWN = 200;
const MAX_VIEW = 512 * 1024;

const join = (folder: string, name: string) => (folder === "/" ? `/${name}` : `${folder}/${name}`);
const parent = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The bytes as text, or null where they are not text a screen can show. */
export function asText(bytes: Uint8Array): string | null {
    if (bytes.length > MAX_VIEW || bytes.subarray(0, 8192).includes(0)) return null;
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        return null;
    }
}

function readBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });
}

export function FilesTab({ target, onError }: { target: Target; onError: OnError }) {
    const t = useVmT();
    const [confirm, confirmDialog] = hostUi.confirmDialog.useConfirm();
    const [open, setOpen] = useState<Open | null>(null);
    const [wanted, setWanted] = useState("/");
    const [search, setSearch] = useState("");
    const [shown, setShown] = useState(SHOWN);
    const [working, setWorking] = useState(false);
    const picker = useRef<HTMLInputElement>(null);
    const asked = useRef(0);

    const go = useCallback(
        async (path: string) => {
            const turn = ++asked.current;
            setWanted(path);
            const answer = await actions.readPathAction({ ...target, path });
            // Another one was opened while this one was on its way.
            if (turn !== asked.current) return;
            if (!answer.ok) {
                setOpen((now) => {
                    if (now) setWanted(now.path);
                    return now ?? { path: "/", entries: [] };
                });
                return onError(answer.error);
            }
            onError(null);
            setSearch("");
            setShown(SHOWN);
            setOpen(answer.entries ? { path, entries: answer.entries.sort((a, b) => a.localeCompare(b)) } : { path, bytes: Uint8Array.from(atob(answer.content ?? ""), (one) => one.charCodeAt(0)) });
        },
        [target.connectionId, target.name] // eslint-disable-line react-hooks/exhaustive-deps
    );
    useEffect(() => void go("/"), [go]);

    const folder = open && "entries" in open ? open.path : open ? parent(open.path) : "/";

    const upload = async (file: File) => {
        if (file.size > MAX_UPLOAD) return onError(t("files.tooLarge"));
        const path = join(folder, file.name);
        if (!machinePath.safeParse(path).success) return onError(t("errors.checkInput"));
        if (open && "entries" in open && open.entries.includes(file.name)) {
            const yes = await confirm({ title: t("files.replaceTitle", { name: file.name }), description: t("files.replaceDescription"), confirmLabel: t("files.replace"), danger: true });
            if (!yes) return;
        }
        setWorking(true);
        const content = await readBase64(file).catch(() => null);
        const answer = content === null ? null : await actions.writeFileAction({ ...target, path, content });
        setWorking(false);
        if (!answer) return onError(t("errors.generic"));
        if (!answer.ok) return onError(answer.error);
        await go(folder);
    };

    const remove = async (path: string) => {
        const yes = await confirm({ title: t("files.deleteTitle", { name: base(path) }), description: t("files.deleteDescription"), confirmLabel: t("files.delete"), danger: true });
        if (!yes) return;
        setWorking(true);
        const answer = await actions.deleteFileAction({ ...target, path });
        setWorking(false);
        if (!answer.ok) return onError(answer.error);
        await go(parent(path));
    };

    const download = (path: string, bytes: Uint8Array) => {
        const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
        const link = document.createElement("a");
        link.href = url;
        link.download = base(path);
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    };

    const parts = wanted.split("/").filter(Boolean);
    const found = open && "entries" in open ? open.entries.filter((one) => one.toLowerCase().includes(search.trim().toLowerCase())) : [];
    const text = open && "bytes" in open ? asText(open.bytes) : null;

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                <nav aria-label={t("files.path")} className="flex min-w-0 flex-1 basis-48 flex-wrap items-center text-sm">
                    <Button size="sm" variant="ghost" onClick={() => void go("/")}>
                        /
                    </Button>
                    {parts.map((part, index) => (
                        <span key={`${index}-${part}`} className="flex min-w-0 items-center">
                            {index > 0 && <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />}
                            <Button size="sm" variant="ghost" className="min-w-0 max-w-48" title={part} onClick={() => void go(`/${parts.slice(0, index + 1).join("/")}`)}>
                                <span className="truncate">{part}</span>
                            </Button>
                        </span>
                    ))}
                </nav>
                {open && "bytes" in open ? (
                    <>
                        <Button size="sm" variant="outline" onClick={() => download(open.path, open.bytes)}>
                            <Download className="size-4 shrink-0" />
                            {t("files.download")}
                        </Button>
                        <Button size="sm" variant="ghost" disabled={working} onClick={() => void remove(open.path)} aria-label={t("files.delete")}>
                            <Trash2 className="size-4 shrink-0" />
                        </Button>
                    </>
                ) : (
                    <Button size="sm" variant="outline" disabled={working || !open} onClick={() => picker.current?.click()}>
                        <Upload className="size-4 shrink-0" />
                        {t(working ? "files.working" : "files.upload")}
                    </Button>
                )}
                <input
                    ref={picker}
                    type="file"
                    className="hidden"
                    aria-hidden
                    tabIndex={-1}
                    onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (file) void upload(file);
                    }}
                />
            </div>
            {open === null || wanted !== open.path ? (
                <div className="h-40 animate-pulse rounded-md bg-muted" />
            ) : "entries" in open ? (
                open.entries.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("files.empty")}</p>
                ) : (
                    <>
                        {open.entries.length > 12 && <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("files.search")} aria-label={t("files.search")} />}
                        {found.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("machines.noMatch")}</p>
                        ) : (
                            <ul className="flex max-h-96 flex-col divide-y divide-border overflow-y-auto rounded-md border border-border">
                                {found.slice(0, shown).map((entry) => (
                                    <li key={entry}>
                                        <button type="button" className="block w-full truncate px-3 py-2 text-left text-sm hover:bg-muted" title={entry} onClick={() => void go(join(open.path, entry))}>
                                            {entry}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                        {found.length > shown && (
                            <Button size="sm" variant="outline" className="self-center" onClick={() => setShown((count) => count + SHOWN)}>
                                {t("activity.more")}
                            </Button>
                        )}
                    </>
                )
            ) : text === null ? (
                <p className="text-sm text-muted-foreground">{t("files.noPreview")}</p>
            ) : text === "" ? (
                <p className="text-sm text-muted-foreground">{t("files.emptyFile")}</p>
            ) : (
                <hostUi.jsonView.CodeView value={text} language={base(open.path).split(".").pop() ?? "txt"} label={base(open.path)} className="max-h-96 overflow-auto" />
            )}
            {confirmDialog}
        </div>
    );
}
