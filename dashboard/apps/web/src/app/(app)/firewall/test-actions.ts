"use server";

/** The rule tester: a made-up request, put to what covers a scope. Reads only. */

import { requirePermission } from "@/lib/session";
import { resolveWafScope } from "@/lib/waf-service";
import { getTranslations } from "@/lib/i18n/request";
import { compiledLists, listsNamed } from "@/lib/waf-lists";
import { asnOf, countryOf, ensureGeoDatabase } from "@/lib/ip-location";
import { traceWaf, type WafTrace, type WafTraceStep } from "@polaris/core";
import { testedAddress, testedHeaders, wafTestSchema, type WafTestInput } from "@/lib/waf-test-schema";

export interface WafTestStep extends WafTraceStep {
    /** The rule that did it, when it is the reader's to see. */
    readonly ruleName?: string;
    /** The rule is a wider scope's, whose rules this reader cannot open. */
    readonly above?: boolean;
}

export interface WafTestResult extends Omit<WafTrace, "steps"> {
    readonly steps: WafTestStep[];
    readonly country: string | null;
    readonly asn: number | null;
}

/** What a browser sends with every page it asks for, unless the request says otherwise. */
const ORDINARY: Readonly<Record<string, string>> = {
    accept: "text/html,application/xhtml+xml,*/*;q=0.8",
    "accept-language": "en-US,en;q=0.9",
    "accept-encoding": "gzip, deflate, br"
};

export async function testWafRequestAction(
    input: WafTestInput
): Promise<{ result?: WafTestResult; error?: string }> {
    const user = await requirePermission("deploy.manage");
    const t = await getTranslations("firewall");
    const parsed = wafTestSchema.safeParse(input);
    if (!parsed.success) return { error: t("tester.failed") };
    const asked = parsed.data;
    if (asked.scopeType === "global" || asked.scopeType === "polaris")
        await requirePermission("system.manage");
    const address = testedAddress(asked.url);
    const headers = testedHeaders(asked.headers);
    if (!address || !headers) return { error: t("tester.failed") };

    try {
        const { waf, own } = await resolveWafScope(user.id, asked.scopeType, asked.scopeId);
        const [saved] = await Promise.all([compiledLists(listsNamed(waf.rules)), ensureGeoDatabase()]);
        const { ip } = asked;
        const country = countryOf(ip);
        const asn = asnOf(ip);
        const header = (name: string) => headers.get(name) ?? ORDINARY[name] ?? null;
        const trace = traceWaf(
            waf,
            {
                ...address,
                ip,
                method: asked.method,
                userAgent: headers.get("user-agent") ?? (asked.userAgent || null),
                accept: header("accept"),
                acceptLanguage: header("accept-language"),
                acceptEncoding: header("accept-encoding"),
                referer: header("referer"),
                header: (name) => (name === "user-agent" ? asked.userAgent || null : header(name)),
                country: () => country,
                asn: () => asn,
                onList: (id) => saved.get(id)?.has(ip) ?? null
            },
            asked.scopeType === "polaris"
        );
        const inherited = waf.rules.length - own;
        const steps = trace.steps.map((step): WafTestStep => {
            if (step.rule === undefined) return step;
            const seen = user.isAdmin || step.rule >= inherited;
            return seen ? { ...step, ruleName: waf.rules[step.rule]?.name } : { ...step, above: true };
        });
        return { result: { ...trace, steps, country, asn } };
    } catch (caught) {
        console.error("polaris: a firewall request could not be tested:", caught);
        return { error: t("tester.failed") };
    }
}
