"use client";

/**
 * A site's Stripe account, for its owner: connect it with a read-only key, see when it
 * was last read and what stops it, change the key, or take it away. The key is never
 * shown again.
 */

import type { AnalyticsScope } from "./site-catalog";
import type { NamespaceKey } from "@/lib/i18n/types";
import { useConfirm } from "@/components/confirm-dialog";
import { RelativeTime } from "@/components/relative-time";
import { StripeMark } from "@/components/polar/connector-marks";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { PaymentSource } from "@/lib/analytics-revenue/service";
import { useEffect, useState, useTransition, type FormEvent } from "react";
import { connectPaymentsAction, disconnectPaymentsAction, paymentSourceAction } from "./actions";
import {
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Skeleton,
    useResetOnOpen
} from "@polaris/ui";

const KEYS_PAGE = "https://dashboard.stripe.com/apikeys";
const KEY_SHAPE = /^rk_(live|test)_[A-Za-z0-9]{10,250}$/;

export function PaymentsCard({ scope, siteId }: { scope: AnalyticsScope; siteId: string }) {
    const t = useTranslations("analytics");
    const [source, setSource] = useState<PaymentSource | null | undefined>(undefined);
    const [failure, setFailure] = useState<string | null>(null);
    const [connecting, setConnecting] = useState(false);
    const [confirm, confirmDialog] = useConfirm();

    useEffect(() => {
        let live = true;
        setSource(undefined);
        setFailure(null);
        void paymentSourceAction({ scopeType: scope, scopeId: siteId })
            .catch(() => ({ error: t("payments.failed"), source: undefined }))
            .then((result) => {
                if (!live) return;
                if (result.error) setFailure(result.error);
                setSource(result.source ?? null);
            });
        return () => {
            live = false;
        };
    }, [scope, siteId, t]);

    const disconnect = async () => {
        const ok = await confirm({
            title: t("payments.disconnectTitle"),
            description: t("payments.disconnectBody"),
            confirmLabel: t("payments.disconnect"),
            danger: true
        });
        if (!ok) return;
        const before = source;
        setSource(null);
        const result = await disconnectPaymentsAction({ scopeType: scope, scopeId: siteId }).catch(
            () => ({ error: t("payments.failed") })
        );
        if (result.error) {
            setSource(before);
            setFailure(result.error);
        } else setFailure(null);
    };

    return (
        <Card>
            {confirmDialog}
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-sm">
                    <StripeMark className="size-4 shrink-0" aria-hidden />
                    {t("payments.title")}
                </CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                {source === undefined ? (
                    <Skeleton className="h-10 w-full" />
                ) : (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-1 text-sm">
                            {source ? (
                                <>
                                    <span className="flex flex-wrap items-center gap-2">
                                        {t("payments.connected", { tail: source.keyTail })}
                                        {source.live ? null : (
                                            <Badge>{t("payments.testMode")}</Badge>
                                        )}
                                    </span>
                                    <span className="text-xs text-muted-foreground">
                                        {source.lastSyncAt ? (
                                            <>
                                                {t("payments.lastRead")}{" "}
                                                <RelativeTime iso={source.lastSyncAt} />
                                            </>
                                        ) : (
                                            t("payments.firstRead")
                                        )}
                                        {source.lastSyncAt && source.reading
                                            ? ` · ${t("payments.reading")}`
                                            : null}
                                    </span>
                                </>
                            ) : (
                                <span className="text-muted-foreground">{t("payments.intro")}</span>
                            )}
                        </div>
                        <div className="flex flex-wrap gap-2">
                            {source ? (
                                <Button size="sm" variant="ghost" onClick={() => void disconnect()}>
                                    {t("payments.disconnect")}
                                </Button>
                            ) : null}
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setConnecting(true)}
                            >
                                {t(source ? "payments.changeKey" : "payments.connect")}
                            </Button>
                        </div>
                    </div>
                )}
                {source?.problem ? (
                    <p role="alert" className="text-sm text-danger">
                        {t(`payments.problems.${source.problem}` as NamespaceKey<"analytics">)}
                    </p>
                ) : null}
                {failure ? (
                    <p role="alert" className="text-sm text-danger">
                        {failure}
                    </p>
                ) : null}
            </CardBody>
            <ConnectDialog
                scope={scope}
                siteId={siteId}
                open={connecting}
                onClose={() => setConnecting(false)}
                onConnected={(next) => {
                    setSource(next);
                    setFailure(null);
                    setConnecting(false);
                }}
            />
        </Card>
    );
}

function ConnectDialog({
    scope,
    siteId,
    open,
    onClose,
    onConnected
}: {
    scope: AnalyticsScope;
    siteId: string;
    open: boolean;
    onClose: () => void;
    onConnected: (source: PaymentSource | null) => void;
}) {
    const t = useTranslations("analytics");
    const tcommon = useTranslations("common");
    const [key, setKey] = useState("");
    const [failure, setFailure] = useState<string | null>(null);
    const [pending, start] = useTransition();
    useResetOnOpen(open, () => {
        setKey("");
        setFailure(null);
    });

    const typed = key.trim();
    const wrong = typed !== "" && !KEY_SHAPE.test(typed);

    const connect = (event: FormEvent) => {
        event.preventDefault();
        if (pending || typed === "" || wrong) return;
        setFailure(null);
        start(async () => {
            const result = await connectPaymentsAction({
                scopeType: scope,
                scopeId: siteId,
                key: typed
            }).catch(() => ({ error: t("payments.failed"), source: undefined }));
            if (result.error) return setFailure(result.error);
            setKey("");
            onConnected(result.source ?? null);
        });
    };

    return (
        <Dialog open={open} onOpenChange={(next) => !next && !pending && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("payments.connectTitle")}</DialogTitle>
                    <DialogDescription>{t("payments.connectBody")}</DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-4" onSubmit={connect}>
                    <ol className="flex list-decimal flex-col gap-1.5 ps-5 text-sm">
                        <li>
                            <a
                                href={KEYS_PAGE}
                                target="_blank"
                                rel="noreferrer"
                                className="underline underline-offset-4"
                            >
                                {t("payments.stepOpen")}
                            </a>
                        </li>
                        <li>{t("payments.stepRead")}</li>
                        <li>{t("payments.stepPaste")}</li>
                    </ol>
                    <label className="flex flex-col gap-1 text-sm">
                        <span className="font-medium">{t("payments.key")}</span>
                        <Input
                            autoFocus
                            type="password"
                            autoComplete="off"
                            spellCheck={false}
                            value={key}
                            maxLength={260}
                            placeholder="rk_live_..."
                            aria-invalid={wrong}
                            onChange={(event) => setKey(event.target.value)}
                        />
                    </label>
                    {wrong || failure ? (
                        <p role="alert" className="text-sm text-danger">
                            {wrong ? t("payments.problems.shape") : failure}
                        </p>
                    ) : null}
                    <DialogFooter>
                        <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
                            {tcommon("actions.cancel")}
                        </Button>
                        <Button type="submit" disabled={pending || typed === "" || wrong}>
                            {t(pending ? "payments.connecting" : "payments.connect")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
