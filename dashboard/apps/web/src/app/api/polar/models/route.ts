/**
 * GET /api/polar/models - what Polar's picker offers this person: providers
 * they can spend a key on, the catalog's models for each, and who pays -
 * plus the title of every tool Polar may use for them, for its cards, and
 * whether they can dictate and talk to it.
 */

import { NextResponse } from "next/server";
import { polarAccessFor, polarCaller } from "@/lib/polar/access";
import { polarTools } from "@/lib/polar/tools";
import { polarConnectorTools } from "@/lib/polar/connectors/tools";
import { polarCatalogue } from "@/lib/polar/models";
import { planProblemsFor } from "@/lib/polar/source-problems-read";
import { getTranslations } from "@/lib/i18n/request";
import { polarVoiceAvailability } from "@/lib/polar/voice";
import { polarRouting } from "@/lib/polar/router/store";
import { routeAliasList } from "@/lib/polar/routing";
import { fusionPickerProvider } from "@/lib/polar/quality/fusion-picker";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const access = await polarAccessFor(user.id);
    const t = await getTranslations("polar");
    const [providers, toolset, connectorSet, voice, routing, problems] = await Promise.all([
        polarCatalogue(
            user.id,
            access,
            {
                name: t("claudeSubscription.label"),
                note: t("claudeSubscription.note"),
                local: t("localModels.label"),
                servers: t("serverModels.label"),
                plan: t("chatgptPlan.label"),
                planNote: t("chatgptPlan.note"),
                groups: t("modelGroups.title")
            },
            { waitForWindows: true }
        ),
        polarTools(user),
        polarConnectorTools(user, access),
        polarVoiceAvailability(user.id, access),
        polarRouting(user.id),
        // A connected source that listed nothing says why, instead of vanishing.
        planProblemsFor(user.id)
    ]);
    // Whether the deployment's keys are this person's to spend, so a picker with
    // nothing in it can say their own key is the way in rather than "ask".
    // Fusion, after the providers it draws its panel from (`quality/fusion-picker.ts`).
    const fusion = await fusionPickerProvider(user.id, providers, {
        name: t("gatewayQuality.fusion.pickerName"),
        note: t("gatewayQuality.fusion.pickerNote"),
        preset: (name) => t("gatewayQuality.fusion.pickerPreset", { name })
    }).catch(() => null);
    return NextResponse.json({
        providers: fusion ? [...providers, fusion] : providers,
        problems,
        // The routing aliases the picker offers under Automatic (`routing.ts`).
        routes: routeAliasList(routing).filter((alias) => alias.kind !== "active"),
        tools: { ...toolset.described, ...connectorSet.described },
        connectors: access.connectors,
        isAdmin: user.isAdmin,
        voice,
        spendsDeployment: access.spend,
        web: access.web
    });
}
