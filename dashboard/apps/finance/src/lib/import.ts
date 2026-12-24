/**
 * Importing a bank statement into one account: parse it, keep only the lines
 * that are new (a re-exported history adds nothing), file each under the
 * shelf's rules, and link the person or company it names to a contact - an
 * exact name or alias, or the one full name a Bizum's initials fit; anything
 * ambiguous is left unlinked rather than guessed, and a full name nobody has
 * yet becomes a contact. Transfers between the shelf's own accounts and
 * refunds are then paired (`reconcile.ts`). All of it lands in one
 * transaction with its batch row, so a failure leaves the books as they were.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { host } from "@polaris/app-host";
import { checkBudgets, tellImportFinished } from "./notify";
import { FinanceRefusal } from "./errors";
import { requireAccount } from "./accounts";
import { statementClosing } from "../model/payments";
import { compareSnapshot, recordSnapshot } from "./balances";
import { linkByMethods } from "./payments";
import { reconcileShelf } from "./reconcile";
import { settleByReference } from "./invoices";
import { refreshRecurring } from "./subscriptions";
import { cents, day, financeDb } from "./db";
import type { FinanceActor } from "./access";
import type { ImportInput } from "../model/schemas";
import type { ImportResultView } from "../model/views";
import { autoCategory, factsDirection } from "../model/rules";
import { countRuleHits, loadAutofile } from "./categories";
import { extractCounterparty, matchContact, parseName, type ContactLike } from "../model/contact-extract";
import { lineSignature, newLines, parseStatement, type ParsedStatement, type StatementLine } from "../model/statements";

const MAX_LINES = 20_000;

export async function importStatement(actor: FinanceActor, input: ImportInput): Promise<ImportResultView> {
    const account = await requireAccount(actor, input.accountId);
    const parsed = parseStatement(input.content, input.format === "csv" ? "auto" : input.format);
    if (!parsed) throw new FinanceRefusal("import.unknownFormat");
    if (parsed.lines.length === 0) throw new FinanceRefusal("import.noLines");
    if (parsed.lines.length > MAX_LINES) throw new FinanceRefusal("import.tooMany", { max: MAX_LINES });
    return storeLines(actor, account, parsed, { fileName: input.fileName, source: "import", closing: statementClosing(parsed.lines) });
}

/**
 * Lines from a statement or a bank connection into one account: only what is
 * new, filed, linked to contacts and paired. `source` is what the movements
 * say they came from.
 */
export async function storeLines(
    actor: FinanceActor,
    account: { id: string; currency: string; name?: string },
    parsed: Pick<ParsedStatement, "lines" | "skipped" | "failed"> & { format: string },
    meta: { fileName: string; source: "import" | "bank"; closing?: { day: string; cents: number } | null }
): Promise<ImportResultView> {
    if (parsed.lines.length === 0) {
        // Nothing new, but a bank that reported its balance still gets it compared.
        let reconciliation: ImportResultView["reconciliation"] = null;
        if (meta.closing) {
            const db = await financeDb();
            await recordSnapshot(db, { accountId: account.id, day: meta.closing.day, cents: meta.closing.cents, source: meta.source === "bank" ? "bank" : "statement", userId: actor.user.id });
            reconciliation = { day: meta.closing.day, bankCents: meta.closing.cents, ...(await compareSnapshot(db, account.id, meta.closing)) };
        }
        return { format: parsed.format, added: 0, skipped: parsed.skipped + parsed.failed, categorized: 0, linkedContacts: 0, createdContacts: 0, transfers: 0, transfersToReview: 0, refunds: 0, reconciliation };
    }
    // A format that states no currency (QIF, some OFX) is in the account's own.
    const lines = parsed.lines.map((line) => (line.currency ? line : { ...line, currency: account.currency }));
    const days = lines.map((line) => line.date).sort();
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
        const fresh = newLines(lines, (line) => lineSignature(line, account.id), counts);
        const [autofile, contactRows] = await Promise.all([
            loadAutofile(tx, actor.shelf.key),
            tx.query<{ id: string; name: string; aliases: string[] }>("SELECT id::text AS id, name, aliases FROM contact WHERE shelf_key = $1 LIMIT 20000", actor.shelf.key)
        ]);
        const ruleHits: (string | null)[] = [];
        const contacts: ContactLike[] = contactRows.map((row) => ({ id: row.id, name: row.name, aliases: row.aliases ?? [] }));

        const [batch] = await tx.query<{ id: string }>(
            "INSERT INTO import_batch (shelf_key, account_id, format, file_name, created_by) VALUES ($1, $2::uuid, $3, $4, $5::uuid) RETURNING id::text AS id",
            actor.shelf.key,
            account.id,
            parsed.format,
            meta.fileName,
            actor.user.id
        );
        let categorized = 0;
        let linked = 0;
        let created = 0;
        for (const { item: line, signature, occurrence } of fresh) {
            const party = extractCounterparty(line.concept);
            let contactId: string | null = null;
            if (party) {
                const match = matchContact(party.name, contacts);
                if (match && match.kind !== "ambiguous") {
                    contactId = match.contactId;
                    linked++;
                } else if (!match && !parseName(party.name).isPartial) {
                    // A full name nobody on the shelf has yet becomes a contact, marked as found rather
                    // than typed; initials ("J. GARCIA") are never enough to make one.
                    const [made] = await tx.query<{ id: string }>(
                        `INSERT INTO contact (shelf_key, name, auto_created) VALUES ($1, $2, true)
                         ON CONFLICT (shelf_key, lower(name)) DO UPDATE SET name = contact.name RETURNING id::text AS id`,
                        actor.shelf.key,
                        party.name.slice(0, 120)
                    );
                    if (made) {
                        contacts.push({ id: made.id, name: party.name, aliases: [] });
                        contactId = made.id;
                        created++;
                    }
                }
            }
            // Filed by the shelf's rules, else by the built-in table of well-known merchants.
            const filed = autoCategory(
                { concept: line.concept, counterparty: party?.name ?? "", amountCents: line.amountCents, direction: factsDirection(line.type, line.transferDirection) },
                autofile.rules,
                autofile.builtin
            );
            const categoryId = filed?.categoryId ?? null;
            if (filed) {
                categorized++;
                ruleHits.push(filed.ruleId);
            }
            await tx.execute(
                `INSERT INTO movement (shelf_key, account_id, type, transfer_direction, amount_cents, currency, date, concept, method, counterparty, dedupe_hash, category_id, contact_id, source, import_id, created_by, reference)
                 VALUES ($1, $2::uuid, $3, $4, $5, $6, $7::date, $8, $9, $10, $11, $12::uuid, $13::uuid, $17, $14::uuid, $15::uuid, $16)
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
                actor.user.id,
                line.reference.slice(0, 200),
                meta.source
            );
        }
        await countRuleHits(tx, actor.shelf.key, ruleHits);
        const skipped = lines.length - fresh.length + parsed.skipped + parsed.failed;
        await tx.execute("UPDATE import_batch SET added = $2, skipped = $3 WHERE id = $1::uuid", batch!.id, fresh.length, skipped);
        const paired = fresh.length > 0 ? await reconcileShelf(tx, actor.shelf.key, days[0]!, days.at(-1)!) : { transfers: 0, transfersToReview: 0, refunds: 0 };
        // A line that names a contact's IBAN, phone or handle belongs to that contact.
        if (fresh.length > 0) linked += await linkByMethods(tx, actor.shelf.key, days[0]!);
        // The bank's own balance, kept and compared with the books' once the new lines are in.
        let reconciliation: ImportResultView["reconciliation"] = null;
        if (meta.closing) {
            await recordSnapshot(tx, { accountId: account.id, day: meta.closing.day, cents: meta.closing.cents, source: meta.source === "bank" ? "bank" : "statement", userId: actor.user.id });
            reconciliation = { day: meta.closing.day, bankCents: meta.closing.cents, ...(await compareSnapshot(tx, account.id, meta.closing)) };
        }
        return { format: parsed.format, added: fresh.length, skipped, categorized, linkedContacts: linked, createdContacts: created, ...paired, reconciliation };
    });

    // New movements can complete a recurring series; finding it is not worth failing the import over.
    if (result.added > 0) await refreshRecurring(actor).catch((caught: unknown) => console.error("polaris: finance could not look for recurring movements:", caught));
    // A movement that carries an open invoice's payment reference pays it; nothing to ask.
    if (result.added > 0) await settleByReference(actor).catch((caught: unknown) => console.error("polaris: finance could not settle invoices by reference:", caught));
    await host.automations
        .emitOwnAppEvent({ app: "finance", name: "finance.import-finished", payload: { accountId: account.id, added: result.added, skipped: result.skipped }, key: `${account.id}:${Date.now()}`, permission: "finance.view" })
        .catch((caught: unknown) => console.error("polaris: finance could not announce an import:", caught));
    if (result.added > 0) {
        void tellImportFinished(actor, { importId: `${account.id}:${Date.now()}`, accountName: account.name ?? "", added: result.added, skipped: result.skipped });
        void checkBudgets(actor, null);
    }
    return result;
}
