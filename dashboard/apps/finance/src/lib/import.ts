/**
 * Importing a bank statement into one account: parse it, keep only the lines
 * that are new (a re-exported history adds nothing), file each under the
 * shelf's rules, and link the person or company it names to a contact - an
 * exact name or alias, or the one full name a Bizum's initials fit; anything
 * ambiguous is left unlinked rather than guessed. All of it lands in one
 * transaction with its batch row, so a failure leaves the books as they were.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { host } from "@polaris/app-host";
import { FinanceRefusal } from "./errors";
import { requireAccount } from "./accounts";
import { cents, day, financeDb } from "./db";
import type { FinanceActor } from "./access";
import type { ImportInput } from "../model/schemas";
import type { ImportResultView } from "../model/views";
import { applyRules, type CategoryRuleLike } from "../model/rules";
import { extractCounterparty, matchContact, type ContactLike } from "../model/contact-extract";
import { lineSignature, newLines, parseStatement, type StatementLine } from "../model/statements";

const MAX_LINES = 20_000;

export async function importStatement(actor: FinanceActor, input: ImportInput): Promise<ImportResultView> {
    const account = await requireAccount(actor, input.accountId);
    const parsed = parseStatement(input.content, input.format === "csv" ? "auto" : input.format);
    if (!parsed) throw new FinanceRefusal("import.unknownFormat");
    if (parsed.lines.length === 0) throw new FinanceRefusal("import.noLines");
    if (parsed.lines.length > MAX_LINES) throw new FinanceRefusal("import.tooMany", { max: MAX_LINES });
    const days = parsed.lines.map((line) => line.date).sort();
    const db = await financeDb();

    const result = await db.transaction(async (tx) => {
        // Two imports of the same statement at once: the second waits, then finds everything stored.
        await tx.execute("SELECT pg_advisory_xact_lock(hashtext($1))", `finance.import.${account.id}`);
        const stored = await tx.query<{ date: unknown; type: StatementLine["type"]; transfer_direction: "in" | "out" | null; amount_cents: unknown; currency: string; concept: string }>(
            "SELECT date, type, transfer_direction, amount_cents, currency, concept FROM movement WHERE shelf_key = $1 AND account_id = $2::uuid AND date BETWEEN $3::date AND $4::date",
            actor.shelf.key,
            account.id,
            days[0],
            days.at(-1)
        );
        const counts = new Map<string, number>();
        for (const row of stored) {
            const key = lineSignature(
                { date: day(row.date), type: row.type, transferDirection: row.transfer_direction, amountCents: cents(row.amount_cents), currency: row.currency, concept: row.concept },
                account.id
            );
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const fresh = newLines(parsed.lines, (line) => lineSignature(line, account.id), counts);
        const [rules, contactRows] = await Promise.all([
            tx.query<{ match_type: "merchant" | "concept"; match_value: string; category_id: string }>(
                "SELECT match_type, match_value, category_id::text AS category_id FROM category_rule WHERE shelf_key = $1",
                actor.shelf.key
            ),
            tx.query<{ id: string; name: string; aliases: string[] }>("SELECT id::text AS id, name, aliases FROM contact WHERE shelf_key = $1 LIMIT 20000", actor.shelf.key)
        ]);
        const ruleList: CategoryRuleLike[] = rules.map((rule) => ({ matchType: rule.match_type, matchValue: rule.match_value, categoryId: rule.category_id }));
        const contacts: ContactLike[] = contactRows.map((row) => ({ id: row.id, name: row.name, aliases: row.aliases ?? [] }));

        const [batch] = await tx.query<{ id: string }>(
            "INSERT INTO import_batch (shelf_key, account_id, format, file_name, created_by) VALUES ($1, $2::uuid, $3, $4, $5::uuid) RETURNING id::text AS id",
            actor.shelf.key,
            account.id,
            parsed.format,
            input.fileName,
            actor.user.id
        );
        let categorized = 0;
        let linked = 0;
        for (const { item: line, signature, occurrence } of fresh) {
            const party = extractCounterparty(line.concept);
            let contactId: string | null = null;
            if (party) {
                const match = matchContact(party.name, contacts);
                if (match && match.kind !== "ambiguous") {
                    contactId = match.contactId;
                    linked++;
                }
            }
            const categoryId = applyRules(line.concept, party?.name ?? "", ruleList);
            if (categoryId) categorized++;
            await tx.execute(
                `INSERT INTO movement (shelf_key, account_id, type, transfer_direction, amount_cents, currency, date, concept, method, counterparty, dedupe_hash, category_id, contact_id, source, import_id, created_by)
                 VALUES ($1, $2::uuid, $3, $4, $5, $6, $7::date, $8, $9, $10, $11, $12::uuid, $13::uuid, 'import', $14::uuid, $15::uuid)
                 ON CONFLICT (shelf_key, account_id, dedupe_hash) WHERE dedupe_hash IS NOT NULL DO NOTHING`,
                actor.shelf.key,
                account.id,
                line.type,
                line.transferDirection,
                line.amountCents,
                line.currency,
                line.date,
                line.concept,
                line.method,
                party?.name ?? "",
                createHash("sha256").update(`${signature}#${occurrence}`).digest("hex"),
                categoryId,
                contactId,
                batch!.id,
                actor.user.id
            );
        }
        const skipped = parsed.lines.length - fresh.length + parsed.skipped + parsed.failed;
        await tx.execute("UPDATE import_batch SET added = $2, skipped = $3 WHERE id = $1::uuid", batch!.id, fresh.length, skipped);
        return { format: parsed.format, added: fresh.length, skipped, categorized, linkedContacts: linked };
    });

    await host.automations
        .emitOwnAppEvent({ app: "finance", name: "finance.import-finished", payload: { accountId: account.id, added: result.added, skipped: result.skipped }, key: `${account.id}:${Date.now()}`, permission: "finance.view" })
        .catch((caught: unknown) => console.error("polaris: finance could not announce an import:", caught));
    return result;
}
