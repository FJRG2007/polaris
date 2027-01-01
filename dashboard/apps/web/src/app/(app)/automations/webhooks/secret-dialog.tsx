"use client";

/** An endpoint's signing secret, shown this once, with how to check a request with it. */

import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    CopyButton,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle
} from "@polaris/ui";

export function SecretDialog({ secret, onClose }: { secret: string; onClose: () => void }) {
    const t = useTranslations("accountNotifications");
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("webhooks.secret.title")}</DialogTitle>
                    <DialogDescription>{t("webhooks.secret.description")}</DialogDescription>
                </DialogHeader>
                <div className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-muted px-3 py-2">
                    <code className="min-w-0 flex-1 break-all font-mono text-xs">{secret}</code>
                    <CopyButton value={secret} />
                </div>
                <p className="text-xs text-muted-foreground">{t("webhooks.secret.verify")}</p>
                <div className="flex justify-end">
                    <Button onClick={onClose}>{t("webhooks.secret.done")}</Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
