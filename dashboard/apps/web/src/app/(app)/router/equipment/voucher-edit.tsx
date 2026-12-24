"use client";

/** The fields behind a change to chosen codes: more days, a note, who has them. */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Field } from "../router-field";
import type { VoucherView } from "@/lib/router/portal/service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { VoucherOp } from "@/lib/router/portal/voucher-optimistic";
import { MAX_VALID_DAYS, voucherBatchSchema } from "@/lib/router/portal/schema";

export type EditKind = "extend" | "note" | "assign" | "edit";

export function VoucherEditForm({
    kind,
    rows,
    onSubmit,
    onCancel
}: {
    kind: EditKind;
    rows: readonly VoucherView[];
    onSubmit: (op: VoucherOp) => void;
    onCancel: () => void;
}) {
    const t = useTranslations("router");
    // One row is edited from what it has; several start empty.
    const one = kind === "edit" ? rows[0] : undefined;
    const [days, setDays] = useState("7");
    const [label, setLabel] = useState(one?.label ?? "");
    const [name, setName] = useState(one?.assignedName ?? "");
    const [contact, setContact] = useState(one?.assignedContact ?? "");

    const fields = voucherBatchSchema.shape;
    const parsedLabel = fields.label.safeParse(label);
    const parsedName = fields.assignedName.safeParse(name);
    const parsedContact = fields.assignedContact.safeParse(contact);
    const more = Number(days.replace(/\D/g, "")) || 0;
    const badDays = kind === "extend" && (more < 1 || more > MAX_VALID_DAYS);

    function op(): VoucherOp | null {
        if (kind === "extend") return badDays ? null : { op: "extend", days: more };
        if (!parsedLabel.success || !parsedName.success || !parsedContact.success) return null;
        const who = { assignedName: parsedName.data, assignedContact: parsedContact.data };
        if (kind === "note") return { op: "note", label: parsedLabel.data };
        if (kind === "assign") return { op: "assign", ...who };
        return { op: "edit", label: parsedLabel.data, ...who };
    }

    return (
        <form
            className="flex min-w-0 flex-col gap-4 rounded-md border border-border bg-background p-4"
            onSubmit={(event) => {
                event.preventDefault();
                const next = op();
                if (next) onSubmit(next);
            }}
        >
            <p className="text-sm font-medium">
                {t(`portal.editTitle.${kind}`, { count: rows.length })}
            </p>
            {kind === "extend" ? (
                <Field
                    id="ve-days"
                    label={`${t("portal.extendDays")} *`}
                    error={badDays && days !== "" ? t("portal.errors.badDays") : null}
                >
                    <ui.Input
                        id="ve-days"
                        inputMode="numeric"
                        value={days}
                        onChange={(event) => setDays(event.target.value)}
                    />
                </Field>
            ) : null}
            {kind === "assign" || kind === "edit" ? (
                <>
                    <Field id="ve-name" label={t("portal.assignedTo")}>
                        <ui.Input
                            id="ve-name"
                            maxLength={80}
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                        />
                    </Field>
                    <Field
                        id="ve-contact"
                        label={t("portal.contact")}
                        error={parsedContact.success ? null : t("portal.errors.badContact")}
                    >
                        <ui.Input
                            id="ve-contact"
                            maxLength={254}
                            value={contact}
                            onChange={(event) => setContact(event.target.value)}
                        />
                    </Field>
                </>
            ) : null}
            {kind === "note" || kind === "edit" ? (
                <Field id="ve-note" label={t("portal.label")} hint={t("portal.labelHint")}>
                    <ui.Input
                        id="ve-note"
                        maxLength={40}
                        value={label}
                        onChange={(event) => setLabel(event.target.value)}
                    />
                </Field>
            ) : null}
            <div className="flex min-w-0 flex-wrap justify-end gap-2">
                <ui.Button type="button" variant="ghost" onClick={onCancel}>
                    {t("portal.back")}
                </ui.Button>
                <ui.Button type="submit" aria-disabled={op() === null}>
                    {t("portal.save")}
                </ui.Button>
            </div>
        </form>
    );
}
