"use client";

/**
 * Comet's favorites, aliases and hotkeys, under Settings > Search. They are
 * made from the launcher's Ctrl+K panel; this is where they are seen together,
 * reordered and taken off.
 */

import * as core from "@polaris/core";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useLauncherItems } from "@/lib/search/use-launcher-items";
import { Button, Card, CardBody, EmptyState, useToast } from "@polaris/ui";

export function LauncherItemsSection() {
    const t = useTranslations("components");
    const toast = useToast();
    const { items, save, order } = useLauncherItems(true);
    const favorites = core.launcherFavorites(items);
    const rows = [...favorites, ...items.filter((item) => !item.favorite)];

    const report = (error: string | null) => {
        if (error) toast.show({ key: "launcher-items", title: error });
    };
    const move = (href: string, step: -1 | 1) => {
        const list = favorites.map((item) => item.href);
        const at = list.indexOf(href);
        const to = at + step;
        if (at < 0 || to < 0 || to >= list.length) return;
        [list[at], list[to]] = [list[to]!, list[at]!];
        void order(list).then(report);
    };

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="min-w-0">
                    <h2 className="text-sm font-medium">{t("search.items.title")}</h2>
                    <p className="text-xs text-muted-foreground">{t("search.items.intro")}</p>
                </div>
                {rows.length === 0 ? (
                    <EmptyState title={t("search.items.emptyTitle")} description={t("search.items.emptyBody")} />
                ) : (
                    <ul className="flex flex-col divide-y divide-border" data-testid="launcher-items">
                        {rows.map((item, index) => (
                            <li key={item.href} className="flex min-w-0 items-center gap-3 py-2">
                                <div className="min-w-0 flex-1">
                                    <p className="truncate text-sm" title={item.label}>
                                        {item.label}
                                    </p>
                                    <p className="truncate text-xs text-muted-foreground" title={item.href}>
                                        {item.href}
                                    </p>
                                </div>
                                <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                                    {item.favorite ? (
                                        <Chip
                                            label={t("search.items.favorite")}
                                            remove={t("search.items.removeFavorite", { title: item.label })}
                                            onRemove={() => void save({ href: item.href, label: item.label, favorite: false }).then(report)}
                                        />
                                    ) : null}
                                    {item.alias ? (
                                        <Chip
                                            label={item.alias}
                                            mono
                                            remove={t("search.items.removeAlias", { title: item.label })}
                                            onRemove={() => void save({ href: item.href, label: item.label, alias: null }).then(report)}
                                        />
                                    ) : null}
                                    {item.hotkey ? (
                                        <Chip
                                            label={item.hotkey}
                                            mono
                                            remove={t("search.items.removeHotkey", { title: item.label })}
                                            onRemove={() => void save({ href: item.href, label: item.label, hotkey: null }).then(report)}
                                        />
                                    ) : null}
                                    {item.favorite ? (
                                        <>
                                            <Button
                                                size="icon-sm"
                                                variant="ghost"
                                                aria-label={t("search.rowActions.moveUp")}
                                                title={t("search.rowActions.moveUp")}
                                                disabled={index === 0}
                                                onClick={() => move(item.href, -1)}
                                            >
                                                <ArrowUp className="size-4" aria-hidden="true" />
                                            </Button>
                                            <Button
                                                size="icon-sm"
                                                variant="ghost"
                                                aria-label={t("search.rowActions.moveDown")}
                                                title={t("search.rowActions.moveDown")}
                                                disabled={index === favorites.length - 1}
                                                onClick={() => move(item.href, 1)}
                                            >
                                                <ArrowDown className="size-4" aria-hidden="true" />
                                            </Button>
                                        </>
                                    ) : null}
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </CardBody>
        </Card>
    );
}

function Chip({ label, remove, onRemove, mono }: { label: string; remove: string; onRemove: () => void; mono?: boolean }) {
    return (
        <span className="flex min-w-0 max-w-40 items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-xs">
            <span className={mono ? "truncate font-mono" : "truncate"} title={label}>
                {label}
            </span>
            <button
                type="button"
                aria-label={remove}
                title={remove}
                onClick={onRemove}
                className="shrink-0 rounded text-muted-foreground transition-colors hover:text-foreground"
            >
                <X className="size-3" aria-hidden="true" />
            </button>
        </span>
    );
}
