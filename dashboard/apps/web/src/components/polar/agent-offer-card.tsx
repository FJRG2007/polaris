"use client";

/** An agent Polar proposes: nothing exists until the person creates it. */

import Link from "next/link";
import { useState } from "react";
import * as ui from "@polaris/ui";
import { Bot } from "lucide-react";
import type { AgentOffer } from "@/lib/polar/agent-offer";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { NewAgentDialog } from "@/components/polar/agents-bench/new-agent-dialog";

export function AgentOfferCard({ offer }: { offer: AgentOffer }) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const [created, setCreated] = useState<string | null>(null);
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border p-3">
            <Bot className="size-4 shrink-0 text-primary" aria-hidden />
            <div className="min-w-0 flex-1 basis-40">
                <p className="truncate text-sm font-medium" title={offer.name}>
                    {offer.name}
                </p>
                <p className="break-words text-xs text-muted-foreground">{offer.description}</p>
            </div>
            {created ? (
                <ui.Button asChild size="sm" variant="outline">
                    <Link href={`/polar?agentPage=${encodeURIComponent(created)}`}>
                        {t("alwaysOn.offer.open")}
                    </Link>
                </ui.Button>
            ) : (
                <ui.Button size="sm" onClick={() => setOpen(true)}>
                    {t("alwaysOn.offer.review")}
                </ui.Button>
            )}
            {open ? (
                <NewAgentDialog
                    open
                    onOpenChange={setOpen}
                    initial={offer}
                    onCreated={(id) => setCreated(id)}
                />
            ) : null}
        </div>
    );
}
