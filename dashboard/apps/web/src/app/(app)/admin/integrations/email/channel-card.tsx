"use client";

/** The card an email sender is listed on, on Email & SMS. */

import type { ComponentType } from "react";
import { CheckCircle2, Settings2 } from "lucide-react";
import { Badge, Button, Card, CardBody, cn, settingType } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CHANNEL_STATUS_TONE } from "./email-mark";
import { LISTED_ROW_FOCUS } from "@/components/already-listed";

/** One sender: its mark, its name, where it sends from and whether it works. */
export function ChannelCard({
    Logo,
    color,
    name,
    status,
    statusLabel,
    detail,
    error,
    ready,
    onManage,
    id
}: {
    Logo: ComponentType<{ className?: string }>;
    color?: string;
    name: string;
    status: string;
    statusLabel: string;
    detail: string;
    /** Why the last check or send failed, when it did. */
    error?: string | null;
    /** The line shown when the channel is working, or null when it is not. */
    ready: string | null;
    /** Opens the channel's settings; left out for a viewer who cannot change it. */
    onManage?: () => void;
    /** Set when an add dialog may point at this card ("Already on your list"). */
    id?: string;
}) {
    const t = useTranslations("admin");
    return (
        <Card id={id} tabIndex={id ? -1 : undefined} className={id ? LISTED_ROW_FOCUS : undefined}>
            <CardBody className="flex flex-col gap-3">
                <div className="flex items-start gap-3">
                    <div
                        className="grid size-10 shrink-0 place-items-center rounded-md"
                        style={{ color, backgroundColor: color ? `${color}1a` : undefined }}
                    >
                        <Logo className="size-6" />
                    </div>
                    <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                            <h2 className="truncate text-sm font-medium">{name}</h2>
                            <Badge className={cn(CHANNEL_STATUS_TONE[status])}>{statusLabel}</Badge>
                        </div>
                        <p className={cn(settingType.hint, "mt-0.5 truncate")}>{detail}</p>
                    </div>
                </div>
                {error ? <p className={settingType.error}>{error}</p> : null}
                <div className="flex flex-wrap items-center justify-end gap-2">
                    {ready ? (
                        <span
                            className={cn(
                                settingType.small,
                                "me-auto inline-flex items-center gap-1 text-success"
                            )}
                        >
                            <CheckCircle2 className="size-3.5" /> {ready}
                        </span>
                    ) : null}
                    {onManage ? (
                        <Button size="sm" variant="secondary" onClick={onManage}>
                            <Settings2 className="size-4" /> {t("inboxChannels.manage.button")}
                        </Button>
                    ) : null}
                </div>
            </CardBody>
        </Card>
    );
}
