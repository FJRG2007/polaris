"use client";

/** "Publish as a site" under an answer: what to make of it, then the draft. */

import { useState, type ReactNode } from "react";
import { Globe } from "lucide-react";
import { SiteDialog } from "./site-dialog";
import { siteRefusalKey } from "./site-parts";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { MessageAction } from "@/components/polar/elements/message";
import { SITE_REQUEST_MAX, SITE_SOURCE_MAX } from "@/lib/polar/sites/rules";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Textarea,
    useToast
} from "@polaris/ui";

export function PublishSiteAction({
    source,
    children
}: {
    source: string;
    /** Draws its own trigger, given the way to open the question. */
    children?: (ask: () => void) => ReactNode;
}) {
    const t = useTranslations("polar");
    const toast = useToast();
    const [asking, setAsking] = useState(false);
    const [request, setRequest] = useState("");
    const [working, setWorking] = useState(false);
    const [siteId, setSiteId] = useState<string | null>(null);

    const ask = () => {
        setRequest("");
        setAsking(true);
    };

    const make = async () => {
        setWorking(true);
        const response = await fetch("/api/polar/sites", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ source: source.slice(0, SITE_SOURCE_MAX), request })
        }).catch(() => null);
        const answer = (await response?.json().catch(() => null)) as {
            id?: string;
            error?: string;
        } | null;
        setWorking(false);
        if (!response?.ok || !answer?.id) {
            return toast.show({ title: t(siteRefusalKey(answer?.error)) });
        }
        setAsking(false);
        setSiteId(answer.id);
    };

    return (
        <>
            {children ? (
                children(ask)
            ) : (
                <MessageAction label={t("sites.publishAs")} onClick={ask}>
                    <Globe />
                </MessageAction>
            )}
            {asking ? (
                <Dialog open onOpenChange={(open) => (open ? undefined : setAsking(false))}>
                    <DialogContent className="max-w-md">
                        <DialogHeader>
                            <DialogTitle>{t("sites.publishAs")}</DialogTitle>
                            <DialogDescription>{t("sites.intro")}</DialogDescription>
                        </DialogHeader>
                        <Textarea
                            rows={3}
                            value={request}
                            maxLength={SITE_REQUEST_MAX}
                            aria-label={t("sites.requestLabel")}
                            placeholder={t("sites.requestPlaceholder")}
                            onChange={(event) => setRequest(event.target.value)}
                        />
                        <DialogFooter>
                            <Button type="button" variant="outline" onClick={() => setAsking(false)}>
                                {t("sites.cancel")}
                            </Button>
                            <Button type="button" disabled={working} onClick={() => void make()}>
                                {t(working ? "sites.writing" : "sites.create")}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            ) : null}
            {siteId ? <SiteDialog id={siteId} onClose={() => setSiteId(null)} /> : null}
        </>
    );
}
