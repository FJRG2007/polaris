"use client";

/**
 * Writing a snippet: a title, an optional note, and one or more named files with
 * their own language and their own painted editor.
 *
 * The same component writes a new snippet and edits an existing one, because
 * they are the same screen with a different verb - the only real difference is
 * that a new one can be shared as it is saved, and an existing one already has
 * its own sharing controls on the page.
 *
 * Sealing is offered only when writing: it encrypts every file here, in the
 * browser, under a key that goes in the link's fragment and never reaches the
 * server. That cannot be turned on later without re-sending the link, so it is
 * not offered as an edit.
 */

import { useDisplayFormat } from "@/components/display-format";
import Link from "next/link";
import type { NamespaceKey } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useRouter } from "next/navigation";
import { CodeSurface } from "@/components/code-surface";
import { useMemo, useState, type FormEvent } from "react";
import { Check, Copy, Loader2, Plus, Save, X } from "lucide-react";
import { CODE_LANGUAGES, languageForFile } from "@/lib/code-language";
import { generateSealKey, seal, withSealKey } from "@/lib/browser-seal";
import { MAX_SNIPPET_FILES, MAX_SNIPPET_TOTAL_CHARS } from "@polaris/core";
import { createSnippetAction, updateSnippetAction } from "./snippet-actions";
import { Button, Card, CardBody, Input, isDirty, Select, Textarea, Checkbox } from "@polaris/ui";
import { writeClipboardText } from "@polaris/ui/clipboard";

export interface EditorFile {
    name: string;
    language: string;
    body: string;
}

export interface EditorSnippet {
    id: string;
    title: string;
    description: string | null;
    files: EditorFile[];
}

/**
 * What the picker means by "work it out yourself", which is what it is set to
 * until somebody says otherwise.
 *
 * Stored as the empty string because that is what "no language chosen" already
 * meant everywhere else. The name is the thing to read: a file called
 * `snippet.py` is Python, and asking somebody to say so twice - once in the name
 * and once in a dropdown - is asking them to do the computer's job.
 */
const AUTO = "";

/** No highlighting at all, said deliberately. It has to be a value of its own:
 *  without one, "leave this as plain text" and "have a look at the name" are the
 *  same answer, and a file called `notes.py` cannot be left alone. */
const PLAIN = "text";

const GRAMMARS = CODE_LANGUAGES.map((language) => ({
    value: language.id,
    label: language.label
}));

const VISIBILITY_OPTIONS = [
    { value: "private", label: "snippetShare.visibility.private" },
    { value: "link", label: "snippetShare.visibility.link" }
] as const satisfies readonly { value: string; label: NamespaceKey<"drive"> }[];

function emptyFile(index: number): EditorFile {
    return {
        name: index === 0 ? "snippet.txt" : `file-${index + 1}.txt`,
        language: AUTO,
        body: ""
    };
}

/** The grammar a file ends up in: what was picked, or what its name says. */
function resolvedLanguage(file: EditorFile): string {
    if (file.language !== AUTO) return file.language;
    return languageForFile(file.name)?.id ?? PLAIN;
}

export function SnippetEditor({ snippet }: { snippet?: EditorSnippet }) {
    const numberLocale = useDisplayFormat().numberLocale;
    const t = useTranslations("drive");
    const router = useRouter();
    const editing = snippet !== undefined;
    const [title, setTitle] = useState(snippet?.title ?? "");
    const [description, setDescription] = useState(snippet?.description ?? "");
    const [files, setFiles] = useState<EditorFile[]>(snippet?.files ?? [emptyFile(0)]);
    const [active, setActive] = useState(0);
    const [visibility, setVisibility] = useState("private");
    const [sealed, setSealed] = useState(false);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // An edit put back to the snippet as it is saves nothing. The files are
    // compared exactly: whitespace inside code is part of the code.
    const unchanged =
        snippet !== undefined &&
        !isDirty(
            { title: snippet.title, description: snippet.description, files: snippet.files },
            { title, description, files },
            (value) => ({ ...value, files: JSON.stringify(value.files) })
        );
    const [link, setLink] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);

    const current = files[active] ?? files[0]!;
    const used = useMemo(() => files.reduce((total, file) => total + file.body.length, 0), [files]);

    function patchFile(index: number, patch: Partial<EditorFile>): void {
        setFiles((prev) => prev.map((file, at) => (at === index ? { ...file, ...patch } : file)));
    }

    function addFile(): void {
        setFiles((prev) => {
            if (prev.length >= MAX_SNIPPET_FILES) return prev;
            setActive(prev.length);
            return [...prev, emptyFile(prev.length)];
        });
    }

    function removeFile(index: number): void {
        setFiles((prev) => (prev.length === 1 ? prev : prev.filter((_, at) => at !== index)));
        setActive((prev) => (prev >= index && prev > 0 ? prev - 1 : prev));
    }

    /**
     * The language a file is painted in. Guessing from the name is what makes
     * pasting an .env into a file called `.env` do the right thing without a
     * second decision.
     */
    function languageOf(file: EditorFile): string {
        const language = resolvedLanguage(file);
        return language === PLAIN ? "" : language;
    }

    /**
     * The picker, with the automatic answer saying what it worked out.
     *
     * "Auto" alone would leave somebody looking at a `.py` file wondering
     * whether anything happened, so the option carries the answer: renaming the
     * file to `snippet.py` turns it into "Auto - Python" as the letters are
     * typed.
     */
    const languageOptions = useMemo(() => {
        const detected = languageForFile(current.name);
        return [
            {
                value: AUTO,
                label: detected
                    ? t("snippetEditor.autoNamed", { language: detected.label })
                    : t("snippetEditor.autoPlainText")
            },
            { value: PLAIN, label: t("snippetEditor.plainText") },
            ...GRAMMARS
        ];
    }, [current.name]);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (used > MAX_SNIPPET_TOTAL_CHARS) {
            setError("This snippet is too large.");
            return;
        }
        if (files.some((file) => file.body.trim() === "")) {
            setError("Every file needs something in it.");
            return;
        }

        setPending(true);
        setError(null);

        // Sealing happens before anything leaves the browser, and the language is
        // dropped with it: what the server stores is ciphertext, and labeling it
        // would be a claim about bytes nobody there can read.
        const key = sealed ? await generateSealKey() : null;
        const payload = key
            ? await Promise.all(
                  files.map(async (file) => ({
                      name: file.name,
                      language: "",
                      body: await seal(file.body, key)
                  }))
              )
            : // What was worked out is what is stored, so the snippet is painted
              // the same way for everybody who opens it - and so re-opening it
              // shows the language rather than guessing again from a name that may
              // have been changed since.
              files.map((file) => ({ ...file, language: resolvedLanguage(file) }));

        if (editing) {
            const result = await updateSnippetAction(snippet.id, {
                title: title.trim() || undefined,
                description: description.trim() || null,
                files: payload
            });
            setPending(false);
            if (result.error) {
                setError(result.error);
                return;
            }
            router.push("/drive/snippets");
            router.refresh();
            return;
        }

        const result = await createSnippetAction({
            title: title.trim() || undefined,
            description: description.trim() || undefined,
            visibility,
            clientSealed: sealed,
            files: payload
        });
        setPending(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        if (result.url) {
            setLink(key ? withSealKey(result.url, key) : result.url);
            return;
        }
        router.push("/drive/snippets");
        router.refresh();
    }

    if (link) {
        return (
            <Card>
                <CardBody className="flex flex-col gap-3">
                    <div>
                        <h2 className="text-sm font-medium">{t("snippetEditor.yourLink")}</h2>
                        <p className="text-sm text-muted-foreground">
                            {sealed
                                ? t("snippetEditor.theKeyIsPartOf")
                                : t("snippetEditor.anyoneWithThisLinkCan")}
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                        <Input readOnly value={link} className="font-mono text-xs" />
                        <Button
                            type="button"
                            size="icon"
                            variant="secondary"
                            title={t("snippetEditor.copyTheLink")}
                            aria-label={t("snippetEditor.copyTheLink")}
                            onClick={async () => {
                                await writeClipboardText(link);
                                setCopied(true);
                            }}
                        >
                            {copied ? (
                                <Check className="size-4 text-success" />
                            ) : (
                                <Copy className="size-4" />
                            )}
                        </Button>
                    </div>
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button asChild variant="secondary">
                            <Link href="/drive/snippets">{t("snippetEditor.backToSnippets")}</Link>
                        </Button>
                    </div>
                </CardBody>
            </Card>
        );
    }

    return (
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <Card>
                <CardBody className="flex flex-col gap-3">
                    <label className="flex flex-col gap-1 text-sm">
                        {t("snippetEditor.title")}
                        <Input
                            value={title}
                            onChange={(event) => setTitle(event.target.value)}
                            placeholder={t("snippetEditor.namedAfterTheFirstFile")}
                        />
                    </label>
                    <label className="flex flex-col gap-1 text-sm">
                        {t("snippetEditor.noteOptional")}
                        <Textarea
                            value={description}
                            onChange={(event) => setDescription(event.target.value)}
                            rows={2}
                            placeholder={t("snippetEditor.whatThisIsOrWhat")}
                        />
                    </label>
                </CardBody>
            </Card>

            <Card>
                <CardBody className="flex flex-col gap-3 p-0">
                    <div className="flex flex-wrap items-center gap-1 border-b border-border p-2">
                        {files.map((file, index) => (
                            <div key={index} className="flex items-center">
                                <Button
                                    type="button"
                                    size="sm"
                                    variant={index === active ? "secondary" : "ghost"}
                                    onClick={() => setActive(index)}
                                >
                                    {file.name || t("snippetEditor.untitled")}
                                </Button>
                                {files.length > 1 ? (
                                    <Button
                                        type="button"
                                        size="icon"
                                        variant="ghost"
                                        title={t("snippetEditor.removeThisFile")}
                                        aria-label={t("snippetEditor.removeNamed", {
                                            name: file.name
                                        })}
                                        onClick={() => removeFile(index)}
                                    >
                                        <X className="size-3" />
                                    </Button>
                                ) : null}
                            </div>
                        ))}
                        {files.length < MAX_SNIPPET_FILES ? (
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={addFile}
                                title={t("snippetEditor.addAnotherFile")}
                            >
                                <Plus className="size-4" />
                                {t("snippetEditor.addFile")}
                            </Button>
                        ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 px-3">
                        <Input
                            value={current.name}
                            onChange={(event) => patchFile(active, { name: event.target.value })}
                            aria-label={t("snippetEditor.fileName")}
                            className="max-w-xs font-mono text-xs"
                        />
                        <Select
                            value={current.language}
                            onValueChange={(value) => patchFile(active, { language: value })}
                            options={languageOptions}
                            aria-label={t("snippetEditor.language")}
                            className="max-w-[12rem]"
                        />
                        <span className="ms-auto text-xs text-muted-foreground">
                            {used.toLocaleString(numberLocale)} /{" "}
                            {MAX_SNIPPET_TOTAL_CHARS.toLocaleString(numberLocale)}
                        </span>
                    </div>

                    {/* A column, for the reason the public reader gives: the
                        surface only scrolls inside a height it is handed. */}
                    <div className="flex max-h-[55vh] min-h-[16rem] flex-col overflow-hidden">
                        <CodeSurface
                            code={current.body}
                            language={sealed ? null : languageOf(current) || null}
                            ariaLabel={`${current.name} contents`}
                            onChange={(value) => patchFile(active, { body: value })}
                        />
                    </div>
                </CardBody>
            </Card>

            {!editing ? (
                <Card>
                    <CardBody className="flex flex-col gap-3">
                        <label className="flex flex-col gap-1 text-sm">
                            {t("snippetEditor.whoCanOpenIt")}
                            <Select
                                value={visibility}
                                onValueChange={setVisibility}
                                options={VISIBILITY_OPTIONS.map((one) => ({
                                    value: one.value,
                                    label: t(one.label)
                                }))}
                                aria-label={t("snippetEditor.whoCanOpenIt")}
                            />
                            <span className="text-xs text-muted-foreground">
                                {t("snippetEditor.aPasswordAnExpiryAnd")}
                            </span>
                        </label>
                        {visibility !== "private" ? (
                            <label className="flex items-start gap-2 text-sm">
                                <Checkbox
                                    className="mt-0.5"
                                    checked={sealed}
                                    onChange={(event) => setSealed(event.target.checked)}
                                />
                                <span>
                                    {t("snippetEditor.sealItInThisBrowser")}
                                    <span className="block text-xs text-muted-foreground">
                                        {t("snippetEditor.theKeyGoesInThe")}
                                    </span>
                                </span>
                            </label>
                        ) : null}
                    </CardBody>
                </Card>
            ) : null}

            {error ? <p className="text-sm text-danger">{error}</p> : null}

            <div className="flex flex-wrap justify-end gap-2">
                <Button asChild variant="secondary" type="button">
                    <Link href="/drive/snippets">{t("snippetEditor.cancel")}</Link>
                </Button>
                <Button type="submit" disabled={pending || unchanged}>
                    {pending ? (
                        <Loader2 className="size-4 animate-spin" />
                    ) : (
                        <Save className="size-4" />
                    )}
                    {editing ? t("snippetEditor.saveChanges") : t("snippetEditor.createSnippet")}
                </Button>
            </div>
        </form>
    );
}
