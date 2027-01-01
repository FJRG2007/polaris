"use client";

/** The small controls the rule editor is built from. */

import { Plus, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    Checkbox,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    Input,
    settingType
} from "@polaris/ui";

export function Field({
    label,
    hint,
    error,
    children
}: {
    label: string;
    hint?: string;
    error?: string;
    children: ReactNode;
}) {
    return (
        <div className="flex min-w-0 flex-col gap-1.5">
            <span className={settingType.title}>{label}</span>
            {children}
            {error ? <span className={settingType.error}>{error}</span> : null}
            {!error && hint ? <span className={settingType.hint}>{hint}</span> : null}
        </div>
    );
}

/** A set of choices ticked in a row that wraps. */
export function Ticks<T extends string>({
    options,
    value,
    onChange
}: {
    options: ReadonlyArray<{ value: T; label: string }>;
    value: readonly T[];
    onChange: (next: T[]) => void;
}) {
    return (
        <div className="flex flex-wrap gap-x-4 gap-y-2">
            {options.map((option) => (
                <label key={option.value} className="flex items-center gap-2 text-[0.8125rem]">
                    <Checkbox
                        checked={value.includes(option.value)}
                        onChange={(event) =>
                            onChange(
                                event.target.checked
                                    ? [...value, option.value]
                                    : value.filter((entry) => entry !== option.value)
                            )
                        }
                    />
                    {option.label}
                </label>
            ))}
        </div>
    );
}

const SHOWN = 30;

/** Several of many, by name: what is chosen as chips, the rest searched. */
export function Pick({
    label,
    options,
    value,
    onChange,
    onSearch
}: {
    label: string;
    options: ReadonlyArray<{ id: string; label: string }>;
    value: readonly string[];
    onChange: (next: string[]) => void;
    /** For lists the server holds: asked as the person types. */
    onSearch?: (query: string) => void;
}) {
    const t = useTranslations("polar");
    const [query, setQuery] = useState("");
    const q = query.trim().toLowerCase();
    const found = options
        .filter((option) => !value.includes(option.id) && option.label.toLowerCase().includes(q))
        .slice(0, SHOWN);
    const nameOf = (id: string) => options.find((option) => option.id === id)?.label ?? id;
    return (
        <Field label={label}>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                {value.map((id) => (
                    <span
                        key={id}
                        className="flex min-w-0 max-w-full items-center gap-1 rounded-md border border-border bg-field py-0.5 ps-2 pe-0.5 text-[0.8125rem]"
                    >
                        <span className="truncate" title={nameOf(id)}>
                            {nameOf(id)}
                        </span>
                        <Button
                            variant="ghost"
                            size="icon"
                            className="size-6 shrink-0"
                            aria-label={t("rules.editor.remove", { name: nameOf(id) })}
                            onClick={() => onChange(value.filter((entry) => entry !== id))}
                        >
                            <X className="size-3.5" />
                        </Button>
                    </span>
                ))}
                <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                        <Button variant="outline" size="sm" type="button">
                            <Plus className="size-3.5" />
                            {t("rules.editor.add")}
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                        align="start"
                        className="max-h-[min(18rem,var(--radix-dropdown-menu-content-available-height))] w-64 overflow-y-auto overscroll-contain"
                    >
                        <div className="p-1">
                            <Input
                                value={query}
                                placeholder={t("rules.editor.search")}
                                aria-label={t("rules.editor.search")}
                                onKeyDown={(event) => event.stopPropagation()}
                                onChange={(event) => {
                                    setQuery(event.target.value);
                                    onSearch?.(event.target.value);
                                }}
                            />
                        </div>
                        {found.length === 0 ? (
                            <p className="px-2 py-1.5 text-[0.8125rem] text-muted-foreground">
                                {t("rules.editor.noResults")}
                            </p>
                        ) : null}
                        {found.map((option) => (
                            <DropdownMenuItem
                                key={option.id}
                                onSelect={() => onChange([...value, option.id])}
                            >
                                <span className="truncate" title={option.label}>
                                    {option.label}
                                </span>
                            </DropdownMenuItem>
                        ))}
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
        </Field>
    );
}
