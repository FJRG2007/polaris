/**
 * Polar's model marketplace for the whole deployment
 * (/admin/apps/polar/settings/marketplace): the catalog, and the models added
 * for everybody here. A person's own models, and an organization's, are added
 * under Polar > Settings > Model marketplace.
 */

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { cn, settingType } from "@polaris/ui";
import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";
import { appSettingsPath } from "@/lib/apps/app-settings";
import { MarketSection } from "@/components/polar/model-market";
import {
    connectHuggingFaceAction,
    huggingFaceStatusAction,
    refreshBedrockAction,
    refreshMarketAction
} from "./actions";

/** Drawn by the settings screen page, which has already checked for an administrator. */
export async function PolarMarketplaceScreen() {
    const marketplace = await getTranslations("marketplace");
    return (
        <Messages namespaces={["modelMarket", "polar"]}>
            <div className="flex w-full min-w-0 flex-col gap-4">
                <Link
                    data-swipe-back
                    href={appSettingsPath("polar")}
                    className={cn(
                        settingType.body,
                        "text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1"
                    )}
                >
                    <ArrowLeft className="size-4" />
                    {marketplace("detail.settings")}
                </Link>
                <MarketSection
                    scopes="instance"
                    admin={{
                        refresh: refreshMarketAction,
                        loadBedrock: refreshBedrockAction,
                        huggingFaceStatus: huggingFaceStatusAction,
                        connectHuggingFace: connectHuggingFaceAction
                    }}
                />
            </div>
        </Messages>
    );
}
