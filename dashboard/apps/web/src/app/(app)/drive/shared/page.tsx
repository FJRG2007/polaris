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

import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { SharedItemsView } from "./shared-items-view";
import { listSharedByMe, listSharedWithMe } from "@/lib/drive-sharing";
import { claimDriveInvites } from "@/lib/drive-invites";

export const dynamic = "force-dynamic";

export default async function DriveSharedPage({
    searchParams
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { org } = await searchParams;
    // From an organization's own shelf: only what was shared with that one.
    const forOrg = typeof org === "string" && /^[0-9a-f-]{36}$/i.test(org) ? org : null;
    const t = await getTranslations("drive");
    const user = await requirePermission("drive.read");
    // An invitation to an address this account has since proved becomes a share
    // before the list is read, so it is there the first time they look.
    await claimDriveInvites(user.id).catch(() => undefined);
    // Both are database reads against rows this instance owns - no storage is
    // touched - so the page can render with its answer rather than a skeleton.
    const [withMe, byMe] = await Promise.all([listSharedWithMe(user.id), listSharedByMe(user.id)]);

    return (
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                    {t("pages.shared.title")}
                </h1>
                <p className="text-sm text-muted-foreground">{t("pages.shared.description")}</p>
            </div>
            <SharedItemsView
                withMe={forOrg ? withMe.filter((item) => item.via?.id === forOrg) : withMe}
                byMe={forOrg ? [] : byMe}
            />
        </div>
    );
}
