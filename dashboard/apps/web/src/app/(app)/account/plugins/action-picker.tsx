"use client";

/**
 * The picker an `action` setting is chosen with, laid out the way controller
 * software lays out its action list (Stream Deck's, for one): the actions in
 * categories, each under the logo of the app it reaches, each with an icon, and
 * a search box over all of them. A menu, so it is portalled above dialogs, kept
 * on screen, and walked with the arrow keys, Enter and Escape.
 */

import { useCallback, useMemo, useState } from "react";
import { Check, ChevronDown, Plus } from "lucide-react";
import { ActionCategoryMark } from "./action-marks";
import type { DeviceActionOption } from "./plugin-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { PluginSettingValue } from "@polaris/core/device-plugins";
import {
    actionCatalog,
    actionPickValue,
    actionStoreValue,
    NO_ACTION,
    type ActionCategory,
    type ActionCategoryId,
    type ActionChoice
} from "./action-catalog";
import {
    cn,
    settingType,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuTrigger,
    MenuSearch,
    menuSearchMatches
} from "@polaris/ui";

type Say = (key: string, values?: Record<string, string | number>) => string;

/** The account namespace's plugin words, keyed below `plugins.`. */
export function usePluginWords(): Say {
    const t = useTranslations("account");
    return useCallback<Say>((key, values) => (t as unknown as Say)(`plugins.${key}`, values), [t]);
}

/** The catalog in the reader's words, and each category's title. */
export function useActionCatalog(
    extra: readonly DeviceActionOption[],
    value: PluginSettingValue
): {
    none: ActionChoice;
    categories: readonly ActionCategory[];
    title: (id: ActionCategoryId) => string;
} {
    const say = usePluginWords();
    return useMemo(() => {
        const catalog = actionCatalog(
            {
                none: say("action.none"),
                call: (action) => say(`action.${action}`),
                missing: say("action.missing")
            },
            extra,
            value
        );
        return { ...catalog, title: (id: ActionCategoryId) => say(`picker.category.${id}`) };
    }, [say, extra, value]);
}

/** What the picker matches typing against: the action, and the category it is in. */
function matches(choice: ActionChoice, title: string, query: string): boolean {
    return menuSearchMatches(`${choice.label} ${title}`, query);
}

/**
 * The picker of one action. With `placeholder` it picks the next action to add
 * to a list: nothing is held, "Nothing" is not offered, and the trigger says
 * what it does instead of what it holds.
 */
export function ActionPicker({
    value,
    extra,
    label,
    className,
    placeholder,
    onChange
}: {
    value: PluginSettingValue;
    extra: readonly DeviceActionOption[];
    label: string;
    className?: string;
    placeholder?: string;
    onChange: (value: string | null) => void;
}) {
    const say = usePluginWords();
    const [query, setQuery] = useState("");
    const { none, categories, title } = useActionCatalog(extra, value);
    const held = actionPickValue(value);
    const selected =
        held === NO_ACTION
            ? none
            : (categories
                  .flatMap((category) => category.items)
                  .find((choice) => choice.value === held) ?? none);
    const SelectedIcon = selected.icon;
    const shown = categories
        .map((category) => ({
            ...category,
            items: category.items.filter((choice) => matches(choice, title(category.id), query))
        }))
        .filter((category) => category.items.length > 0);
    const showNone = placeholder === undefined && matches(none, "", query);

    const row = (choice: ActionChoice) => {
        const Icon = choice.icon;
        return (
            <DropdownMenuItem
                key={choice.value}
                onSelect={() => onChange(actionStoreValue(choice.value))}
                className="pe-8"
            >
                <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate" title={choice.label}>
                    {choice.label}
                </span>
                {choice.value === held ? (
                    <Check aria-hidden className="absolute end-2 size-4 text-primary" />
                ) : null}
            </DropdownMenuItem>
        );
    };

    return (
        // An old search is not what somebody reopening the picker is looking for.
        <DropdownMenu onOpenChange={(open) => (open ? setQuery("") : undefined)}>
            <DropdownMenuTrigger
                aria-label={label}
                className={cn(
                    settingType.body,
                    "group flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-field px-2.5 text-start transition-colors duration-fast hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:border-border-strong",
                    className
                )}
            >
                <span className="flex min-w-0 items-center gap-2">
                    {placeholder !== undefined ? (
                        <Plus aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    ) : selected === none ? (
                        <SelectedIcon
                            aria-hidden
                            className="size-4 shrink-0 text-muted-foreground"
                        />
                    ) : (
                        <ActionCategoryMark id={selected.category} />
                    )}
                    <span
                        className={cn(
                            "truncate",
                            placeholder !== undefined && "text-muted-foreground"
                        )}
                        title={placeholder ?? selected.label}
                    >
                        {placeholder ?? selected.label}
                    </span>
                </span>
                <ChevronDown
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[state=open]:rotate-180"
                />
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align="start"
                className="max-h-[min(26rem,var(--radix-dropdown-menu-content-available-height))] w-[min(22rem,calc(100vw-2rem))] min-w-[--radix-dropdown-menu-trigger-width]"
            >
                {/* Pinned above the list, so the box is still there to correct a search after scrolling down. */}
                <MenuSearch
                    value={query}
                    onChange={setQuery}
                    placeholder={say("picker.search")}
                    className="sticky -top-1 z-10 -mx-1 -mt-1 bg-elevated px-3 pt-2"
                />
                {showNone ? row(none) : null}
                {shown.map((category) => (
                    <DropdownMenuGroup key={category.id} aria-label={title(category.id)}>
                        <DropdownMenuLabel className="mt-1 flex min-w-0 items-center gap-2 normal-case tracking-normal">
                            <ActionCategoryMark id={category.id} />
                            <span className="min-w-0 truncate" title={title(category.id)}>
                                {title(category.id)}
                            </span>
                        </DropdownMenuLabel>
                        {category.items.map(row)}
                    </DropdownMenuGroup>
                ))}
                {!showNone && shown.length === 0 ? (
                    <p className={cn(settingType.small, "px-2 py-3 text-muted-foreground")}>
                        {say("picker.empty")}
                    </p>
                ) : null}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
