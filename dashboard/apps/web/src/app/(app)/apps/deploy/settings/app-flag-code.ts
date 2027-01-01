/**
 * The lines that read a feature flag, ready to paste. On a server the address and
 * the key are already in the variables every service is deployed with; in a page
 * they have to be written, and the key is the one made to be seen.
 */

const NODE = `// npm install @openfeature/server-sdk @openfeature/ofrep-provider
import { OpenFeature } from "@openfeature/server-sdk";
import { OFREPProvider } from "@openfeature/ofrep-provider";

await OpenFeature.setProviderAndWait(
    new OFREPProvider({ baseUrl: process.env.OFREP_ENDPOINT })
);
const flags = OpenFeature.getClient();

const on = await flags.getBooleanValue("new-checkout", false, {
    targetingKey: user.id,
    plan: user.plan
});
`;

const PYTHON = `# pip install openfeature-sdk openfeature-provider-ofrep
import os
from openfeature import api
from openfeature.contrib.provider.ofrep import OFREPProvider
from openfeature.evaluation_context import EvaluationContext

name, key = os.environ["OFREP_HEADERS"].split("=", 1)
api.set_provider(
    OFREPProvider(os.environ["OFREP_ENDPOINT"], headers_factory=lambda: {name: key})
)
flags = api.get_client()

on = flags.get_boolean_value(
    "new-checkout", False, EvaluationContext(user.id, {"plan": user.plan})
)
`;

export function settingsCode(
    language: "node" | "python" | "browser",
    connection: { endpoint: string; clientKey: string }
): string {
    if (language === "node") return NODE;
    if (language === "python") return PYTHON;
    return `// npm install @openfeature/web-sdk @openfeature/ofrep-web-provider
import { OpenFeature } from "@openfeature/web-sdk";
import { OFREPWebProvider } from "@openfeature/ofrep-web-provider";

await OpenFeature.setContext({ targetingKey: user.id, plan: user.plan });
await OpenFeature.setProviderAndWait(
    new OFREPWebProvider({
        baseUrl: ${JSON.stringify(connection.endpoint)},
        headers: { "X-API-Key": ${JSON.stringify(connection.clientKey)} },
        pollInterval: 60_000
    })
);

const on = OpenFeature.getClient().getBooleanValue("new-checkout", false);
`;
}
