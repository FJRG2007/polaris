"use client";

/**
 * The reader's routing forms: each one's title, where it lives, and whether it
 * is on, with its address to copy and a way to edit or delete it.
 */

import Link from "next/link";
import { useState } from "react";
import { useLinkBase } from "./reads";
import { useCalendarT } from "../i18n";
import { StatusNote } from "../public/kit";
import { hostUi } from "@polaris/app-host/client";
import { Plus, Route, Trash2 } from "lucide-react";
import type { RoutingFormView } from "../../lib/scheduling-wire";
import { cacheKey, dropCached, unwrap, useCachedRead } from "../cached-read";
import { Badge, Button, CopyButton, Skeleton, buttonVariants } from "@polaris/ui";
import { deleteRoutingFormAction, listRoutingFormsAction } from "../../actions/routing";

/** A routing form's public address. */
export function routingUrl(base: string, slug: string): string {
    return `${base.replace(/\/+$/, "")}/cal/route/${slug}`;
}

export function useRoutingForms() {
    const t = useCalendarT();
    return useCachedRead(
        cacheKey("routing-forms"),
        async () => (await unwrap(() => listRoutingFormsAction(), t("errors.generic"))).forms
    );
}

export function forgetRoutingForms(): void {
    dropCached("routing-forms");
}

export function RoutingFormsView() {
    const t = useCalendarT();
    const base = useLinkBase();
    const forms = useRoutingForms();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [problem, setProblem] = useState<string | null>(null);
    const [gone, setGone] = useState<ReadonlySet<string>>(new Set());

    async function remove(form: RoutingFormView) {
        const sure = await confirm({
            title: t("routing.deleteTitle", { title: form.title }),
            description: t("routing.deleteBody"),
            confirmLabel: t("routing.delete"),
            danger: true
        });
        if (!sure) return;
        setGone((current) => new Set(current).add(form.id));
        const answer = await hostUi.runAction.runAction(
            () => deleteRoutingFormAction(form.id),
            setProblem
        );
        if (!answer || !answer.ok) {
            setGone((current) => {
                const next = new Set(current);
                next.delete(form.id);
                return next;
            });
            if (answer && !answer.ok) setProblem(answer.error);
            return;
        }
        forgetRoutingForms();
    }

    const list = (forms.data ?? []).filter((form) => !gone.has(form.id));

    return (
        <div className="flex flex-col gap-4">
            {confirmNode}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <Link href="/calendar/booking" className={buttonVariants({ variant: "ghost", size: "sm" })}>
                    {t("routing.backToPages")}
                </Link>
                <Link href="/calendar/routing/new" className={buttonVariants({ size: "sm" })}>
                    <Plus />
                    {t("routing.new")}
                </Link>
            </div>
            {problem ? <StatusNote tone="danger">{problem}</StatusNote> : null}
            {forms.error && !forms.data ? <StatusNote tone="danger">{forms.error}</StatusNote> : null}
            {!forms.data && !forms.error ? (
                <div className="flex flex-col gap-2" aria-busy>
                    {[0, 1].map((row) => (
                        <Skeleton key={row} className="h-14 w-full" />
                    ))}
                </div>
            ) : forms.data && list.length === 0 ? (
                <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-border p-6">
                    <span className="flex items-center gap-2 font-medium">
                        <Route className="size-4 shrink-0" />
                        {t("routing.emptyTitle")}
                    </span>
                    <p className="text-muted-foreground">{t("routing.emptyBody")}</p>
                </div>
            ) : (
                <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                    {list.map((form) => (
                        <li
                            key={form.id}
                            className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2.5"
                        >
                            <Link
                                href={`/calendar/routing/${form.id}`}
                                className="flex min-w-0 flex-1 flex-col hover:underline"
                            >
                                <span className="min-w-0 truncate font-medium" title={form.title}>
                                    {form.title}
                                </span>
                                <span className="min-w-0 truncate text-xs text-muted-foreground">
                                    /cal/route/{form.slug}
                                </span>
                            </Link>
                            <span className="flex shrink-0 items-center gap-1">
                                {form.enabled ? null : <Badge variant="neutral">{t("routing.off")}</Badge>}
                                {base ? (
                                    <CopyButton value={routingUrl(base, form.slug)} label={t("routing.copyLink")} />
                                ) : null}
                                <Button
                                    size="icon-sm"
                                    variant="ghost"
                                    onClick={() => void remove(form)}
                                    aria-label={t("routing.delete")}
                                    title={t("routing.delete")}
                                >
                                    <Trash2 />
                                </Button>
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
