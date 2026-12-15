"use client";

/**
 * A device's pages on its plugin's page (settings marked `paged`): one tab per
 * page, each with its own menu to rename / move / duplicate / delete it, and
 * Add a page, the way Stream Deck keeps pages. The keys drawn below show the page picked here.
 */

import { useId, useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    ChevronLeft,
    ChevronRight,
    Copy,
    MoreHorizontal,
    Pencil,
    Plus,
    Trash2
} from "lucide-react";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    Input,
    settingType
} from "@polaris/ui";
import {
    PLUGIN_PAGE_MAX,
    PLUGIN_PAGE_NAME_MAX,
    pluginPageCount,
    pluginPageKey,
    pluginPageName,
    pluginPageValue,
    type PluginPageRequest,
    type PluginSetting,
    type PluginSettingValue
} from "@polaris/core/device-plugins";

type Words = ReturnType<typeof useTranslations<"account">>;

function say(t: Words, key: string, values?: Record<string, string | number>): string {
    return (t as unknown as (key: string, values?: Record<string, string | number>) => string)(
        `plugins.pages.${key}`,
        values
    );
}

/** The values as one page shows them: each paged setting under its own key, holding that page's value. */
export function pageView(
    settings: readonly PluginSetting[],
    values: Record<string, PluginSettingValue>,
    page: number
): Record<string, PluginSettingValue> {
    if (page <= 1) return values;
    const view = { ...values };
    for (const setting of settings)
        if (setting.paged === true) view[setting.key] = pluginPageValue(setting, values, page);
    return view;
}

/** A change made on one page, under the keys it is stored at: a paged setting's later page is `key@N`. */
export function pagePatch(
    settings: readonly PluginSetting[],
    patch: Record<string, PluginSettingValue>,
    page: number
): Record<string, PluginSettingValue> {
    const paged = new Set(
        settings.filter((setting) => setting.paged === true).map((setting) => setting.key)
    );
    return Object.fromEntries(
        Object.entries(patch).map(([key, value]) => [
            paged.has(key) ? pluginPageKey(key, page) : key,
            value
        ])
    );
}

/** What a page is called: its own name, else its number. */
export function pageLabel(t: Words, values: Record<string, unknown>, page: number): string {
    return pluginPageName(values, page) ?? say(t, "numbered", { page });
}

interface RenameAsk {
    readonly page: number;
    readonly initial: string;
}

function RenameDialog({
    ask,
    onClose,
    onRename
}: {
    ask: RenameAsk | null;
    onClose: () => void;
    onRename: (page: number, name: string) => Promise<string | null>;
}) {
    const t = useTranslations("account");
    const tc = useTranslations("common");
    const [name, setName] = useState("");
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const [opened, setOpened] = useState<RenameAsk | null>(null);
    if (ask !== opened) {
        setOpened(ask);
        setName(ask?.initial ?? "");
        setFailed(null);
        setBusy(false);
    }
    const long = name.trim().length > PLUGIN_PAGE_NAME_MAX;
    const shown = long ? say(t, "nameLong", { max: PLUGIN_PAGE_NAME_MAX }) : failed;
    const unchanged = ask !== null && name.trim() === ask.initial.trim();
    const submit = () => {
        if (!ask || long || busy || unchanged) return;
        setBusy(true);
        void onRename(ask.page, name.trim()).then((error) => {
            setBusy(false);
            if (error) setFailed(error);
            else onClose();
        });
    };
    return (
        <Dialog open={ask !== null} onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>{say(t, "renameTitle", { page: ask?.page ?? 1 })}</DialogTitle>
                    <DialogDescription>{say(t, "nameHint")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        submit();
                    }}
                >
                    <label
                        className={cn(settingType.body, "font-medium")}
                        htmlFor="plugin-page-name"
                    >
                        {say(t, "nameLabel")}
                    </label>
                    <Input
                        id="plugin-page-name"
                        autoFocus
                        value={name}
                        maxLength={PLUGIN_PAGE_NAME_MAX + 20}
                        placeholder={say(t, "numbered", { page: ask?.page ?? 1 })}
                        aria-invalid={shown ? true : undefined}
                        onChange={(event) => {
                            setName(event.target.value);
                            setFailed(null);
                        }}
                    />
                    {shown ? (
                        <p role="alert" className={cn(settingType.hint, "text-danger")}>
                            {shown}
                        </p>
                    ) : null}
                    <DialogFooter className="mt-2">
                        <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                            {tc("actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            aria-disabled={long || unchanged || busy}
                            disabled={busy}
                        >
                            {say(t, "rename")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

/**
 * The device's pages, as a section of their own: one tab per page, each with
 * its menu (the "..." beside it, or a right-click on the page) to rename,
 * move, duplicate or delete that page, and Add a page beside them.
 * `onRequest` answers with the sentence to show when the change did not
 * happen, or null.
 */
export function PluginPageBar({
    values,
    page,
    onSelect,
    onRequest
}: {
    values: Record<string, PluginSettingValue>;
    page: number;
    onSelect: (page: number) => void;
    onRequest: (request: PluginPageRequest) => Promise<string | null>;
}) {
    const t = useTranslations("account");
    const [confirm, confirmElement] = useConfirm();
    const [renaming, setRenaming] = useState<RenameAsk | null>(null);
    const titleId = useId();
    const count = pluginPageCount(values);
    const pages = Array.from({ length: count }, (_, index) => index + 1);
    const full = count >= PLUGIN_PAGE_MAX;
    const fullReason = full ? say(t, "full", { max: PLUGIN_PAGE_MAX }) : undefined;

    const remove = async (number: number) => {
        const ok = await confirm({
            title: say(t, "deleteTitle", { name: pageLabel(t, values, number) }),
            description: say(t, "deleteBody"),
            confirmLabel: say(t, "delete"),
            danger: true
        });
        if (ok) await onRequest({ op: "page-delete", page: number });
    };

    /** An item that cannot run now stays in the menu, dimmed, saying why; choosing it does nothing. */
    const blocked = (reason: string | undefined, run: () => void) =>
        reason
            ? {
                  "aria-disabled": true,
                  title: reason,
                  className: "opacity-50",
                  onSelect: (event: Event) => event.preventDefault()
              }
            : { onSelect: run };

    return (
        <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                    <h3 id={titleId} className="truncate text-sm font-medium">
                        {say(t, "title")}
                    </h3>
                    <p className={settingType.hint}>{say(t, "hint")}</p>
                </div>
                <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-disabled={full}
                    title={fullReason ?? say(t, "add")}
                    onClick={() => !full && void onRequest({ op: "page-add" })}
                >
                    <Plus className="size-4 shrink-0" aria-hidden="true" />
                    {say(t, "add")}
                </Button>
            </div>
            <ul aria-labelledby={titleId} className="flex min-w-0 flex-wrap items-center gap-1">
                {pages.map((number) => {
                    const name = pageLabel(t, values, number);
                    const selected = number === page;
                    return (
                        <li
                            key={number}
                            data-row
                            className={cn(
                                "flex min-w-0 max-w-[14rem] items-center rounded-md border",
                                selected ? "border-primary bg-primary/10" : "border-border"
                            )}
                        >
                            <button
                                type="button"
                                aria-current={selected ? "true" : undefined}
                                title={name}
                                onClick={() => onSelect(number)}
                                className={cn(
                                    settingType.body,
                                    "min-w-0 truncate py-1 ps-3 pe-1",
                                    selected
                                        ? "text-foreground"
                                        : "text-muted-foreground hover:text-foreground"
                                )}
                            >
                                {name}
                            </button>
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button
                                        type="button"
                                        aria-label={say(t, "menu", { name })}
                                        title={say(t, "menu", { name })}
                                        className="me-1 shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                    >
                                        <MoreHorizontal className="size-4" aria-hidden="true" />
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="start">
                                    <DropdownMenuItem
                                        onSelect={() =>
                                            setRenaming({
                                                page: number,
                                                initial: pluginPageName(values, number) ?? ""
                                            })
                                        }
                                    >
                                        <Pencil className="size-3.5 shrink-0" aria-hidden="true" />
                                        {say(t, "rename")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        {...blocked(
                                            number <= 1 ? say(t, "first") : undefined,
                                            () =>
                                                void onRequest({
                                                    op: "page-move",
                                                    page: number,
                                                    to: number - 1
                                                })
                                        )}
                                    >
                                        <ChevronLeft
                                            className="size-3.5 shrink-0"
                                            aria-hidden="true"
                                        />
                                        {say(t, "moveLeft")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        {...blocked(
                                            number >= count ? say(t, "last") : undefined,
                                            () =>
                                                void onRequest({
                                                    op: "page-move",
                                                    page: number,
                                                    to: number + 1
                                                })
                                        )}
                                    >
                                        <ChevronRight
                                            className="size-3.5 shrink-0"
                                            aria-hidden="true"
                                        />
                                        {say(t, "moveRight")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        {...blocked(
                                            fullReason,
                                            () =>
                                                void onRequest({
                                                    op: "page-duplicate",
                                                    page: number
                                                })
                                        )}
                                    >
                                        <Copy className="size-3.5 shrink-0" aria-hidden="true" />
                                        {say(t, "duplicate")}
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        variant="danger"
                                        {...blocked(
                                            count <= 1 ? say(t, "only") : undefined,
                                            () => void remove(number)
                                        )}
                                    >
                                        <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
                                        {say(t, "delete")}
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </li>
                    );
                })}
            </ul>
            <RenameDialog
                ask={renaming}
                onClose={() => setRenaming(null)}
                onRename={(number, name) => onRequest({ op: "page-rename", page: number, name })}
            />
            {confirmElement}
        </section>
    );
}
