"use client";

/**
 * Offers other people made to this account: something they own, handed over if
 * accepted. Read in the browser after the page paints, so a person with none
 * sees nothing and never waits; a day later the offer is gone on its own.
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, useToast } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { acceptOfferAction, declineOfferAction, listOffersAction, type OfferView } from "@/app/(app)/transfer-actions";

export function IncomingTransfers() {
    const t = useTranslations("ownership");
    const toast = useToast();
    const router = useRouter();
    const [offers, setOffers] = useState<OfferView[]>([]);
    const [busy, setBusy] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        listOffersAction().then((found) => live && setOffers(found));
        return () => {
            live = false;
        };
    }, []);

    async function answer(offer: OfferView, accept: boolean) {
        setBusy(offer.id);
        const done = accept ? await acceptOfferAction({ id: offer.id }) : await declineOfferAction({ id: offer.id });
        setBusy(null);
        if ("error" in done) {
            toast.show({ title: done.error });
            if (done.code === "expired" || done.code === "notFound") setOffers((rest) => rest.filter((one) => one.id !== offer.id));
            return;
        }
        setOffers((rest) => rest.filter((one) => one.id !== offer.id));
        toast.show({ title: accept ? t("offers.accepted") : t("offers.declined") });
        router.refresh();
    }

    if (offers.length === 0) return null;
    return (
        <Card className="flex flex-col gap-3 p-4">
            <h2 className="text-sm font-semibold">{t("offers.title")}</h2>
            <ul className="flex flex-col gap-3">
                {offers.map((offer) => (
                    <li key={offer.id} className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1 basis-64">
                            <p className="break-words text-sm">{t("offers.line", { from: offer.from, name: offer.name })}</p>
                            <p className="text-xs text-muted-foreground">{t("offers.expires", { when: new Date(offer.expiresAt).toLocaleString() })}</p>
                        </div>
                        <div className="flex shrink-0 gap-2">
                            <Button size="sm" variant="outline" disabled={busy === offer.id} onClick={() => answer(offer, false)}>
                                {t("offers.decline")}
                            </Button>
                            <Button size="sm" disabled={busy === offer.id} onClick={() => answer(offer, true)}>
                                {t("offers.accept")}
                            </Button>
                        </div>
                    </li>
                ))}
            </ul>
        </Card>
    );
}
