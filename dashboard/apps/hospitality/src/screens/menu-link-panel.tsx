"use client";

/**
 * The venue's digital menu, in its settings: on or off, its link and the QR
 * to print for the tables, and a new link when the old QR must stop working
 * (asked once more first, since every printed QR dies with it). Off until a
 * manager turns it on: putting the menu and its prices on a public address is
 * their decision, made where they also get the QR.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Printer, RefreshCw } from "lucide-react";
import { hostUi } from "@polaris/app-host/client";
import { Button, CopyIcon, Skeleton, Switch, useCopied, useToast } from "@polaris/ui";
import type { MenuLinkView } from "../lib/public-menu";
import { changeMenuLinkAction, readMenuLinkAction, setMenuEnabledAction } from "../actions/public-menu";
import { unwrap, useHospitalityT } from "./i18n";
import { HINT, TOUCH, TOUCH_TALL } from "./touch";

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A page with the venue's name, the QR and one line, printed from its own window so nothing of the dashboard comes along. */
function printQr(svg: string, venue: string, scan: string): void {
    const page = window.open("", "_blank", "width=480,height=640");
    if (!page) return;
    page.document.write(
        `<!doctype html><html><head><meta charset="utf-8"><title>${escape(venue)}</title><style>` +
            "body{font-family:system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;gap:16px;margin:48px 24px;text-align:center}" +
            "svg{width:70mm;height:70mm}h1{font-size:24px;margin:0}p{font-size:18px;margin:0}" +
            `</style></head><body><h1>${escape(venue)}</h1>${svg}<p>${escape(scan)}</p></body></html>`
    );
    page.document.close();
    page.focus();
    page.print();
}

export function MenuLinkPanel(props: { venueId: string; venueName: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const QRCodeSVG = hostUi.qrCode?.QRCodeSVG;
    const { copied, copy } = useCopied();
    const qr = useRef<HTMLDivElement>(null);
    const [menu, setMenu] = useState<MenuLinkView | null>(null);
    const [failed, setFailed] = useState(false);
    const [pending, setPending] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const fail = (caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message });

    const load = useCallback(() => {
        unwrap(() => readMenuLinkAction({ venueId: props.venueId }), t("menuLink.loadFailed"))
            .then((answer) => setMenu(answer.menu))
            .catch(() => setFailed(true));
    }, [props.venueId, t]);
    useEffect(load, [load]);

    const turn = (enabled: boolean) => {
        setPending(true);
        unwrap(() => setMenuEnabledAction({ venueId: props.venueId, enabled }), t("errors.saveFailed"))
            .then((answer) => setMenu(answer.menu))
            .catch(fail)
            .finally(() => setPending(false));
    };

    const change = () => {
        setPending(true);
        unwrap(() => changeMenuLinkAction({ venueId: props.venueId }), t("errors.saveFailed"))
            .then((answer) => {
                setMenu(answer.menu);
                setConfirming(false);
                toast.show({ title: t("menuLink.changed") });
            })
            .catch(fail)
            .finally(() => setPending(false));
    };

    return (
        <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border pt-4" data-menu-link>
            <legend className="mb-1 text-sm font-semibold">{t("menuLink.title")}</legend>
            <p className={HINT}>{t("menuLink.hint")}</p>
            {failed ? (
                <p role="alert" className="text-sm text-danger">{t("menuLink.loadFailed")}</p>
            ) : menu === null ? (
                <Skeleton className={`h-8 ${TOUCH_TALL}`} />
            ) : (
                <>
                    <label className={`flex min-h-8 items-center justify-between gap-3 text-sm ${TOUCH_TALL}`}>
                        <span className="min-w-0">
                            <span className="block font-medium">{t("menuLink.enable")}</span>
                            <span className="block text-muted-foreground">{menu.enabled ? t("menuLink.on") : t("menuLink.off")}</span>
                        </span>
                        <Switch checked={menu.enabled} disabled={pending} onChange={turn} aria-label={t("menuLink.enable")} />
                    </label>
                    {menu.enabled ? (
                        <div className="flex min-w-0 flex-col items-center gap-3 sm:flex-row sm:items-start">
                            <div ref={qr} className="shrink-0 rounded-lg bg-white p-2">
                                {QRCodeSVG ? <QRCodeSVG value={menu.link} size={144} /> : <Skeleton className="size-36" />}
                            </div>
                            <div className="flex min-w-0 flex-1 flex-col gap-2 self-stretch">
                                <p className="truncate font-mono text-xs text-muted-foreground" title={menu.link}>{menu.link}</p>
                                <div className="flex min-w-0 flex-wrap gap-2">
                                    <Button type="button" variant="outline" className={TOUCH} onClick={() => void copy(menu.link)}>
                                        <CopyIcon copied={copied} /> {copied ? t("menuLink.copied") : t("menuLink.copy")}
                                    </Button>
                                    <Button type="button" variant="outline" className={TOUCH} asChild>
                                        <a href={menu.link} target="_blank" rel="noopener noreferrer">
                                            <ExternalLink aria-hidden /> {t("menuLink.open")}
                                        </a>
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        className={TOUCH}
                                        disabled={!QRCodeSVG}
                                        onClick={() => {
                                            const svg = qr.current?.querySelector("svg")?.outerHTML;
                                            if (svg) printQr(svg, props.venueName, t("menuLink.scan"));
                                        }}
                                    >
                                        <Printer aria-hidden /> {t("menuLink.print")}
                                    </Button>
                                </div>
                                {confirming ? (
                                    <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3" role="alert">
                                        <p className="text-sm">{t("menuLink.changeConfirm")}</p>
                                        <div className="flex min-w-0 flex-wrap gap-2">
                                            <Button type="button" variant="danger" className={TOUCH} disabled={pending} onClick={change}>
                                                <RefreshCw aria-hidden /> {t("menuLink.change")}
                                            </Button>
                                            <Button type="button" variant="ghost" className={TOUCH} onClick={() => setConfirming(false)}>
                                                {t("actions.cancel")}
                                            </Button>
                                        </div>
                                    </div>
                                ) : (
                                    <Button type="button" variant="ghost" className={`self-start ${TOUCH}`} onClick={() => setConfirming(true)}>
                                        <RefreshCw aria-hidden /> {t("menuLink.change")}
                                    </Button>
                                )}
                            </div>
                        </div>
                    ) : null}
                </>
            )}
        </fieldset>
    );
}
