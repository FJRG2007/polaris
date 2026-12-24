/**
 * Where the link an invitation gives lands (/drive/invite/<id>).
 *
 * The link carries no authority. Opening it signed in is what accepts it, and
 * only this invitation: nothing else claims one, so the sender learns which
 * account holds an address only from its owner coming here. The pending share
 * becomes a real one only when this account holds the invited address as a
 * verified one, and the page says plainly where that left things, without ever
 * telling a stranger anything but a masked address.
 */

import Link from "next/link";
import { redirect } from "next/navigation";
import { Button, Card, CardBody } from "@polaris/ui";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import type { NamespaceKey } from "@/lib/i18n/types";
import { claimDriveInvite, inviteLanding, type InviteLandingState } from "@/lib/drive-invites";

export const dynamic = "force-dynamic";

const MESSAGES = {
    lapsed: "invite.lapsed",
    unverified: "invite.unverified",
    blocked: "invite.blocked",
    failed: "invite.failed",
    otherAddress: "invite.otherAddress"
} as const satisfies Record<Exclude<InviteLandingState, "claimed">, NamespaceKey<"drive">>;

export default async function DriveInvitePage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const t = await getTranslations("drive");
    const user = await requirePermission("drive.read");

    const claim = await claimDriveInvite(user.id, id);
    const landing = await inviteLanding(id, user.id, claim);

    // Claimed, whether just now or before: it is in the shared list.
    if (landing?.state === "claimed") redirect("/drive/shared");

    const message = landing
        ? t(MESSAGES[landing.state], { email: landing.maskedEmail })
        : t("invite.gone");
    const addresses = landing?.state === "unverified" || landing?.state === "otherAddress";

    return (
        <div className="mx-auto flex max-w-xl flex-col gap-4">
            {/* enigma:allow-arbitrary-text-size - the page title size every screen here uses */}
            <h1 className="text-[1.0625rem] font-semibold tracking-tight">{t("invite.title")}</h1>
            <Card>
                <CardBody className="flex flex-col gap-3 text-sm">
                    <p>{message}</p>
                    {addresses && (
                        <Button asChild size="sm" className="w-fit">
                            <Link href="/account/details">{t("invite.toAddresses")}</Link>
                        </Button>
                    )}
                    {landing?.state === "failed" && (
                        <Button asChild size="sm" className="w-fit">
                            <a href={`/drive/invite/${id}`}>{t("invite.retry")}</a>
                        </Button>
                    )}
                    <Link href="/drive/shared" className="w-fit text-primary hover:underline">
                        {t("invite.toShared")}
                    </Link>
                </CardBody>
            </Card>
        </div>
    );
}
