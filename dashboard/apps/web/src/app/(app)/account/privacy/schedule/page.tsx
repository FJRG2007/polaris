/**
 * Status schedule (/account/privacy/schedule): the part of the week this account
 * already knows about.
 *
 * Under privacy rather than beside the other preferences, and that is where it
 * belongs: "nobody sees me between midnight and nine" is a rule about who can
 * see what, written in hours instead of in names. The picker on your own face
 * still answers "what am I right now"; this answers the half of the question
 * that repeats.
 */

import { cn, settingType } from "@polaris/ui";
import { getTranslations } from "@/lib/i18n/request";
import { requireUser } from "@/lib/session";
import { ScheduleView } from "./schedule-view";
import { AutoStatusCard } from "./auto-status-card";
import { scheduleSettingsOf } from "@/lib/presence-schedule-service";
import { autoPresenceCalendarsOf, autoPresenceSettingsOf } from "@/lib/presence-auto-service";

export const dynamic = "force-dynamic";

export default async function StatusSchedulePage() {
    const session = await requireUser();
    const t = await getTranslations("accountPrivacy");
    const [settings, automatic, calendars] = await Promise.all([
        scheduleSettingsOf(session.id),
        autoPresenceSettingsOf(session.id),
        autoPresenceCalendarsOf(session.id)
    ]);

    return (
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                    {t("schedule.page.title")}
                </h1>
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t("schedule.page.intro")}
                </p>
            </div>
            <ScheduleView
                schedules={settings.schedules}
                timeZone={settings.timeZone}
                pinned={settings.pinned}
            />
            <AutoStatusCard initial={automatic} calendars={calendars} isAdmin={session.isAdmin} />
        </div>
    );
}
