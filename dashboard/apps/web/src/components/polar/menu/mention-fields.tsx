"use client";

/**
 * Above the box: what the message points at, each removable, and the form that
 * asks for a prompt's or a resource's arguments before it becomes one of them.
 */

import { useState } from "react";
import { X } from "lucide-react";
import { Button, Input } from "@polaris/ui";
import type { MenuArgument } from "@/lib/polar/menu/rows";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { mentionToken, type Mention } from "@/lib/polar/menu/mentions";

export function MentionChips({
    mentions,
    onRemove
}: {
    mentions: readonly Mention[];
    onRemove: (mention: Mention) => void;
}) {
    const t = useTranslations("polar");
    if (mentions.length === 0) return null;
    return (
        <ul aria-label={t("menu.attached")} className="mb-1 flex min-w-0 flex-wrap gap-1">
            {mentions.map((mention) => (
                <li
                    key={mention.label}
                    className="flex min-w-0 max-w-full items-center gap-1 rounded-md border border-border bg-muted py-0.5 pe-1 ps-2 text-xs"
                >
                    <span className="shrink-0 text-muted-foreground">
                        {t(`menu.kinds.${mention.ref.kind}`)}
                    </span>
                    <span className="min-w-0 truncate" title={mentionToken(mention)}>
                        {mention.label}
                    </span>
                    <button
                        type="button"
                        onClick={() => onRemove(mention)}
                        aria-label={t("menu.remove", { name: mention.label })}
                        title={t("menu.remove", { name: mention.label })}
                        className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground pointer-coarse:p-2"
                    >
                        <X className="size-3" />
                    </button>
                </li>
            ))}
        </ul>
    );
}

export function ArgumentForm({
    title,
    args,
    onSubmit,
    onCancel
}: {
    title: string;
    args: readonly MenuArgument[];
    onSubmit: (values: Record<string, string>) => void;
    onCancel: () => void;
}) {
    const t = useTranslations("polar");
    const [values, setValues] = useState<Record<string, string>>({});
    const ready = args.every((arg) => !arg.required || values[arg.name]?.trim());
    const submit = () => {
        if (ready) onSubmit(values);
    };
    return (
        <div
            role="group"
            aria-label={title}
            className="mb-2 w-full min-w-0 space-y-2 rounded-lg border border-border p-2"
            // Inside the composer's form: these keys are the fields' own.
            onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                    event.preventDefault();
                    submit();
                } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    onCancel();
                }
            }}
        >
            <p className="truncate text-xs font-medium" title={title}>
                {title}
            </p>
            {args.map((arg, index) => (
                <label key={arg.name} className="block min-w-0 text-xs">
                    <span className="mb-0.5 block break-words text-muted-foreground">
                        {arg.name}
                        {arg.required ? " *" : ""}
                        {arg.description ? ` - ${arg.description}` : ""}
                    </span>
                    <Input
                        autoFocus={index === 0}
                        maxLength={4000}
                        value={values[arg.name] ?? ""}
                        aria-required={arg.required}
                        onChange={(event) =>
                            setValues((now) => ({ ...now, [arg.name]: event.target.value }))
                        }
                    />
                </label>
            ))}
            <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
                    {t("menu.cancel")}
                </Button>
                <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={!ready}
                    onClick={submit}
                >
                    {t("menu.add")}
                </Button>
            </div>
        </div>
    );
}
