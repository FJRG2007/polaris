"use client";

/**
 * The password a service behind a Polaris sign-in asks for while nobody can sign in: set,
 * changed or taken off on its own, apart from the one every visitor is asked for.
 */

import * as core from "@polaris/core";
import { useState, useTransition } from "react";
import { saveServiceReserveAction } from "./password-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    settingType,
    useResetOnOpen
} from "@polaris/ui";

export function ReservePassword({
    applicationId,
    stored,
    canEdit,
    onSaved
}: {
    applicationId: string;
    stored: boolean;
    canEdit: boolean;
    onSaved: () => void;
}) {
    const t = useTranslations("deployConfig");
    const [open, setOpen] = useState(false);
    const [typed, setTyped] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const ready = typed.length >= core.SERVICE_PASSWORD_MIN;

    useResetOnOpen(open, () => {
        setTyped("");
        setError(null);
    });

    function save(password: string | null): void {
        setError(null);
        startTransition(async () => {
            const result: { error?: string } = await saveServiceReserveAction(
                applicationId,
                password
            ).catch(() => ({ error: t("password.saveFailed") }));
            if (result.error) return setError(result.error);
            setTyped("");
            setOpen(false);
            onSaved();
        });
    }

    return (
        <div className="flex flex-col gap-2 rounded-md border border-border/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className={cn(settingType.body, "min-w-0 font-medium")}>
                    {t("password.reserve.title")}
                </p>
                {canEdit ? (
                    <div className="flex flex-wrap gap-2">
                        {stored ? (
                            <Button
                                size="sm"
                                variant="ghost"
                                disabled={pending}
                                onClick={() => save(null)}
                            >
                                {t("password.reserve.remove")}
                            </Button>
                        ) : null}
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={pending}
                            onClick={() => setOpen(true)}
                        >
                            {stored ? t("password.reserve.change") : t("password.reserve.add")}
                        </Button>
                    </div>
                ) : null}
            </div>
            <p className={settingType.hint}>
                {stored ? t("password.reserve.on") : t("password.reserve.off")}
            </p>
            {error && !open ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("password.reserve.title")}</DialogTitle>
                        <DialogDescription>{t("password.reserve.how")}</DialogDescription>
                    </DialogHeader>
                    <form
                        className="flex flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (ready && !pending) save(typed);
                        }}
                    >
                        <div className="flex flex-col gap-1">
                            <Input
                                autoFocus
                                type="password"
                                generate="readable"
                                autoComplete="new-password"
                                value={typed}
                                onChange={(event) => setTyped(event.target.value)}
                                maxLength={core.SERVICE_PASSWORD_MAX}
                                aria-label={t("password.reserve.title")}
                                aria-invalid={(typed !== "" && !ready) || undefined}
                            />
                            <p
                                role={error ? "alert" : undefined}
                                className={error ? settingType.error : settingType.hint}
                            >
                                {error ?? t("password.short", { min: core.SERVICE_PASSWORD_MIN })}
                            </p>
                        </div>
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button type="submit" disabled={!ready || pending}>
                                {t("password.reserve.save")}
                            </Button>
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </div>
    );
}
