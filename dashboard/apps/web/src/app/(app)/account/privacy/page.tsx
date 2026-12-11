/**
 * Privacy (/account/privacy): what this account shows, and to whom.
 *
 * The choices that only change Chat - the disappearing timer, the view-once
 * watermark, link previews and which pictures load on their own - are on Chat's
 * own settings (/chat/settings), where somebody looking for them looks.
 */

import Link from "next/link";
import * as core from "@polaris/core";
import { CalendarClock, Gamepad2, ListChecks } from "lucide-react";
import { listBlocked } from "@/lib/blocks";
import { Button, Card, CardBody, cn, settingType } from "@polaris/ui";
import { requireUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { PrivacyView } from "./privacy-view";
import { BlockedCard } from "./blocked-card";
import { listsFor, namePeople, privacyFor, privacyLocks } from "@/lib/privacy-service";

export const dynamic = "force-dynamic";

export default async function PrivacyPage() {
    const session = await requireUser();
    const t = await getTranslations("accountPrivacy");
    const [settings, lists, blocked, locks] = await Promise.all([
        privacyFor(session.id),
        listsFor(session.id),
        listBlocked(session.id),
        privacyLocks()
    ]);
    // Every name any rule needs, in one read: a row draws the people it names,
    // and it holds their ids.
    const people = await namePeople(core.PRIVACY_FIELDS.flatMap((field) => settings[field].people));

    return (
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">{t("page.title")}</h1>
                <p className={cn(settingType.body, "text-muted-foreground")}>{t("page.intro")}</p>
            </div>
            {/* A guided walk through the same settings, step by step. */}
            <Card>
                <CardBody className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3">
                    <ListChecks className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-[14rem] flex-1">
                        <span className={cn("block", settingType.title)}>{t("checkup.title")}</span>
                        <span className={cn("block", settingType.hint)}>
                            {t("checkup.summary")}
                        </span>
                    </span>
                    <Button size="sm" variant="secondary" asChild>
                        <Link href="/account/privacy/checkup">{t("checkup.start")}</Link>
                    </Button>
                </CardBody>
            </Card>
            <PrivacyView settings={settings} lists={lists} people={people} locked={[...locks]} />
            {/* What is shared beside your name has its own page: sources,
                detected games and your own, which outgrew a card here. */}
            <Card>
                <CardBody className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3">
                    <Gamepad2 className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-[14rem] flex-1">
                        <span className={cn("block", settingType.title)}>
                            {t("activity.page.title")}
                        </span>
                        <span className={cn("block", settingType.hint)}>
                            {t("activity.page.summary")}
                        </span>
                    </span>
                    <Button size="sm" variant="secondary" asChild>
                        <Link href="/account/privacy/activity">{t("schedule.open")}</Link>
                    </Button>
                </CardBody>
            </Card>
            {/* The same question by the clock rather than by audience, which is
                why it is on this screen and not beside the display preferences.
                A link rather than the thing itself: it is a list that grows, and
                a screen answering two questions at two lengths reads as one long
                one. */}
            <Card>
                <CardBody className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3">
                    <CalendarClock className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-[14rem] flex-1">
                        <span className={cn("block", settingType.title)}>
                            {t("schedule.page.title")}
                        </span>
                        <span className={cn("block", settingType.hint)}>
                            {t("schedule.summary")}
                        </span>
                    </span>
                    <Button size="sm" variant="secondary" asChild>
                        <Link href="/account/privacy/schedule">{t("schedule.open")}</Link>
                    </Button>
                </CardBody>
            </Card>
            <BlockedCard people={blocked} />
        </div>
    );
}
