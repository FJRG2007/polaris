"use client";

/**
 * Forwards: an address at one of the server's domains whose mail goes on to
 * other addresses, here or anywhere else, with no mailbox of its own.
 */

import { useState } from "react";
import { mailForwardSchema } from "@polaris/core";
import { Forward, Plus, Trash2 } from "lucide-react";
import { Field, PanelError, usePanelData } from "../ui-bits";
import { createForwardAction, deleteForwardAction, listForwardsAction } from "../actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { mailSchemaText } from "@/lib/mail-server/words";
import {
    Button,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    Select,
    Skeleton,
    Textarea,
    useResetOnOpen,
    useOptimisticRemove
} from "@polaris/ui";

type Loaded = Extract<Awaited<ReturnType<typeof listForwardsAction>>, { forwards: unknown }>;

export function ForwardsTab({ serverId }: { serverId: string }) {
    const t = useTranslations("mailServer");
    const panel = usePanelData(`forwards:${serverId}`, () => listForwardsAction(serverId));
    const [creating, setCreating] = useState(false);
    const [deleting, setDeleting] = useState<Loaded["forwards"][number] | null>(null);
    const [deleteError, setDeleteError] = useState<string | null>(null);

    async function remove(): Promise<void> {
        if (!deleting) return;
        const forwardId = deleting.id;
        setDeleteError(null);
        setDeleting(null);
        void removal.remove(forwardId, () => deleteForwardAction({ serverId, forwardId }), {
            onRefused: setDeleteError,
            onRemoved: () => void panel.reload()
        });
    }

    const forwards = panel.data?.forwards ?? [];
    const removal = useOptimisticRemove(forwards, (forward) => forward.id);
    const domains = panel.data?.domains ?? [];

    return (
        <div className="flex flex-col gap-4">
            <div className="flex justify-end">
                <Button size="sm" onClick={() => setCreating(true)} disabled={domains.length === 0}>
                    <Plus />
                    {t("forwards.new")}
                </Button>
            </div>
            {!panel.data ? (
                panel.error ? (
                    <PanelError message={panel.error} onRetry={() => void panel.reload()} />
                ) : (
                    <Skeleton className="h-40 w-full" />
                )
            ) : removal.items.length === 0 ? (
                <EmptyState
                    icon={<Forward />}
                    title={t("forwards.none")}
                    description={t("forwards.noneBody")}
                />
            ) : (
                <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                    {removal.items.map((forward) => (
                        <li key={forward.id} className="flex items-center gap-3 px-3 py-2">
                            <div className="flex min-w-0 flex-1 flex-col">
                                <span
                                    className="truncate text-[0.8125rem] text-foreground"
                                    title={forward.address}
                                >
                                    {forward.address}
                                </span>
                                <span
                                    className="truncate text-xs text-muted-foreground"
                                    title={forward.recipients.join(", ")}
                                >
                                    {t("forwards.to", {
                                        recipients: forward.recipients.join(", ")
                                    })}
                                </span>
                            </div>
                            <Button
                                size="icon"
                                variant="ghost"
                                aria-label={t("boxes.deleteNamed", { address: forward.address })}
                                title={t("boxes.deleteNamed", { address: forward.address })}
                                onClick={() => setDeleting(forward)}
                            >
                                <Trash2 />
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
            <CreateForward
                serverId={serverId}
                domains={domains}
                open={creating}
                onOpenChange={setCreating}
                onCreated={() => void panel.reload()}
            />
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => (open ? undefined : setDeleting(null))}
                name={deleting?.address ?? ""}
                kind={t("forwards.kind")}
                requireTyping={false}
                description={t("forwards.deleteBody")}
                error={deleteError}
                onConfirm={() => void remove()}
            />
        </div>
    );
}

function CreateForward({
    serverId,
    domains,
    open,
    onOpenChange,
    onCreated
}: {
    serverId: string;
    domains: Loaded["domains"];
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onCreated: () => void;
}) {
    const t = useTranslations("mailServer");
    const tcommon = useTranslations("common");
    const [domainId, setDomainId] = useState("");
    const [localPart, setLocalPart] = useState("");
    const [recipients, setRecipients] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    useResetOnOpen(open, () => {
        setDomainId("");
        setLocalPart("");
        setRecipients("");
        setError(null);
    });

    const chosenDomain = domainId || domains[0]?.id || "";
    const list = recipients
        .split(/[\s,;]+/)
        .map((entry) => entry.trim())
        .filter(Boolean);
    const parsed = mailForwardSchema.safeParse({
        serverId,
        domainId: chosenDomain,
        localPart,
        recipients: list
    });
    const issue = (path: string, typed: string): string | null =>
        parsed.success || !typed.trim()
            ? null
            : mailSchemaText(
                  t,
                  parsed.error.issues.find((entry) => entry.path[0] === path)?.message
              );

    async function submit(): Promise<void> {
        if (!parsed.success || pending) return;
        setPending(true);
        setError(null);
        const answer = await createForwardAction(parsed.data);
        setPending(false);
        if (answer.error) {
            setError(answer.error);
            return;
        }
        setLocalPart("");
        setRecipients("");
        onOpenChange(false);
        onCreated();
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="w-[min(32rem,95vw)] max-w-[min(32rem,95vw)]">
                <DialogHeader>
                    <DialogTitle>{t("forwards.new")}</DialogTitle>
                    <DialogDescription>{t("forwards.intro")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Field
                            label={t("boxes.columns.address")}
                            required
                            error={issue("localPart", localPart)}
                        >
                            {(id) => (
                                <Input
                                    id={id}
                                    value={localPart}
                                    onChange={(event) => setLocalPart(event.target.value)}
                                    placeholder="team"
                                />
                            )}
                        </Field>
                        <Field label={t("dns.domain")} required>
                            {(id) => (
                                <Select
                                    id={id}
                                    value={chosenDomain}
                                    onValueChange={setDomainId}
                                    options={domains.map((domain) => ({
                                        value: domain.id,
                                        label: `@${domain.name}`
                                    }))}
                                />
                            )}
                        </Field>
                    </div>
                    <Field
                        label={t("forwards.sendTo")}
                        required
                        error={issue("recipients", recipients)}
                        hint={t("forwards.sendToHint")}
                    >
                        {(id) => (
                            <Textarea
                                id={id}
                                rows={3}
                                value={recipients}
                                onChange={(event) => setRecipients(event.target.value)}
                            />
                        )}
                    </Field>
                    {error ? <p className="text-xs text-danger">{error}</p> : null}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                            {tcommon("actions.cancel")}
                        </Button>
                        <Button type="submit" disabled={!parsed.success || pending}>
                            {pending ? t("boxes.creating") : t("boxes.create")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
