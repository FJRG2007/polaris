"use client";

/**
 * "New alert": what to watch, past which value, for how long, how serious and
 * where to say it - made into an ordinary published automation, edited like any
 * other. Judged live by the schema the action uses (`core.alertRuleSchema`).
 */

import * as core from "@polaris/core";
import { useRouter } from "next/navigation";
import { createAlertAction } from "./actions";
import { useState, useTransition } from "react";
import { ThresholdFields } from "./[id]/threshold-fields";
import { AlertNoticeFields } from "./[id]/alert-notice-fields";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { numberFromInput } from "@/lib/automations/threshold-form";
import { NoticeDeliveryFields } from "@/components/automations/notice-delivery-fields";
import {
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Textarea
} from "@polaris/ui";

export function AlertRuleDialog({
    orgId,
    onClose,
    onBack
}: {
    orgId: string | null;
    onClose: () => void;
    onBack: () => void;
}) {
    const t = useTranslations("automations");
    const router = useRouter();
    const [name, setName] = useState("");
    const [message, setMessage] = useState("");
    // The threshold trigger's own settings, asked by its own fields.
    const [reading, setReading] = useState<Record<string, unknown>>({
        source: "",
        subjectId: "",
        comparator: "gt",
        streak: 5
    });
    const [notice, setNotice] = useState<core.AlertNotice>({
        severity: "warning",
        tellRecovery: true
    });
    const [delivery, setDelivery] = useState<core.NoticeDelivery | undefined>(undefined);
    const [repeatText, setRepeatText] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [pending, start] = useTransition();

    const draft = {
        name,
        orgId,
        message,
        source: reading.source,
        subjectId: reading.subjectId,
        comparator: reading.comparator,
        value: reading.value,
        minutes: reading.streak,
        repeatMinutes: numberFromInput(repeatText),
        delivery,
        ...notice
    };
    const parsed = core.alertRuleSchema.safeParse(draft);
    const repeatInvalid =
        !parsed.success && parsed.error.issues.some((issue) => issue.path[0] === "repeatMinutes");

    const create = () => {
        if (!parsed.success || pending) return;
        start(async () => {
            setError(null);
            const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
            const answer = await createAlertAction(parsed.data, zone);
            if (!answer.ok) return setError(answer.error);
            router.push(`/automations/${answer.id}`);
        });
    };

    return (
        <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
            <DialogContent className="max-h-[90dvh] max-w-lg space-y-4 overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>{t("alert.title")}</DialogTitle>
                </DialogHeader>
                <form
                    className="space-y-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        create();
                    }}
                >
                    <label className="block space-y-1 text-sm">
                        <span>{`${t("alert.name")} *`}</span>
                        <Input
                            value={name}
                            maxLength={120}
                            autoFocus
                            onChange={(event) => setName(event.target.value)}
                        />
                    </label>
                    <ThresholdFields
                        alert
                        config={reading}
                        set={(change) => setReading((before) => ({ ...before, ...change }))}
                        setConfig={setReading}
                    />
                    <label className="block space-y-1 text-sm">
                        <span>{t("alert.message")}</span>
                        <Textarea
                            rows={2}
                            value={message}
                            onChange={(event) => setMessage(event.target.value)}
                        />
                        <span className="block text-xs text-muted-foreground">
                            {t("alert.messageHint", { value: "{{trigger.value}}" })}
                        </span>
                    </label>
                    <AlertNoticeFields
                        required
                        value={notice}
                        onChange={(next) => (next ? setNotice(next) : undefined)}
                    />
                    <label className="block space-y-1 text-sm">
                        <span>{t("threshold.repeat")}</span>
                        <Input
                            inputMode="numeric"
                            value={repeatText}
                            placeholder={t("threshold.repeatNever")}
                            aria-invalid={repeatInvalid || undefined}
                            onChange={(event) => setRepeatText(event.target.value)}
                        />
                        {repeatInvalid ? (
                            <span className="block text-xs text-danger-ink">
                                {t("threshold.invalidRepeat")}
                            </span>
                        ) : null}
                    </label>
                    <NoticeDeliveryFields value={delivery} onChange={setDelivery} />
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onBack}>
                            {t("alert.back")}
                        </Button>
                        <Button type="submit" aria-disabled={!parsed.success || pending}>
                            {t("alert.create")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
