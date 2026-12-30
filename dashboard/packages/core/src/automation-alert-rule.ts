/**
 * "New alert": the few questions an alert needs, and the automation they make.
 * The result is an ordinary automation - a threshold trigger and a notify step -
 * so it is edited, tested and followed like any other; there is no second
 * alerting engine.
 */

import { z } from "zod";
import {
    ALERT_SEVERITIES,
    REPEAT_MINUTES,
    noticeDeliverySchema,
    thresholdConfigSchema,
    AUTOMATION_LIMITS,
    emptyGraph,
    type AutomationGraph
} from "./automation-graph.js";
import { automationNodeId } from "./automation-nodes.js";

export const alertRuleSchema = z.object({
    name: z.string().trim().min(1, "nameRequired").max(120),
    orgId: z.string().uuid().nullable().default(null),
    source: thresholdConfigSchema.shape.source,
    subjectId: thresholdConfigSchema.shape.subjectId,
    comparator: thresholdConfigSchema.shape.comparator,
    value: thresholdConfigSchema.shape.value,
    /** How long it has to hold: one reading a minute. */
    minutes: z.number().int().min(1).max(60),
    severity: z.enum(ALERT_SEVERITIES),
    message: z.string().trim().max(AUTOMATION_LIMITS.textLength).default(""),
    tellRecovery: z.boolean().default(true),
    repeatMinutes: z
        .number()
        .int()
        .min(REPEAT_MINUTES.min)
        .max(REPEAT_MINUTES.max)
        .optional(),
    delivery: noticeDeliverySchema.optional()
});
export type AlertRule = z.infer<typeof alertRuleSchema>;

export function alertRuleGraph(rule: AlertRule, timeZone: string): AutomationGraph {
    const graph = emptyGraph(timeZone);
    const trigger = automationNodeId();
    const notify = automationNodeId();
    graph.nodes.push(
        {
            id: trigger,
            type: "core.threshold",
            typeVersion: 1,
            config: {
                source: rule.source,
                subjectId: rule.subjectId,
                comparator: rule.comparator,
                value: rule.value,
                streak: rule.minutes,
                // Always: the run on the way back is what closes the open notice.
                recovery: true,
                ...(rule.repeatMinutes ? { repeatMinutes: rule.repeatMinutes } : {})
            }
        },
        {
            id: notify,
            type: "core.notify",
            typeVersion: 1,
            config: {
                title: rule.name,
                body: rule.message,
                alert: { severity: rule.severity, tellRecovery: rule.tellRecovery },
                ...(rule.delivery ? { delivery: rule.delivery } : {})
            }
        }
    );
    graph.edges.push({ from: { node: trigger, port: "next" }, to: { node: notify } });
    return graph;
}
