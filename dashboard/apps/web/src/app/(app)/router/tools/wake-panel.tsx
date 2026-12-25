"use client";

/**
 * Wake on LAN: pick a device from the router's clients and the router sends the
 * magic packet out of the interface that device was learned on. The list is
 * searched on the server, so a router with thousands of devices costs what one
 * with twenty does.
 */

import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { useEffect, useState } from "react";
import { Power, Search } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";

const TYPING_MS = 250;

export function WakePanel({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const toast = ui.useToast();
    const [text, setText] = useState("");
    const [query, setQuery] = useState("");
    const [items, setItems] = useState<actions.WakeTarget[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [sending, setSending] = useState<string | null>(null);
    const generic = t("errors.generic");

    useEffect(() => {
        const timer = setTimeout(() => setQuery(text.trim()), TYPING_MS);
        return () => clearTimeout(timer);
    }, [text]);

    useEffect(() => {
        let live = true;
        actions.wakeTargetsAction(routerId, query).then(
            (answer) => {
                if (!live) return;
                if (answer.error !== undefined) setError(answer.error);
                else {
                    setError(null);
                    setItems(answer.items);
                }
            },
            () => {
                if (live) setError(generic);
            }
        );
        return () => {
            live = false;
        };
    }, [routerId, query, generic]);

    async function wake(one: actions.WakeTarget) {
        if (!one.interface) return;
        setSending(one.mac);
        let answer: Awaited<ReturnType<typeof actions.wakeAction>>;
        try {
            answer = await actions.wakeAction({ routerId, mac: one.mac, interface: one.interface });
        } catch {
            answer = { error: t("errors.generic") };
        } finally {
            setSending(null);
        }
        if (answer.error !== undefined) toast.show({ title: answer.error });
        else toast.show({ title: t("tools.wake.sent", { name: one.name || one.mac }) });
    }

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="relative min-w-48">
                <Search
                    className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                    aria-hidden
                />
                <ui.Input
                    type="search"
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    placeholder={t("tools.wake.search")}
                    aria-label={t("tools.wake.search")}
                    maxLength={64}
                    className="ps-8"
                />
            </div>
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            {items === null ? (
                <ui.Skeleton className="h-40 w-full" />
            ) : items.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("tools.wake.none")}</p>
            ) : (
                <ul className="divide-y divide-border rounded-lg border border-border">
                    {items.map((one) => (
                        <li
                            key={one.mac}
                            className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2"
                        >
                            <div className="min-w-0">
                                <p className="truncate text-sm font-medium">
                                    {one.name || t("devices.unnamed")}
                                </p>
                                <p className="truncate text-xs text-muted-foreground">
                                    {[one.mac, one.ip].filter(Boolean).join(" - ")}
                                    {one.online ? ` - ${t("devices.online")}` : ""}
                                </p>
                            </div>
                            <ui.Button
                                size="sm"
                                variant="outline"
                                onClick={() => wake(one)}
                                disabled={sending !== null || !one.interface}
                                title={one.interface ? undefined : t("tools.wake.noInterface")}
                            >
                                <Power className="size-4" aria-hidden />
                                {t("tools.wake.send")}
                            </ui.Button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
