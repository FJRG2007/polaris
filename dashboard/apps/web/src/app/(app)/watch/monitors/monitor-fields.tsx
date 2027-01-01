"use client";

/** The dialog's field wrapper and its form: validated as the person types. */

import type { ZodTypeAny } from "zod";
import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    isDirty,
    useToast
} from "@polaris/ui";

export function Field({
    label,
    required,
    error,
    hint,
    children
}: {
    label: string;
    required?: boolean;
    error?: string | null;
    hint?: string;
    children: (id: string) => ReactNode;
}) {
    const id = useId();
    return (
        <div className="min-w-0 space-y-1">
            <label htmlFor={id} className="text-xs font-medium">
                {label}
                {required ? (
                    <span className="text-danger" aria-hidden>
                        {" "}
                        *
                    </span>
                ) : null}
            </label>
            {children(id)}
            {error ? (
                <p className="text-xs text-danger">{error}</p>
            ) : hint ? (
                <p className="text-xs text-muted-foreground">{hint}</p>
            ) : null}
        </div>
    );
}

type Values = Record<string, unknown>;

function blank(value: unknown): boolean {
    return (
        value === "" ||
        value === null ||
        value === undefined ||
        (Array.isArray(value) && value.length === 0)
    );
}

export function MonitorForm({
    onClose,
    title,
    schema,
    values,
    submitLabel,
    saved,
    blocked,
    onSubmit,
    children
}: {
    onClose: () => void;
    title: string;
    schema: ZodTypeAny;
    values: Values;
    submitLabel: string;
    /** What is stored, when this edits: nothing to send until it differs. */
    saved?: Values;
    /** Something is still missing that the schema alone would let through. */
    blocked?: boolean;
    onSubmit: () => Promise<void>;
    children: (errors: Record<string, string>) => ReactNode;
}) {
    const t = useTranslations("watch");
    const toast = useToast();
    const [pending, setPending] = useState(false);
    const parsed = schema.safeParse(values);
    const wrong = parsed.success ? [] : parsed.error.issues.map((issue) => String(issue.path[0]));
    const ready =
        parsed.success &&
        !blocked &&
        !pending &&
        (saved === undefined || isDirty(saved, values));
    // An empty field is incomplete, not wrong: only a value that is there is
    // reported.
    const shown = Object.fromEntries(
        wrong
            .filter((key) => !blank(values[key]))
            .map((key) => [key, t("monitors.errors.fieldInvalid")])
    );
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-h-[90vh] overflow-y-auto overscroll-contain sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                </DialogHeader>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!ready) return;
                        setPending(true);
                        onSubmit()
                            .catch((caught: Error) =>
                                toast.show({
                                    title: t("monitors.errors.saveFailed"),
                                    body: caught.message
                                })
                            )
                            .finally(() => setPending(false));
                    }}
                >
                    {children(shown)}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("monitors.actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            aria-disabled={!ready}
                            className={ready ? undefined : "opacity-60"}
                        >
                            {submitLabel}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
