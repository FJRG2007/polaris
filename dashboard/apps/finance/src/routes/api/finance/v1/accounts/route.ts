/**
 * GET /api/finance/v1/accounts[?org=<id>]: the accounts on the books, with
 * their balance in cents. Scope `finance.view`.
 */

import { apiRoute } from "../../../../../lib/api";
import { listAccounts } from "../../../../../lib/accounts";

export const GET = apiRoute({ scope: "finance.view", write: false }, async ({ actor }) => ({
    accounts: (await listAccounts(actor)).map((row) => ({ id: row.id, name: row.name, kind: row.kind, currency: row.currency, balanceCents: row.balanceCents }))
}));
