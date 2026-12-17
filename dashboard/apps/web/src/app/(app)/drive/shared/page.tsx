/**
 * "Shared" (/drive/shared): the things other people have given this account, and
 * the things it has given away.
 *
 * Both readings come out of the same access rules Drive has always had; what was
 * missing was anywhere to see them from the side of the person they concern. A
 * folder somebody shares with you is otherwise indistinguishable from a storage
 * that happens to be in your list, and something you shared last month is
 * invisible until you go and look at the rules on the storage it lives on.
 */

import Link from "next/link";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { SharedItemsView } from "./shared-items-view";
import { listSharedByMe, listSharedWithMe } from "@/lib/drive-sharing";
import { listOpenInvites } from "@/lib/drive-invites";
import { GONE_KEYS } from "../gone-names";
import { OpenInvites } from "./open-invites";

export const dynamic = "force-dynamic";

export default async function DriveSharedPage({
    searchParams
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { org: asked } = await searchParams;
    // From an organization's own shelf: only what was shared with that one, or the
    // whole list when nothing was.
    const forOrg = typeof asked === "string" && /^[0-9a-f-]{36}$/i.test(asked) ? asked : null;
    const t = await getTranslations("drive");
    const user = await requirePermission("drive.read");
    // Both are database reads against rows this instance owns - no storage is
    // touched - so the page can render with its answer rather than a skeleton.
    // The invitations are only listed: opening one is what accepts it.
    const [withMe, byMe, invites] = await Promise.all([
        listSharedWithMe(user.id),
        listSharedByMe(user.id),
        forOrg ? [] : listOpenInvites(user.id).catch(() => [])
    ]);

    const throughOrg = forOrg ? withMe.filter((item) => item.via?.id === forOrg) : [];
    const org = throughOrg[0]?.via ?? null;

    return (
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                    {org
                        ? t("explorer.sharedWithOrg", { org: org.name || t(GONE_KEYS.org) })
                        : t("pages.shared.title")}
                </h1>
                {org ? (
                    <Link
                        href="/drive/shared"
                        className="text-sm text-muted-foreground hover:underline"
                    >
                        {t("pages.shared.showAll")}
                    </Link>
                ) : (
                    <p className="text-sm text-muted-foreground">{t("pages.shared.description")}</p>
                )}
            </div>
            <OpenInvites invites={invites} />
            <SharedItemsView
                key={org?.id ?? "all"}
                withMe={org ? throughOrg : withMe}
                byMe={org ? null : byMe}
            />
        </div>
    );
}
