/**
 * Where the link an invitation gives lands (/drive/invite/<id>).
 *
 * The link carries no authority. Opening it signed in runs the same claim a
 * sign-in does - the pending share becomes a real one only when this account
 * holds the invited address as a verified one - and then says plainly where that
 * left things, without ever telling a stranger anything but a masked address.
 */

import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, CardBody } from "@polaris/ui";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { claimDriveInvites, inviteLanding } from "@/lib/drive-invites";

export const dynamic = "force-dynamic";

export default async function DriveInvitePage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const t = await getTranslations("drive");
    const user = await requirePermission("drive.read");

    await claimDriveInvites(user.id);
    const landing = await inviteLanding(id);

    // Claimed, whether just now or before: it is in the shared list.
    if (landing?.state === "claimed") redirect("/drive/shared");

    const message = !landing
        ? t("invite.gone")
        : landing.state === "lapsed"
          ? t("invite.lapsed")
          : t("invite.wrongAddress", { email: landing.maskedEmail });

    return (
        <div className="mx-auto flex max-w-xl flex-col gap-4">
            {/* enigma:allow-arbitrary-text-size - the page title size every screen here uses */}
            <h1 className="text-[1.0625rem] font-semibold tracking-tight">{t("invite.title")}</h1>
            <Card>
                <CardBody className="flex flex-col gap-3 text-sm">
                    <p>{message}</p>
                    <Link href="/drive/shared" className="w-fit text-primary hover:underline">
                        {t("invite.toShared")}
                    </Link>
                </CardBody>
            </Card>
        </div>
    );
}
