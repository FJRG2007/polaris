"use client";

/**
 * A session's tags as chips, each with its remove button, and a field that
 * adds what is typed on Enter or comma. Every change goes to the server at
 * once and the chips show what it answered, so two tabs never disagree for
 * long about what a session carries.
 */

import { X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { Badge, Input, useToast } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { postLifecycle } from "@/components/polar/session-lifecycle/lifecycle-client";
import { SESSION_TAGS_MAX, normalizeTag, sessionTagSchema } from "@/lib/agents/session-lifecycle-shared";

export function TagEditor({
    sessionId,
    tags,
    onChange,
    disabled
}: {
    sessionId: string;
    tags: readonly string[];
    onChange: (tags: string[]) => void;
    disabled?: boolean;
}) {
    const t = useTranslations("polar");
    const toast = useToast();
    const [draft, setDraft] = useState("");
    const [busy, setBusy] = useState(false);

    const send = async (action: "add" | "remove", list: string[]) => {
        setBusy(true);
        try {
            const answer = await postLifecycle<{ tags?: string[]; error?: string }>("/api/polar/code/tags", {
                action,
                sessionId,
                tags: list
            });
            if (answer.tags) onChange(answer.tags);
            else toast.show({ title: answer.error ?? t("sessionLifecycle.errors.failed") });
        } catch {
            toast.show({ title: t("sessionLifecycle.errors.failed") });
        } finally {
            setBusy(false);
        }
    };

    const add = () => {
        const words = draft
            .split(",")
            .map(normalizeTag)
            .filter((word) => word && !tags.includes(word));
        if (words.length === 0) {
            setDraft("");
            return;
        }
        if (words.some((word) => !sessionTagSchema.safeParse(word).success)) {
            toast.show({ title: t("sessionLifecycle.errors.tagInvalid") });
            return;
        }
        if (tags.length + words.length > SESSION_TAGS_MAX) {
            toast.show({ title: t("sessionLifecycle.errors.tooManyTags", { max: SESSION_TAGS_MAX }) });
            return;
        }
        setDraft("");
        void send("add", words);
    };

    const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter" || event.key === ",") {
            event.preventDefault();
            add();
        }
    };

    return (
        <div className="flex min-w-0 flex-col gap-2">
            {tags.length > 0 ? (
                <ul className="flex min-w-0 flex-wrap gap-1" aria-label={t("sessionLifecycle.tags.label")}>
                    {tags.map((tag) => (
                        <li key={tag}>
                            <Badge variant="neutral" className="max-w-[12rem] gap-1 pe-0.5">
                                <span className="truncate" title={tag}>
                                    {tag}
                                </span>
                                <button
                                    type="button"
                                    disabled={disabled || busy}
                                    onClick={() => void send("remove", [tag])}
                                    aria-label={t("sessionLifecycle.tags.remove", { tag })}
                                    title={t("sessionLifecycle.tags.remove", { tag })}
                                    className="inline-flex size-4 items-center justify-center rounded text-muted-foreground hover:text-foreground disabled:opacity-50 [@media(pointer:coarse)]:size-8"
                                >
                                    <X className="size-3" aria-hidden />
                                </button>
                            </Badge>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="text-xs text-muted-foreground">{t("sessionLifecycle.tags.none")}</p>
            )}
            <Input
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onKey}
                onBlur={() => draft.trim() && add()}
                placeholder={t("sessionLifecycle.tags.placeholder")}
                aria-label={t("sessionLifecycle.tags.add")}
                maxLength={120}
                disabled={disabled || busy || tags.length >= SESSION_TAGS_MAX}
            />
        </div>
    );
}
