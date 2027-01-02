/**
 * The connections a person may give an app: each stored key or signed-in
 * account they own or are granted, and each source with no key, with the
 * models it serves. And the check that an app's rules name only those.
 *
 * Server-only.
 */

import { polarCatalogue } from "@/lib/polar/models";
import {
    isChatgptPlanProvider,
    isClaudePlanProvider,
    planAccountOf
} from "@/lib/polar/chatgpt-plan/accounts";
import { polarAccessFor, polarCredentialsFor } from "@/lib/polar/access";
import {
    connectionId,
    type AppConnectionChoice,
    type AppRules
} from "@/lib/polar/gateway/app-rules";

export async function appConnectionChoices(
    userId: string,
    /** The organization the app is on the shelf of; null for the person's own. */
    orgId: string | null = null
): Promise<AppConnectionChoice[]> {
    const access = { ...(await polarAccessFor(userId)), actingOrg: orgId };
    const catalogue = await polarCatalogue(userId, access);
    const perProvider = await Promise.all(
        catalogue.map(async (entry): Promise<AppConnectionChoice[]> => {
            const models = entry.models.map((model) => ({ id: model.model, name: model.name }));
            const account = planAccountOf(entry.provider);
            const keys = account
                ? []
                : await polarCredentialsFor(userId, entry.provider, null, access);
            const named = keys.flatMap((key) =>
                key.keyId
                    ? [
                          {
                              provider: entry.provider,
                              keyId: key.keyId,
                              label: key.keyName ? `${entry.name} - ${key.keyName}` : entry.name,
                              models
                          }
                      ]
                    : []
            );
            if (named.length > 0) return named;
            const plan = isChatgptPlanProvider(entry.provider)
                ? ("chatgpt" as const)
                : isClaudePlanProvider(entry.provider)
                  ? ("claude" as const)
                  : null;
            return [
                {
                    provider: entry.provider,
                    keyId: account,
                    label: entry.name,
                    models,
                    ...(plan ? { plan } : {})
                }
            ];
        })
    );
    return perProvider.flat();
}

/** Whether every connection and alias target is one of the choices. */
export function rulesWithin(rules: AppRules, choices: readonly AppConnectionChoice[]): boolean {
    const byId = new Map(choices.map((choice) => [connectionId(choice), choice]));
    const known = (entry: { provider: string; keyId: string | null }) =>
        byId.get(connectionId(entry))?.provider === entry.provider;
    const listed =
        rules.access === "all" ||
        rules.connections.every(
            (entry) =>
                known(entry) &&
                (entry.models ?? []).every((model) =>
                    byId.get(connectionId(entry))!.models.some((option) => option.id === model)
                )
        );
    return (
        listed &&
        rules.aliases.every((alias) =>
            alias.targets.every((target) =>
                choices.some(
                    (choice) =>
                        choice.provider === target.provider &&
                        (target.keyId === null || choice.keyId === target.keyId)
                )
            )
        )
    );
}
