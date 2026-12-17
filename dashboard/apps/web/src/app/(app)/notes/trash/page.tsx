/**
 * The trash (/notes/trash).
 *
 * A deleted note waits here for `TRASH_DAYS` before it is gone, so a delete is
 * never the end of somebody's writing by accident. Opening it is also what
 * empties what has waited long enough: there is no job of its own for that.
 */

import { TrashView } from "./trash-view";
import * as access from "@/lib/notes/access";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { expireTrash } from "@/lib/notes/trash-service";
import { listTrashedNotes, TRASH_DAYS } from "@/lib/notes/note-service";

export const dynamic = "force-dynamic";

export default async function NotesTrashPage() {
    const t = await getTranslations("notes");
    const user = await requirePermission("notes.use");
    const actor = { id: user.id, isAdmin: user.isAdmin };
    const spaceIds = await access.shelfSpaceIds(actor);
    await expireTrash(actor, spaceIds);
    const notes = await listTrashedNotes(user.id, spaceIds);

    return (
        <div className="flex w-full flex-col gap-4">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">{t("trash.title")}</h1>
                <p className="text-sm text-muted-foreground">{t("trash.description", { days: TRASH_DAYS })}</p>
            </div>
            <TrashView notes={notes} />
        </div>
    );
}
