/**
 * GET /api/finance/v1/budgets[?org=<id>]: this month's budgets - per category
 * and over a group of categories - with the limit, what was spent and the
 * status (ok, near, over), in cents. Scope `finance.view`.
 */

import { apiRoute } from "../../../../../lib/api";
import { readPlan } from "../../../../../lib/plan";

export const GET = apiRoute({ scope: "finance.view", write: false }, async ({ actor }) => {
    const plan = await readPlan(actor);
    return {
        budgets: plan.budgets.map((one) => ({ id: one.id, kind: "category", name: one.categoryName, categoryIds: [one.categoryId], limitCents: one.limitCents, spentCents: one.spentCents, currency: one.currency, percent: one.percent, status: one.status })),
        groups: plan.groups.map((one) => ({ id: one.id, kind: "group", name: one.name, categoryIds: one.categoryIds, limitCents: one.limitCents, spentCents: one.spentCents, currency: one.currency, percent: one.percent, status: one.status }))
    };
});
