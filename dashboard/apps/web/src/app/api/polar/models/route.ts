/**
 * GET /api/polar/models - what Polar's picker offers this person: providers
 * they can spend a key on, the catalogue's models for each, and who pays -
 * plus the title of every tool Polar may use for them, for its cards, and
 * whether they can dictate and talk to it.
 */

import { NextResponse } from "next/server";
import { polarAccessFor, polarCaller } from "@/lib/polar/access";
import { polarTools } from "@/lib/polar/tools";
import { polarConnectorTools } from "@/lib/polar/connectors/tools";
import { polarModelOptions, withSubscription } from "@/lib/polar/models";
import { getTranslations } from "@/lib/i18n/request";
import { polarVoiceAvailability } from "@/lib/polar/voice";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const access = await polarAccessFor(user.id);
    const t = await getTranslations("polar");
    const [providers, toolset, connectorSet, voice] = await Promise.all([
        polarModelOptions(user.id, access, { waitForWindows: true }).then((listed) =>
            withSubscription(user.id, listed, {
                name: t("claudeSubscription.label"),
                note: t("claudeSubscription.note"),
                local: t("localModels.label"),
                servers: t("serverModels.label")
            }, access)
        ),
        polarTools(user),
        polarConnectorTools(user, access),
        polarVoiceAvailability(user.id, access)
    ]);
    // Whether the deployment's keys are this person's to spend, so a picker with
    // nothing in it can say their own key is the way in rather than "ask".
    return NextResponse.json({
        providers,
        tools: { ...toolset.described, ...connectorSet.described },
        connectors: access.connectors,
        isAdmin: user.isAdmin,
        voice,
        spendsDeployment: access.spend,
        web: access.web
    });
}
