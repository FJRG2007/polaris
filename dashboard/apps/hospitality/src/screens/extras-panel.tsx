"use client";

/**
 * Settings > Menus and extras: the shared option groups products use ("Burger
 * extras", "Sauces"), edited once for all of them, and the options sold out
 * at this venue, switched off and on as they run out. Saves on its own, item
 * by item, like Stations: no Save at the bottom.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { TOUCH, TOUCH_ROW } from "./touch";
import { FormDialog } from "./menu-screen";
import { useHospitalityFormat } from "./format";
import { ModifierEditor } from "./modifier-editor";
import { Pencil, Plus, Trash2 } from "lucide-react";
import type { MenuView, ModifierSetView } from "../lib/catalog";
import { useCallback, useEffect, useMemo, useState } from "react";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { checkDrafts, toDrafts, toGroups, type GroupDraft } from "../model/modifier-draft";
import { flipOption, menuOptions, searchOptions } from "../model/sold-out-options";
import {
    deleteModifierSetAction,
    readMenuAction,
    saveModifierSetAction,
    setOptionSoldOutAction
} from "../actions/catalog";
import {
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Skeleton,
    Switch,
    useToast
} from "@polaris/ui";

export function ExtrasPanel(props: { venueId: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    // The menu last read here paints at once; the read below replaces it.
    const [menu, setMenu] = useState<MenuView | null>(() => {
        const cached = readCache<MenuView>("menu");
        return cached?.venueId === props.venueId ? cached : null;
    });
    const load = useCallback(() => {
        unwrap(() => readMenuAction({ venueId: props.venueId }), t("errors.loadFailed"))
            .then((answer) => {
                setMenu(answer.menu);
                writeCache("menu", answer.menu);
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.loadFailed"), body: caught.message })
            );
    }, [props.venueId, t, toast]);
    useEffect(load, [load]);
    const [editing, setEditing] = useState<ModifierSetView | "new" | null>(null);
    const [deleting, setDeleting] = useState<ModifierSetView | null>(null);
    const sets = menu?.modifierSets ?? [];
    const usedBy = (id: string) =>
        menu?.products.filter((p) => p.modifierSets?.includes(id)).length ?? 0;
    const usedByCategories = (id: string) =>
        menu?.categories.filter((c) => c.modifierSets?.includes(id)).length ?? 0;
    const used = (id: string) => {
        const categories = usedByCategories(id);
        return categories > 0
            ? t("extras.usedCategories", { count: usedBy(id), categories })
            : t("extras.used", { count: usedBy(id) });
    };

    return (
        <div className="flex min-w-0 flex-col gap-6">
            <section className="flex min-w-0 flex-col gap-3" aria-labelledby="shared-groups">
                <div className="flex min-w-0 items-center justify-between gap-2">
                    <h2 id="shared-groups" className="text-sm font-semibold">
                        {t("extras.title")}
                    </h2>
                    <Button variant="outline" className={TOUCH} onClick={() => setEditing("new")}>
                        <Plus aria-hidden /> {t("extras.new")}
                    </Button>
                </div>
                <p className="text-xs text-muted-foreground">{t("extras.hint")}</p>
                {menu === null ? (
                    <Skeleton className="h-14 w-full" />
                ) : sets.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("extras.empty")}</p>
                ) : (
                    <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
                        {sets.map((set) => (
                            <li key={set.id} className="flex min-w-0 items-center gap-2 px-3 py-2">
                                <button
                                    type="button"
                                    className="flex min-w-0 flex-1 flex-col text-start"
                                    onClick={() => setEditing(set)}
                                >
                                    <span className="truncate font-medium" title={set.name}>
                                        {set.name}
                                    </span>
                                    <span className="truncate text-xs text-muted-foreground">
                                        {`${t("extras.groups", { count: set.groups.length })} - ${used(set.id)}`}
                                    </span>
                                </button>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className={TOUCH}
                                    aria-label={t("extras.edit")}
                                    onClick={() => setEditing(set)}
                                >
                                    <Pencil aria-hidden />
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className={TOUCH}
                                    aria-label={t("extras.delete", { name: set.name })}
                                    onClick={() => setDeleting(set)}
                                >
                                    <Trash2 aria-hidden />
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}
            </section>
            <SoldOutOptions venueId={props.venueId} menu={menu} onMenu={setMenu} />
            {editing ? (
                <SetDialog
                    set={editing === "new" ? null : editing}
                    routes={menu?.stations?.map((s) => ({ value: s.key, label: s.label })) ?? []}
                    onClose={() => setEditing(null)}
                    onSaved={load}
                />
            ) : null}
            {deleting ? (
                <Dialog open onOpenChange={(open) => !open && setDeleting(null)}>
                    <DialogContent className="sm:max-w-sm">
                        <DialogHeader>
                            <DialogTitle className="truncate">
                                {t("extras.deleteTitle", { name: deleting.name })}
                            </DialogTitle>
                        </DialogHeader>
                        <p className="text-sm text-muted-foreground">{t("extras.deleteBody")}</p>
                        <DialogFooter>
                            <Button variant="ghost" onClick={() => setDeleting(null)}>
                                {t("actions.cancel")}
                            </Button>
                            <Button
                                variant="danger"
                                data-primary-action
                                onClick={() => {
                                    const gone = deleting;
                                    setDeleting(null);
                                    // Off the list at once; back with the error if the server refuses.
                                    setMenu(
                                        (m) =>
                                            m && {
                                                ...m,
                                                modifierSets: (m.modifierSets ?? []).filter(
                                                    (s) => s.id !== gone.id
                                                )
                                            }
                                    );
                                    unwrap(
                                        () => deleteModifierSetAction({ id: gone.id }),
                                        t("errors.saveFailed")
                                    )
                                        .then(() => toast.show({ title: t("extras.deleted") }))
                                        .catch((caught: Error) => {
                                            setMenu(
                                                (m) =>
                                                    m && {
                                                        ...m,
                                                        modifierSets: [
                                                            ...(m.modifierSets ?? []),
                                                            gone
                                                        ]
                                                    }
                                            );
                                            toast.show({
                                                title: t("errors.saveFailed"),
                                                body: caught.message
                                            });
                                        })
                                        .finally(load);
                                }}
                            >
                                <Trash2 aria-hidden /> {t("extras.delete", { name: deleting.name })}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            ) : null}
        </div>
    );
}

/** A shared option group set, new or edited: from Settings, and from a product's dialog, which attaches what it saves. */
export function SetDialog(props: {
    set: ModifierSetView | null;
    routes: Array<{ value: string; label: string }>;
    onClose: () => void;
    onSaved: (saved: { id: string; name: string }) => void;
}) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const [name, setName] = useState(props.set?.name ?? "");
    const [groups, setGroups] = useState<GroupDraft[]>(() =>
        props.set
            ? toDrafts(props.set.groups, format.typed)
            : [
                  {
                      id: randomUuid(),
                      name: t("modifiers.extras.name"),
                      required: false,
                      max: 3,
                      options: [{ id: randomUuid(), name: "", price: "" }]
                  }
              ]
    );
    const check = useMemo(() => checkDrafts(groups), [groups]);
    const ready = name.trim() !== "" && groups.length > 0 && check.ok;
    return (
        <FormDialog
            title={props.set ? t("extras.edit") : t("extras.new")}
            ready={ready}
            onClose={props.onClose}
            submit={() =>
                unwrap(
                    () =>
                        saveModifierSetAction({
                            id: props.set?.id ?? null,
                            name,
                            groups: toGroups(groups)
                        }),
                    t("errors.saveFailed")
                ).then((r) => props.onSaved({ id: r.id, name: name.trim() }))
            }
        >
            <label className="flex min-w-0 flex-col gap-1 text-sm">
                <span className="font-medium">{`${t("extras.name")} *`}</span>
                <Input
                    value={name}
                    maxLength={60}
                    placeholder={t("extras.namePlaceholder")}
                    onChange={(e) => setName(e.target.value)}
                    autoFocus
                />
            </label>
            <ModifierEditor
                value={groups}
                check={check}
                onChange={setGroups}
                routes={props.routes}
                legend={t("modifiers.title")}
            />
        </FormDialog>
    );
}

function SoldOutOptions(props: {
    venueId: string;
    menu: MenuView | null;
    onMenu: (update: (m: MenuView | null) => MenuView | null) => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [query, setQuery] = useState("");
    const venue = props.menu?.venues.find((v) => v.id === props.venueId);
    const soldOut = new Set(venue?.soldOutOptions ?? []);
    // Every option on the menu once, named by its group, from products and shared groups alike.
    const options = useMemo(() => menuOptions(props.menu), [props.menu]);
    const shown = searchOptions(options, query).slice(0, 200);
    const mark = (optionId: string, on: boolean) => {
        const write = (out: boolean) =>
            props.onMenu(
                (m) =>
                    m && {
                        ...m,
                        venues: m.venues.map((v) =>
                            v.id !== props.venueId
                                ? v
                                : {
                                      ...v,
                                      soldOutOptions: flipOption(v.soldOutOptions, optionId, out)
                                  }
                        )
                    }
            );
        // Shown at once; put back if the server refuses.
        write(on);
        unwrap(
            () => setOptionSoldOutAction({ venueId: props.venueId, optionId, soldOut: on }),
            t("errors.saveFailed")
        ).catch((caught: Error) => {
            write(!on);
            toast.show({ title: t("errors.saveFailed"), body: caught.message });
        });
    };
    return (
        <section className="flex min-w-0 flex-col gap-3" aria-labelledby="sold-out-options">
            <h2 id="sold-out-options" className="text-sm font-semibold">
                {t("extras.soldOutTitle")}
            </h2>
            <p className="text-xs text-muted-foreground">{t("extras.soldOutHint")}</p>
            {props.menu === null ? (
                <Skeleton className="h-24 w-full" />
            ) : options.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("extras.soldOutEmpty")}</p>
            ) : (
                <>
                    <Input
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder={t("extras.search")}
                        aria-label={t("extras.search")}
                        type="search"
                    />
                    {shown.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t("extras.noMatch")}</p>
                    ) : null}
                    <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
                        {shown.map((option) => {
                            const out = soldOut.has(option.id);
                            return (
                                <li key={option.id}>
                                    <label
                                        className={`flex min-h-8 min-w-0 cursor-pointer items-center gap-3 px-3 py-2 ${TOUCH_ROW}`}
                                    >
                                        <span className="flex min-w-0 flex-1 flex-col">
                                            <span
                                                className="truncate text-sm font-medium"
                                                title={option.name}
                                            >
                                                {option.name}
                                            </span>
                                            <span
                                                className="truncate text-xs text-muted-foreground"
                                                title={option.group}
                                            >
                                                {option.group}
                                            </span>
                                        </span>
                                        <span
                                            className={
                                                out
                                                    ? "shrink-0 text-xs font-semibold text-danger-ink"
                                                    : "shrink-0 text-xs text-muted-foreground"
                                            }
                                        >
                                            {out ? t("extras.soldOut") : t("extras.available")}
                                        </span>
                                        <Switch
                                            checked={!out}
                                            onChange={(next) => mark(option.id, !next)}
                                            aria-label={`${option.name}: ${out ? t("extras.soldOut") : t("extras.available")}`}
                                        />
                                    </label>
                                </li>
                            );
                        })}
                    </ul>
                </>
            )}
        </section>
    );
}
