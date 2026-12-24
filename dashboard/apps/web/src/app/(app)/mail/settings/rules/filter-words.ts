/**
 * A filter in words: what each kind of node is called, how a blank one starts,
 * and each node - and the whole filter - as a sentence.
 *
 * The list reads a filter back as one sentence ("If the subject contains 'PR run
 * failed:', put it in the trash"), the canvas puts one per node, and the editor
 * names its cards with the same words, so all three say the same thing.
 */

import * as core from "@polaris/core";
import type { NamespaceTranslator } from "@/lib/i18n/types";

export type Translator = NamespaceTranslator<"mailSettings">;

/** Every field a condition can look at, in the order the menus offer them. */
export const CONDITION_KINDS: readonly core.MailRuleField[] = [
    "from",
    "to",
    "cc",
    "recipient",
    "reply-to",
    "addressed",
    "subject",
    "body",
    "anywhere",
    "list",
    "header",
    "attachment",
    "attachment-name",
    "attachment-type",
    "size",
    "age",
    "read",
    "starred",
    "spam-score"
];

/** What the "add a condition" menus offer: every field, with the sender's
 *  name, address and domain as entries of their own right after "Sender" - the
 *  three things people filter a sender by, which otherwise hide behind the
 *  condition's "Which part" choice. Written `from:name` and so on. */
export const CONDITION_CHOICES: readonly string[] = CONDITION_KINDS.flatMap((kind) =>
    kind === "from" ? [kind, "from:name", "from:address", "from:domain"] : [kind]
);

function choicePart(choice: string): core.MailAddressPart | undefined {
    const part = choice.startsWith("from:") ? choice.slice(5) : "";
    return core.MAIL_ADDRESS_PARTS.find((one) => one === part);
}

/** A menu entry's name. */
export function choiceText(choice: string, t: Translator): string {
    switch (choicePart(choice)) {
        case "name":
            return t("rules.kinds.fromName");
        case "address":
            return t("rules.kinds.fromAddress");
        case "domain":
            return t("rules.kinds.fromDomain");
        default:
            return conditionKindText(choice as core.MailRuleField, t);
    }
}

/** The condition a menu entry starts: a sender's domain compares whole ("is"),
 *  the other parts start on "contains". */
export function conditionForChoice(choice: string): core.MailFilterCondition {
    const part = choicePart(choice);
    if (!part) return blankCondition(choice as core.MailRuleField);
    return {
        ...blankCondition("from"),
        part,
        ...(part === "domain" ? { operator: "is" as const } : {})
    };
}

/** Under `rules.kinds.<key>`, `rules.fields.<key>` and `rules.kindHints.<key>`:
 *  a catalog key holds no hyphen, and some stored kinds do. */
const KIND_KEYS = {
    from: "from",
    to: "to",
    cc: "cc",
    recipient: "recipient",
    "reply-to": "replyTo",
    addressed: "addressed",
    subject: "subject",
    body: "body",
    anywhere: "anywhere",
    list: "list",
    header: "header",
    attachment: "attachment",
    "attachment-name": "attachmentName",
    "attachment-type": "attachmentType",
    size: "size",
    age: "age",
    read: "read",
    starred: "starred",
    "spam-score": "spamScore"
} as const satisfies Record<core.MailRuleField, string>;

type KindKey = (typeof KIND_KEYS)[core.MailRuleField];

function kindKey(kind: core.MailRuleField): KindKey | undefined {
    return Object.hasOwn(KIND_KEYS, kind) ? KIND_KEYS[kind] : undefined;
}

/** Every step a filter can take, in the order the menus offer them. */
export const STEP_KINDS: readonly core.MailFilterStepKind[] = [
    "move",
    "archive",
    "trash",
    "junk",
    "read",
    "star",
    "label",
    "important",
    "pin",
    "mute",
    "never-spam",
    "forward",
    "stop"
];

/** Under `rules.steps.<key>` and `rules.actions.<key>`. */
const STEP_KEYS = {
    move: "move",
    archive: "archive",
    trash: "trash",
    junk: "junk",
    read: "read",
    star: "star",
    label: "label",
    important: "important",
    pin: "pin",
    mute: "mute",
    "never-spam": "neverSpam",
    forward: "forward",
    stop: "stop"
} as const satisfies Record<core.MailFilterStepKind, string>;

/** Names of the comparisons, under `rules.operators.<key>`. */
const OPERATOR_KEYS = {
    contains: "contains",
    "not-contains": "notContains",
    is: "is",
    "is-not": "isNot",
    "starts-with": "startsWith",
    "ends-with": "endsWith",
    matches: "matches",
    similar: "similar",
    "greater-than": "greaterThan",
    "less-than": "lessThan",
    exists: "exists",
    "not-exists": "notExists"
} as const satisfies Record<core.MailRuleOperator, string>;

export function operatorText(operator: core.MailRuleOperator, t: Translator): string {
    const key = Object.hasOwn(OPERATOR_KEYS, operator) ? OPERATOR_KEYS[operator] : undefined;
    return key ? t(`rules.operators.${key}`) : operator;
}

export function conditionKindText(kind: core.MailRuleField, t: Translator): string {
    const key = kindKey(kind);
    return key ? t(`rules.kinds.${key}`) : kind;
}

/** What a field holds, in a line, for the hint under it. */
export function kindHint(kind: core.MailRuleField, t: Translator): string {
    const key = kindKey(kind);
    return key ? t(`rules.kindHints.${key}`) : "";
}

/** The two answers of a yes-or-no field, as its choices read. */
export function yesNoText(kind: core.MailRuleField, yes: boolean, t: Translator): string {
    switch (kind) {
        case "read":
            return yes ? t("rules.editor.isRead") : t("rules.editor.isUnread");
        case "starred":
            return yes ? t("rules.editor.isStarred") : t("rules.editor.notStarred");
        default:
            return yes ? t("rules.editor.hasAttachments") : t("rules.editor.noAttachments");
    }
}

export function stepKindText(kind: core.MailFilterStepKind, t: Translator): string {
    return Object.hasOwn(STEP_KEYS, kind) ? t(`rules.steps.${STEP_KEYS[kind]}`) : kind;
}

/** Whether a field compares text, so a value typed for one still means
 *  something when the condition is moved to another. */
export function comparesText(kind: core.MailRuleField): boolean {
    return (
        !core.MAIL_NUMBER_FIELDS.includes(kind) &&
        !core.MAIL_YES_NO_FIELDS.includes(kind) &&
        kind !== "addressed"
    );
}

/** A condition of a kind, with the comparison that kind starts on and nothing
 *  to look for yet. */
export function blankCondition(kind: core.MailRuleField): core.MailFilterCondition {
    const id = core.automationNodeId();
    switch (kind) {
        case "attachment":
        case "starred":
            return { id, kind, operator: "is", value: "yes" };
        case "read":
            return { id, kind, operator: "is", value: "no" };
        case "addressed":
            return { id, kind, operator: "is", value: "to" };
        case "size":
            return { id, kind, operator: "greater-than", value: "1048576" };
        case "age":
            return { id, kind, operator: "greater-than", value: "30" };
        case "spam-score":
            return { id, kind, operator: "greater-than", value: "5" };
        case "header":
            return { id, kind, operator: "contains", value: "", header: "" };
        default:
            return { id, kind, operator: "contains", value: "" };
    }
}

/** A step of a kind. A folder, label or address to choose starts empty, so
 *  the step reads as unfinished until one is chosen. */
export function blankStep(kind: core.MailFilterStepKind): core.MailFilterStep {
    const id = core.automationNodeId();
    switch (kind) {
        case "move":
            return { id, kind, folder: "" };
        case "label":
            return { id, kind, label: "" };
        case "forward":
            return { id, kind, to: "" };
        default:
            return { id, kind } as core.MailFilterStep;
    }
}

/** A brand-new filter: on arrival, one empty condition on the sender, and a
 *  move to choose - or what "Filter messages like this" filled in. */
export function blankDefinition(seed?: {
    from: string;
    similar: string;
}): core.MailFilterDefinition {
    const items: core.MailFilterCondition[] = [
        // The address alone, so a sender who changes the name they write under
        // does not slip past it.
        ...(seed?.from
            ? [
                  {
                      ...blankCondition("from"),
                      operator: "is" as const,
                      value: seed.from,
                      part: "address" as const
                  }
              ]
            : []),
        ...(seed?.similar
            ? [{ ...blankCondition("subject"), operator: "similar" as const, value: seed.similar }]
            : [])
    ];
    return {
        triggers: [{ id: core.automationNodeId(), kind: "arrival" }],
        conditions: {
            match: "all",
            groups: [
                {
                    id: core.automationNodeId(),
                    match: "all",
                    items: items.length > 0 ? items : [blankCondition("from")]
                }
            ]
        },
        actions: [blankStep("archive")]
    };
}

/** What a filter's sentences need to name a folder or a label. */
export interface FilterLookup {
    readonly folderName: (id: string) => string | undefined;
    readonly labelName: (id: string) => string | undefined;
}

/** What a condition looks at, as a phrase: "the sender's name". */
function fieldText(condition: core.MailFilterCondition, t: Translator): string {
    if (condition.kind === "header")
        return t("rules.said.header", { header: condition.header || "?" });
    const key = kindKey(condition.kind);
    if (!key) return condition.kind;
    const field = t(`rules.fields.${key}`);
    if (condition.part && core.MAIL_ADDRESS_FIELDS.includes(condition.kind))
        return t(`rules.fieldParts.${condition.part}`, { field });
    return field;
}

/** One condition as a phrase: "the subject contains 'PR run failed:'". */
export function describeCondition(condition: core.MailFilterCondition, t: Translator): string {
    const yes = condition.value !== "no";
    const less = condition.operator === "less-than";
    switch (condition.kind) {
        case "attachment":
            return yes ? t("rules.said.hasAttachments") : t("rules.said.noAttachments");
        case "read":
            return yes ? t("rules.said.isRead") : t("rules.said.isUnread");
        case "starred":
            return yes ? t("rules.said.isStarred") : t("rules.said.notStarred");
        case "size": {
            const size = core.formatBytes(Number(condition.value) || 0);
            return less
                ? t("rules.said.smallerThan", { size })
                : t("rules.said.largerThan", { size });
        }
        case "age": {
            const days = Number(condition.value) || 0;
            return less ? t("rules.said.newerThan", { days }) : t("rules.said.olderThan", { days });
        }
        case "spam-score": {
            const score = condition.value;
            return less
                ? t("rules.said.spamBelow", { score })
                : t("rules.said.spamAbove", { score });
        }
        case "addressed": {
            const as = condition.value === "cc" ? "Cc" : condition.value === "bcc" ? "Bcc" : "To";
            return condition.operator === "is-not"
                ? t(`rules.said.notAddressed${as}`)
                : t(`rules.said.addressed${as}`);
        }
    }
    const field = fieldText(condition, t);
    if (condition.operator === "exists") return t("rules.said.exists", { field });
    if (condition.operator === "not-exists") return t("rules.said.notExists", { field });
    const negative = condition.operator === "not-contains" || condition.operator === "is-not";
    // "this" or "that": the template quotes the first and the last, the joins
    // quote the ones between.
    const join = `" ${negative ? t("rules.editor.nor") : t("rules.editor.or")} "`;
    const said = t("rules.condition", {
        field,
        operator: operatorText(condition.operator, t),
        value: [condition.value, ...(condition.alternatives ?? [])].join(join)
    });
    return condition.caseSensitive ? `${said}${t("rules.said.caseSensitive")}` : said;
}

/** One step as a phrase: "move it to Accounts". */
export function describeStep(
    step: core.MailFilterStep,
    lookup: FilterLookup,
    t: Translator
): string {
    switch (step.kind) {
        case "move": {
            const folder = lookup.folderName(step.folder);
            return folder ? t("rules.said.move", { folder }) : t("rules.said.moveSomewhere");
        }
        case "label": {
            const label = lookup.labelName(step.label);
            return label ? t("rules.said.label", { label }) : t("rules.said.labelSomething");
        }
        case "forward":
            return step.to ? t("rules.said.forward", { to: step.to }) : t("rules.actions.forward");
        case "stop":
            return t("rules.said.stop");
        default:
            return Object.hasOwn(STEP_KEYS, step.kind)
                ? t(`rules.actions.${STEP_KEYS[step.kind]}`)
                : step.kind;
    }
}

/** A group of conditions as a phrase, joined the way the group joins them. */
function describeGroup(group: core.MailFilterGroup, t: Translator): string {
    const joiner = group.match === "all" ? t("rules.and") : t("rules.or");
    return group.items.map((item) => describeCondition(item, t)).join(joiner);
}

/** A whole filter as the sentence the list reads it back as. */
export function describeFilter(
    definition: core.MailFilterDefinition,
    lookup: FilterLookup,
    t: Translator
): string {
    const { groups, match } = definition.conditions;
    const conditions =
        groups.length === 1
            ? describeGroup(groups[0]!, t)
            : groups
                  .map((group) => t("rules.said.group", { conditions: describeGroup(group, t) }))
                  .join(match === "all" ? t("rules.and") : t("rules.or"));
    const actions = definition.actions
        .filter((step) => step.kind !== "stop")
        .map((step) => describeStep(step, lookup, t))
        .join(", ");
    return t("rules.sentence", { conditions, actions });
}
