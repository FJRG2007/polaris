/**
 * Notes (/notes): what somebody writes down, on their own or with their team.
 *
 * An app of its own rather than a screen under the account, because that is what
 * it is used as. The account is where you go to change something about yourself
 * and leave; notes are somewhere you sit and work, next to Tasks, and a place
 * you open twenty times a day does not belong behind a settings menu.
 *
 * Every shelf is read here, in one pass, because the sidebar shows all of them
 * at once and a note on one can be moved onto another. What "all of them" means
 * is `shelfSpaceIds` - authorization narrowed to the workspace the reader has
 * open - and the note named in the address is resolved through the full
 * authorization instead, so a pasted link always opens whatever shelf is
 * selected.
 */

import * as access from "@/lib/notes/access";
import { getTranslations } from "@/lib/i18n/request";
import { requirePermission } from "@/lib/session";
import { NewNoteButton, NotesView } from "./notes-view";
import { listShelves } from "@/lib/notes/shelf-service";
import { openable } from "@/lib/notes/open-note";
import { listTemplates } from "@/lib/notes/template-service";
import { listNotes } from "@/lib/notes/note-service";

export const dynamic = "force-dynamic";

export default async function NotesPage({
    searchParams
}: {
    searchParams: Promise<{ note?: string }>;
}) {
    const t = await getTranslations("notes");
    const user = await requirePermission("notes.use");
    const actor: access.NoteActor = { id: user.id, isAdmin: user.isAdmin };
    const wanted = (await searchParams).note ?? null;

    const spaceIds = await access.shelfSpaceIds(actor);
    const limited = Boolean(await access.notesLimit(actor));
    const [shelves, note, templates] = await Promise.all([
        listShelves(actor, spaceIds),
        wanted ? openable(actor, wanted) : Promise.resolve(null),
        listTemplates(actor, spaceIds)
    ]);

    const withNotes = await Promise.all(
        shelves.map(async (shelf) => ({
            ...shelf,
            notes: await listNotes({ userId: user.id, spaceId: shelf.space?.id ?? null }),
            templates: templates.filter((template) => template.spaceId === (shelf.space?.id ?? null))
        }))
    );

    return (
        <div className="flex w-full flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                    <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                        {t("archive.notesTitle")}
                    </h1>
                    <p className="text-sm text-muted-foreground">{t("archive.notesDescription")}</p>
                </div>
                <NewNoteButton />
            </div>
            <NotesView
                limited={limited}
                shelves={withNotes}
                note={note?.view ?? null}
                shared={note?.shared ?? null}
                backlinks={note?.backlinks ?? []}
            />
        </div>
    );
}
