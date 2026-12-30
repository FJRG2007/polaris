"use client";

/** Who follows a page, for whoever keeps it: the list, add and remove. */

import { SubscriberImportForm } from "./subscriber-import";
import { Trash2 } from "lucide-react";
import type { SubscriberRow } from "../lib/subscriptions";
import { readCache, unwrap, useStatusT, writeCache } from "./i18n";
import { Button, Input, Select, Skeleton, Switch } from "@polaris/ui";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { normalizeDestination, PUBLIC_CHANNELS, type PublicChannel } from "../model/subscriptions";
import {
    addSubscriberAction,
    labelSubscriberAction,
    listSubscribersAction,
    removeSubscriberAction,
    savePageAction
} from "../actions/manage";

interface Listed {
    readonly items: readonly SubscriberRow[];
    readonly next: string | null;
    readonly total: number;
}

export function SubscribersSection({
    page,
    onChanged
}: {
    page: {
        id: string;
        title: string;
        slug: string;
        description: string;
        published: boolean;
        subscribersEnabled: boolean;
    };
    onChanged: () => void;
}) {
    const t = useStatusT();
    const key = `subscribers:${page.id}`;
    const [list, setList] = useState<Listed | null>(null);
    const [enabled, setEnabled] = useState(page.subscribersEnabled);
    const [channel, setChannel] = useState<PublicChannel>("email");
    const [destination, setDestination] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [label, setLabel] = useState("");
    const valid = normalizeDestination(channel, destination) !== null;

    const load = useCallback(
        async (cursor: string | null) => {
            try {
                const answer = await unwrap(
                    () => listSubscribersAction({ pageId: page.id, cursor, label }),
                    t("errors.generic")
                );
                setList((current) => ({
                    total: answer.total,
                    next: answer.next,
                    items: cursor && current ? [...current.items, ...answer.items] : answer.items
                }));
                if (!cursor && !label) writeCache(key, answer);
            } catch (caught) {
                setError((caught as Error).message);
            }
        },
        [key, label, page.id, t]
    );
    useEffect(() => {
        if (!label) setList(readCache<Listed>(key));
        void load(null);
    }, [key, label, load]);
    useEffect(() => setEnabled(page.subscribersEnabled), [page.subscribersEnabled]);

    async function act(call: () => Promise<{ ok: boolean }>, undo?: () => void) {
        setError(null);
        try {
            await unwrap(call, t("errors.generic"));
            onChanged();
            await load(null);
        } catch (caught) {
            undo?.();
            setError((caught as Error).message);
        }
    }

    function add(event: FormEvent) {
        event.preventDefault();
        if (!valid) return;
        void act(() => addSubscriberAction({ pageId: page.id, channel, destination }));
        setDestination("");
    }

    return (
        <section className="mt-10 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                    <p className="text-sm font-medium">{t("subscribers.heading")}</p>
                    <p className="text-xs text-muted-foreground">{t("subscribers.hint")}</p>
                </div>
                <Switch
                    checked={enabled}
                    aria-label={t("subscribers.allow")}
                    onChange={(next) => {
                        setEnabled(next);
                        const { id, title, slug, description, published } = page;
                        void act(
                            () =>
                                savePageAction({
                                    id,
                                    title,
                                    slug,
                                    description,
                                    published,
                                    subscribersEnabled: next
                                }),
                            () => setEnabled(!next)
                        );
                    }}
                />
            </div>
            <form onSubmit={add} className="flex flex-wrap gap-2">
                <div className="w-40 shrink-0">
                    <Select
                        value={channel}
                        aria-label={t("subscribe.channel")}
                        onValueChange={(value) => setChannel(value as PublicChannel)}
                        options={PUBLIC_CHANNELS.map((value) => ({
                            value,
                            label: t(`subscribe.channels.${value}`)
                        }))}
                    />
                </div>
                <Input
                    className="min-w-0 flex-1 basis-56"
                    value={destination}
                    maxLength={2000}
                    aria-label={t(`subscribe.channels.${channel}`)}
                    placeholder={channel === "email" ? "name@example.com" : "https://"}
                    onChange={(event) => setDestination(event.target.value)}
                />
                <Button type="submit" variant="outline" disabled={!valid}>
                    {t("actions.add")}
                </Button>
            </form>
            <SubscriberImportForm pageId={page.id} onDone={() => void load(null)} />
            <Input
                value={label}
                maxLength={30}
                aria-label={t("subscribers.filter")}
                placeholder={t("subscribers.filter")}
                onChange={(event) => setLabel(event.target.value)}
            />
            {error ? <p className="text-xs text-danger">{error}</p> : null}
            {list === null ? (
                <Skeleton className="h-16 w-full" />
            ) : list.items.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("subscribers.none")}</p>
            ) : (
                <>
                    <p className="text-xs text-muted-foreground">
                        {t("subscribers.total", { count: list.total.toString() })}
                    </p>
                    <ul className="divide-y divide-border rounded-lg border border-border">
                        {list.items.map((row) => (
                            <li key={row.id} className="flex items-center gap-3 px-3 py-2">
                                <div className="min-w-0 flex-1">
                                    <p className="truncate text-sm" title={row.destination}>
                                        {row.destination}
                                    </p>
                                    <p className="text-xs text-muted-foreground">
                                        {[
                                            t(`subscribe.channels.${row.channel as PublicChannel}`),
                                            row.confirmed ? "" : t("subscribers.pending")
                                        ]
                                            .filter(Boolean)
                                            .join(" - ")}
                                    </p>
                                </div>
                                <Input
                                    key={row.labels.join(";")}
                                    className="w-32 shrink-0"
                                    defaultValue={row.labels.join("; ")}
                                    maxLength={400}
                                    aria-label={t("subscribers.labelsOf", { who: row.destination })}
                                    placeholder={t("subscribers.labels")}
                                    onBlur={(event) => {
                                        const labels = event.target.value;
                                        if (labels === row.labels.join("; ")) return;
                                        void act(() =>
                                            labelSubscriberAction({
                                                pageId: page.id,
                                                id: row.id,
                                                labels
                                            })
                                        );
                                    }}
                                />
                                <Button
                                    variant="ghost"
                                    aria-label={t("subscribers.remove", { who: row.destination })}
                                    onClick={() =>
                                        void act(() =>
                                            removeSubscriberAction({ pageId: page.id, id: row.id })
                                        )
                                    }
                                >
                                    <Trash2 aria-hidden />
                                </Button>
                            </li>
                        ))}
                    </ul>
                    {list.next ? (
                        <Button variant="outline" onClick={() => void load(list.next)}>
                            {t("subscribers.more")}
                        </Button>
                    ) : null}
                </>
            )}
        </section>
    );
}
