"use client";

/** Addresses applications' email is no longer sent to, and why. */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Plus } from "lucide-react";
import { Field } from "../ui-bits";
import { setSuppressedAction, suppressedAction } from "../actions";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as paged from "@/components/paged-list/paged-table";
import type { SuppressedAddress } from "@/lib/mail-server/app-mail/records";

export function SuppressedList({ serverId }: { serverId: string }) {
    const t = useTranslations("mailServer");
    const format = useDisplayFormat();
    const [adding, setAdding] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const state = paged.usePagedTable<SuppressedAddress, null>({
        cacheKey: `app-mail-suppressed:${serverId}`,
        filter: null,
        load: (cursor, { query }, limit) =>
            suppressedAction({ serverId, cursor, query, ...(limit ? { limit } : {}) })
    });

    async function allow(address: string): Promise<void> {
        setError(null);
        state.list.update((rows) => rows.filter((row) => row.address !== address));
        const answer = await setSuppressedAction({ serverId, address, suppressed: false }).catch(() => ({
            error: t("common.unreachable")
        }));
        if (!answer.error) return;
        setError(answer.error);
        await state.list.refresh();
    }

    return (
        <>
            <p className="text-xs text-muted-foreground">{t("apps.suppressedIntro")}</p>
            <paged.PagedTableToolbar
                query={state.query}
                setQuery={state.setQuery}
                searchLabel={t("apps.searchAddress")}
            >
                <ui.Button size="sm" variant="outline" onClick={() => setAdding(true)}>
                    <Plus />
                    {t("apps.addAddress")}
                </ui.Button>
            </paged.PagedTableToolbar>
            {error ? <p className="text-xs text-danger">{error}</p> : null}
            <paged.PagedTable
                state={state}
                columns={[
                    { label: t("boxes.columns.address") },
                    { label: t("apps.columns.when"), className: "hidden sm:table-cell" },
                    { label: t("apps.columns.actions"), header: <span className="sr-only">{t("apps.columns.actions")}</span> }
                ]}
                estimate={53}
                getKey={(row) => row.address}
                noMatch={t("apps.noAddress")}
                empty={
                    <p className="rounded-lg border border-border px-3 py-8 text-center text-[0.8125rem] text-muted-foreground">
                        {t("apps.noneSuppressed")}
                    </p>
                }
                renderRow={(item, row) => (
                    <tr key={item.address} {...row} className="border-t border-border">
                        <td className="w-full max-w-0 px-3 py-2">
                            <span className="block truncate text-foreground" title={item.address}>
                                {item.address}
                            </span>
                            <span
                                className="block truncate text-xs text-muted-foreground"
                                title={item.detail ?? undefined}
                            >
                                {t(`apps.reasons.${item.reason}`)}
                                {item.detail ? `: ${item.detail}` : ""}
                            </span>
                        </td>
                        <td
                            className={ui.cn(
                                paged.CELL,
                                "hidden whitespace-nowrap text-xs text-muted-foreground sm:table-cell"
                            )}
                        >
                            {format.date(item.createdAt)}
                        </td>
                        <td className={paged.ACTIONS_CELL}>
                            <ui.Button size="sm" variant="ghost" onClick={() => void allow(item.address)}>
                                {t("apps.sendAgain")}
                            </ui.Button>
                        </td>
                    </tr>
                )}
            />
            <AddAddress
                serverId={serverId}
                open={adding}
                onOpenChange={setAdding}
                onAdded={() => void state.list.refresh()}
            />
        </>
    );
}

const looksLikeAddress = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

function AddAddress({
    serverId,
    open,
    onOpenChange,
    onAdded
}: {
    serverId: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onAdded: () => void;
}) {
    const t = useTranslations("mailServer");
    const tcommon = useTranslations("common");
    const [address, setAddress] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    ui.useResetOnOpen(open, () => {
        setAddress("");
        setError(null);
    });
    const valid = looksLikeAddress(address);

    async function submit(): Promise<void> {
        if (!valid || pending) return;
        setPending(true);
        setError(null);
        const answer = await setSuppressedAction({ serverId, address, suppressed: true }).catch(() => ({
            error: t("common.unreachable")
        }));
        setPending(false);
        if (answer.error) return setError(answer.error);
        onOpenChange(false);
        onAdded();
    }

    return (
        <ui.Dialog open={open} onOpenChange={onOpenChange}>
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("apps.addAddress")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("apps.addAddressBody")}</ui.DialogDescription>
                </ui.DialogHeader>
                <form
                    className="flex flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    <Field
                        label={t("boxes.columns.address")}
                        required
                        error={address.trim() && !valid ? t("apps.notAnAddress") : null}
                    >
                        {(id) => (
                            <ui.Input
                                id={id}
                                type="email"
                                value={address}
                                onChange={(event) => setAddress(event.target.value)}
                                placeholder="name@example.com"
                            />
                        )}
                    </Field>
                    {error ? <p className="text-xs text-danger">{error}</p> : null}
                    <ui.DialogFooter>
                        <ui.Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                            {tcommon("actions.cancel")}
                        </ui.Button>
                        <ui.Button type="submit" disabled={!valid || pending}>
                            {t("apps.addAddress")}
                        </ui.Button>
                    </ui.DialogFooter>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
