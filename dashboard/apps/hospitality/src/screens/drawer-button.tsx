"use client";

/**
 * "No sale": the cash drawer opened with nothing sold - change for a
 * customer, a note checked - from the till screen. Always with a reason,
 * which the server writes to the audit log with who did it before it sends
 * the kick to the till printer the drawer is wired to. A venue with no till
 * printer still gets the record, and is told the drawer opens with its key.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { useRef, useState } from "react";
import { Vault } from "lucide-react";
import { HINT, TOUCH } from "./touch";
import { unwrap, useHospitalityT } from "./i18n";
import { ReasonPicker, useReasons } from "./reason-picker";
import { openDrawerAction } from "../actions/till";
import type { PrintOutcome } from "../lib/printing";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, useToast } from "@polaris/ui";

/** What the screen says after the drawer was asked to open. */
export function drawerWords(
    outcome: PrintOutcome | null
): "drawer.opened" | "drawer.noPrinter" | "drawer.noDrawer" | "drawer.failed" {
    if (outcome === "printed" || outcome === "backup") return "drawer.opened";
    if (outcome === "noPrinter") return "drawer.noPrinter";
    if (outcome === "noDrawer") return "drawer.noDrawer";
    return "drawer.failed";
}

export function DrawerButton(props: { venueId: string }) {
    const t = useHospitalityT();
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button className={TOUCH} variant="outline" onClick={() => setOpen(true)}>
                <Vault aria-hidden /> {t("drawer.button")}
            </Button>
            {open ? <NoSaleDialog venueId={props.venueId} onClose={() => setOpen(false)} /> : null}
        </>
    );
}

function NoSaleDialog(props: { venueId: string; onClose: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const reasons = useReasons(undefined, "drawer");
    const [reason, setReason] = useState("");
    const [pending, setPending] = useState(false);
    // One id for this opening, so a retry after a lost answer records and opens once.
    const id = useRef(randomUuid());
    const why = reason.trim();
    const confirm = () => {
        if (!why || pending) return;
        setPending(true);
        unwrap(
            () => openDrawerAction({ id: id.current, venueId: props.venueId, reason: why }),
            t("errors.saveFailed")
        )
            .then((answer) => {
                const words = drawerWords(answer.drawer);
                toast.show({ title: t(words) });
                props.onClose();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setPending(false));
    };
    return (
        <Dialog open onOpenChange={(next) => !next && props.onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("drawer.title")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    <p className={HINT}>{t("drawer.hint")}</p>
                    <ReasonPicker
                        reasons={reasons}
                        value={reason}
                        onChange={setReason}
                        label={t("drawer.reason")}
                    />
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button className={TOUCH} variant="outline" onClick={props.onClose}>
                            {t("till.goBack")}
                        </Button>
                        <Button
                            className={TOUCH}
                            data-primary-action
                            disabled={!why || pending}
                            onClick={confirm}
                        >
                            <Vault aria-hidden /> {t("drawer.confirm")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
