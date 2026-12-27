/**
 * An automation's old address, and where a new one starts.
 *
 * `/places/devices/automations/new` starts a new one in the central editor, from a template when
 * the address names one (`?template=autoOff&device=<id>`), at the place it
 * names (`&place=<id>`) or else the one being looked at. Any other id is an
 * automation that lives in the central editor now: this sends the reader there
 * (its runs, for `?tab=runs`), so a saved link or a notification still lands.
 * One that could not be moved yet is listed on the automations screen.
 */

import { redirect } from "next/navigation";
import { mayAt } from "../../../../../lib/limit";
import { placesT } from "../../../../../lib/i18n";
import { movedTo } from "../../../../../lib/automation-move";
import { TEMPLATES } from "../../../../../lib/automation-kinds";
import { requireHomeUser } from "../../../../../lib/access";
import { AutomationStarter } from "../../../../../screens/automations/automation-starter";

export const dynamic = "force-dynamic";

function one(value: string | string[] | undefined): string | null {
    const found = Array.isArray(value) ? value[0] : value;
    return found && found.length <= 64 ? found : null;
}

export default async function AutomationPage({
    params,
    searchParams
}: {
    params: Promise<Record<string, string | string[]>>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const t = await placesT();
    const { user, canManage } = await requireHomeUser("home.read");
    const { id } = await params;
    // "new" and a template name none yet; the editor checks the place it opens on.
    if (typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)) {
        if (!(await mayAt(user.id, "view", { automation: id }))) redirect("/places/devices/automations");
    }
    const query = await searchParams;
    const raw = one(id);
    const automationId = raw === "new" ? null : raw;
    const template = one(query.template);
    // Moved to the central engine: its screen is there now, under its new id.
    const moved = automationId ? await movedTo(automationId).catch(() => null) : null;
    if (moved)
        redirect(
            one(query.tab) === "runs"
                ? `/automations/runs?automation=${moved}`
                : `/automations/${moved}`
        );
    // Not moved yet: it is listed there, with what can be done to it.
    if (automationId) redirect("/places/devices/automations");
    // Somebody who cannot write automations has nothing to start here.
    if (!automationId && !canManage) redirect("/places/devices/automations");

    return (
        <div className="mx-auto flex w-full max-w-[96rem] flex-col gap-4">
            <h1 className="sr-only">{t("pages.automations.title")}</h1>
            <AutomationStarter
                template={
                    template && (TEMPLATES as readonly string[]).includes(template)
                        ? template
                        : null
                }
                deviceId={one(query.device)}
                cameraId={one(query.camera)}
                placeId={one(query.place)}
            />
        </div>
    );
}
