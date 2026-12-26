/**
 * Ready-made filters, offered beside "New filter". Each is an ordinary
 * definition the editor opens like any other: nothing is saved until Save, and
 * every word can be changed first. Pure, so the tests walk it.
 *
 * Trash rather than delete wherever a template throws mail away: a filter that
 * caught one message it should not have is a message somebody can still find.
 */

import * as core from "@polaris/core";

export const FILTER_TEMPLATES = ["legal-updates", "mailing-lists", "auto-replies", "failed-ci"] as const;
export type FilterTemplate = (typeof FILTER_TEMPLATES)[number];

/** One condition on the subject, its first word as the value and the rest as alternatives. */
function subjectHas(words: readonly string[]): core.MailFilterCondition {
    const [first, ...rest] = words.slice(0, core.MAIL_FILTER_LIMITS.alternatives + 1);
    return {
        id: core.automationNodeId(),
        kind: "subject",
        operator: "contains",
        value: first ?? "",
        ...(rest.length > 0 ? { alternatives: rest } : {})
    };
}

function definition(
    groups: readonly Omit<core.MailFilterGroup, "id">[],
    actions: readonly core.MailRuleAction[]
): core.MailFilterDefinition {
    return {
        triggers: [{ id: core.automationNodeId(), kind: "arrival" }],
        conditions: {
            match: "all",
            groups: groups.map((group) => ({ ...group, id: core.automationNodeId() }))
        },
        actions: actions.map((action) => ({ ...action, id: core.automationNodeId() }))
    };
}

/** The notices companies send because a law says so: a new privacy policy, changed terms. */
const LEGAL_EN = [
    "privacy policy",
    "privacy notice",
    "terms of service",
    "terms of use",
    "terms and conditions",
    "user agreement",
    "cookie policy",
    "updating our terms",
    "updates to our terms",
    "changes to our terms"
];
const LEGAL_ES = [
    "política de privacidad",
    "aviso de privacidad",
    "términos de servicio",
    "términos de uso",
    "términos y condiciones",
    "condiciones de uso",
    "condiciones generales",
    "política de cookies",
    "actualización de nuestros términos",
    "cambios en nuestros términos"
];

export function templateDefinition(template: FilterTemplate): core.MailFilterDefinition {
    switch (template) {
        case "legal-updates":
            return definition(
                [{ match: "any", items: [subjectHas(LEGAL_EN), subjectHas(LEGAL_ES)] }],
                [{ kind: "trash" }]
            );
        case "mailing-lists":
            return definition(
                [{ match: "all", items: [{ id: core.automationNodeId(), kind: "list", operator: "exists", value: "" }] }],
                [{ kind: "archive" }]
            );
        case "auto-replies":
            // RFC 3834: an automatic answer says so in Auto-Submitted.
            return definition(
                [
                    {
                        match: "all",
                        items: [
                            {
                                id: core.automationNodeId(),
                                kind: "header",
                                header: "auto-submitted",
                                operator: "starts-with",
                                value: "auto-replied"
                            }
                        ]
                    }
                ],
                [{ kind: "read" }, { kind: "archive" }]
            );
        case "failed-ci":
            return definition(
                [
                    {
                        match: "all",
                        items: [
                            {
                                id: core.automationNodeId(),
                                kind: "from",
                                operator: "contains",
                                value: "notifications@github.com",
                                part: "address"
                            },
                            subjectHas(["run failed"])
                        ]
                    }
                ],
                [{ kind: "trash" }]
            );
    }
}
