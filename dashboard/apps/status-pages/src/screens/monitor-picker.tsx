"use client";

/**
 * Showing one of Watch's monitors on a page: pick it, and the service it goes
 * under. A new monitor is made in Watch, which opens straight on its form.
 */

import Link from "next/link";
import { useState } from "react";
import { hostUi } from "@polaris/app-host/client";
import { unwrap, useStatusT } from "./i18n";
import { attachMonitorAction, monitorOptionsAction } from "../actions/manage";
import {
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Select,
    useToast
} from "@polaris/ui";

const { PagedPicker } = hostUi.pagedPicker;

export function MonitorPicker({
    pageId,
    services,
    componentId,
    onClose,
    onSaved
}: {
    pageId: string;
    services: readonly { id: string; name: string }[];
    /** The service it was opened from; empty for a new one. */
    componentId: string;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useStatusT();
    const toast = useToast();
    const [service, setService] = useState(componentId);
    const [monitor, setMonitor] = useState("");
    const [pending, setPending] = useState(false);
    const create = `/watch/monitors?new=1${service ? `&component=${service}` : ""}`;

    const add = () => {
        if (!monitor || pending) return;
        setPending(true);
        unwrap(
            () =>
                attachMonitorAction({
                    pageId,
                    componentId: service || null,
                    checkId: monitor
                }),
            t("errors.generic")
        )
            .then(() => {
                onSaved();
                onClose();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setPending(false));
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t("monitor.add")}</DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <PagedPicker<{ id: string; name: string }>
                        read={monitorOptionsAction}
                        scope={{}}
                        cache="status:monitors"
                        value={monitor || null}
                        onValueChange={(next: string) => setMonitor(next)}
                        placeholder={t("monitor.pick")}
                        searchPlaceholder={t("monitor.pickSearch")}
                        emptyText={t("monitor.pickEmpty")}
                    />
                    <Select
                        aria-label={t("monitor.service")}
                        value={service || "new"}
                        onValueChange={(next) => setService(next === "new" ? "" : next)}
                        options={[
                            { value: "new", label: t("monitor.newService") },
                            ...services.map((one) => ({ value: one.id, label: one.name }))
                        ]}
                    />
                    <Link href={create} className="text-xs text-primary hover:underline">
                        {t("monitor.create")}
                    </Link>
                </div>
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={onClose}>
                        {t("actions.cancel")}
                    </Button>
                    <Button
                        aria-disabled={!monitor || pending}
                        className={monitor ? undefined : "opacity-60"}
                        onClick={add}
                    >
                        {t("actions.add")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
