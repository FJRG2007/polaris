"use client";

/**
 * A Wi-Fi network somebody sent in a message: its name and security, the
 * password (hidden until asked for) and the QR a phone camera joins with.
 *
 * Drawn from what the message holds and nothing else - the router is never read,
 * so the card says the password may have changed since it was sent.
 */

import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Eye, EyeOff, Wifi } from "lucide-react";
import { Button, CopyButton } from "@polaris/ui";
import { wifiQrPayload } from "@/lib/router/wifi-qr";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { MessageComponent } from "@/lib/chat/message-components";

export type WifiCardData = Extract<MessageComponent, { type: "wifi" }>;

export function WifiCard({ card }: { card: WifiCardData }) {
    const t = useTranslations("chat");
    const format = useDisplayFormat();
    const [shown, setShown] = useState(false);
    const open = card.security === "open";
    return (
        <div className="flex w-full min-w-0 max-w-sm flex-col gap-3 rounded-lg border border-border p-3">
            <div className="flex min-w-0 items-center gap-2">
                <Wifi className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium" title={card.ssid}>
                        {card.ssid}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                        {t(`wifiCard.security.${card.security}`)}
                        {card.hidden ? ` - ${t("wifiCard.hidden")}` : ""}
                    </p>
                </div>
            </div>
            <div className="flex justify-center">
                <div className="rounded-lg bg-white p-2">
                    <QRCodeSVG
                        value={wifiQrPayload({
                            ssid: card.ssid,
                            password: card.password,
                            hidden: card.hidden,
                            open
                        })}
                        size={144}
                        level="M"
                        bgColor="#ffffff"
                        fgColor="#000000"
                        role="img"
                        aria-label={t("wifiCard.qrLabel", { name: card.ssid })}
                    />
                </div>
            </div>
            {open ? null : (
                <div className="flex min-w-0 items-center gap-2 rounded-md border border-border px-3 py-2">
                    <div className="min-w-0 flex-1">
                        <p className="text-xs text-muted-foreground">{t("wifiCard.password")}</p>
                        <p className="break-all font-mono text-sm select-all">
                            {shown ? card.password : "\u2022".repeat(Math.min(card.password.length, 16))}
                        </p>
                    </div>
                    <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="shrink-0"
                        aria-label={t(shown ? "wifiCard.hide" : "wifiCard.show")}
                        title={t(shown ? "wifiCard.hide" : "wifiCard.show")}
                        onClick={() => setShown((was) => !was)}
                    >
                        {shown ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
                    </Button>
                    <CopyButton value={card.password} label={t("wifiCard.password")} className="shrink-0" />
                </div>
            )}
            {card.guest ? (
                <div className="flex min-w-0 flex-col gap-1 text-xs">
                    <p>{t("wifiCard.guest")}</p>
                    <p className="text-muted-foreground">
                        {card.guest.endsAt === null
                            ? t("wifiCard.guestFrom", { from: format.dateTime(card.guest.startsAt) })
                            : t("wifiCard.guestWindow", {
                                  from: format.dateTime(card.guest.startsAt),
                                  until: format.dateTime(card.guest.endsAt)
                              })}
                    </p>
                </div>
            ) : null}
            <p className="text-xs text-muted-foreground">
                {t("wifiCard.snapshot", { when: format.dateTime(card.sentAt) })}
            </p>
        </div>
    );
}
