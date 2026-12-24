"use client";

/**
 * The invitations waiting for this account, above what is already shared.
 *
 * Only a list: opening one is what accepts it, so the sender learns which
 * account holds an address from its owner saying yes, never from a visit here.
 */

import Link from "next/link";
import { Button, Card, CardBody } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { OpenInvite } from "@/lib/drive-invites";

export function OpenInvites({ invites }: { invites: OpenInvite[] }) {
    const t = useTranslations("drive");
    if (invites.length === 0) return null;
    return (
        <section className="flex flex-col gap-2" aria-label={t("pages.shared.invitations.title")}>
            <h2 className="text-sm font-medium">{t("pages.shared.invitations.title")}</h2>
            {invites.map((invite) => (
                <Card key={invite.id}>
                    <CardBody className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                            <p className="truncate text-sm font-medium" title={invite.name}>
                                {invite.name}
                            </p>
                            {invite.sender && (
                                <p className="truncate text-xs text-muted-foreground">
                                    {t("pages.shared.invitations.from", { sender: invite.sender })}
                                </p>
                            )}
                        </div>
                        <Button asChild size="sm" className="shrink-0">
                            <Link href={`/drive/invite/${encodeURIComponent(invite.id)}`}>
                                {t("pages.shared.invitations.open")}
                            </Link>
                        </Button>
                    </CardBody>
                </Card>
            ))}
        </section>
    );
}
