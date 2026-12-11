/**
 * Badges (/account/badges): which ones the profile shows, in what order, and to
 * whom. Only the header is drawn here; the badges load after the first paint.
 */

import { cn, settingType } from "@polaris/ui";
import { requireUser } from "@/lib/session";
import { BadgesSettings } from "./badges-settings";
import { MyNameTag } from "./my-name-tag";
import { getTranslations } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

export default async function BadgesPage() {
    const [user, t] = await Promise.all([requireUser(), getTranslations("badges")]);
    return (
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">{t("title")}</h1>
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t("settings.intro")}
                </p>
            </div>
            <MyNameTag />
            <BadgesSettings userId={user.id} />
        </div>
    );
}
