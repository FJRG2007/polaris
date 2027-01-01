"use client";

/**
 * The addresses an environment's services may connect to, once it limits them:
 * the list, and the dialog one is added in.
 */

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { OUTGOING_MAX, outgoingEntry } from "@/lib/deploy/outgoing-schema";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    settingType,
    useResetOnOpen
} from "@polaris/ui";

export function OutgoingList({
    hosts,
    disabled,
    onChange
}: {
    hosts: readonly string[];
    disabled: boolean;
    onChange: (hosts: string[]) => void;
}) {
    const t = useTranslations("deploySettings");
    const [adding, setAdding] = useState(false);
    const [typed, setTyped] = useState("");
    const entry = outgoingEntry(typed);
    const listed = entry !== null && hosts.includes(entry);
    const wrong = typed.trim() !== "" && (entry === null || listed);

    useResetOnOpen(adding, () => setTyped(""));

    return (
        <div className="flex flex-col gap-2 rounded-md border border-border/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className={cn(settingType.body, "min-w-0 font-medium")}>
                    {t("networking.outgoing.title")}
                </p>
                <Button
                    size="sm"
                    variant="outline"
                    disabled={disabled || hosts.length >= OUTGOING_MAX}
                    onClick={() => setAdding(true)}
                >
                    <Plus className="size-4" /> {t("networking.outgoing.add")}
                </Button>
            </div>
            {hosts.length === 0 ? (
                <p className={settingType.hint}>{t("networking.outgoing.none")}</p>
            ) : (
                <ul className="flex flex-wrap gap-2">
                    {hosts.map((host) => (
                        <li
                            key={host}
                            className={cn(
                                settingType.body,
                                "flex min-w-0 items-center gap-1 rounded-md border border-border ps-2"
                            )}
                        >
                            <span className="min-w-0 truncate" title={host}>
                                {host}
                            </span>
                            <Button
                                size="icon"
                                variant="ghost"
                                disabled={disabled}
                                aria-label={t("networking.outgoing.remove", { name: host })}
                                onClick={() => onChange(hosts.filter((kept) => kept !== host))}
                            >
                                <X className="size-4" />
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
            <p className={settingType.hint}>{t("networking.outgoing.how")}</p>
            <Dialog open={adding} onOpenChange={setAdding}>
                <DialogContent aria-describedby={undefined} className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("networking.outgoing.addTitle")}</DialogTitle>
                    </DialogHeader>
                    <form
                        className="flex flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (!entry || listed) return;
                            onChange([...hosts, entry].sort());
                            setAdding(false);
                        }}
                    >
                        <div className="flex flex-col gap-1">
                            <Input
                                autoFocus
                                value={typed}
                                onChange={(event) => setTyped(event.target.value)}
                                placeholder="api.example.com"
                                aria-label={t("networking.outgoing.addTitle")}
                                aria-invalid={wrong || undefined}
                                autoCapitalize="none"
                                spellCheck={false}
                            />
                            <p className={wrong ? settingType.error : settingType.hint}>
                                {listed
                                    ? t("networking.outgoing.listed")
                                    : t("networking.outgoing.shapes")}
                            </p>
                        </div>
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button type="submit" disabled={!entry || listed}>
                                {t("networking.outgoing.add")}
                            </Button>
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </div>
    );
}
