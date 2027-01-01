/**
 * Builds an import bundle (model/pos-import/bundle) from what Maitre, Numier
 * or any other program can export: spreadsheets saved as CSV, one per list.
 *
 * Neither Maitre nor Numier publishes the layout of its exports, so nothing
 * here assumes one. Each list is read by its header row: the names the
 * catalog CSV already understands (model/catalog-csv), plus the few below for
 * the lists it does not have. A header with another name is matched by the
 * column mapping the person picks in the preview (`PosColumns`), so a file
 * with "PVP Sala" or "Cod. Art." imports once they say what it holds. The
 * source only labels the import and keys its codes; it never changes how a
 * file is read.
 *
 * A row that cannot be read is reported by its list and number, never dropped
 * in silence and never guessed.
 *
 * Pure.
 */

import { z } from "zod";
import { PIN_ROLES } from "../discount-limits";
import { NO, fold, parseCsv, readCatalogRows, readsCatalogHeader, CSV_COLUMNS } from "../catalog-csv";
import { POS_IMPORT_FORMAT, POS_IMPORT_LIMITS, POS_IMPORT_VERSION, POS_SOURCES, posImportSchema, type PosImport } from "./bundle";

/** The lists a file can hold, each a CSV of its own. */
export const POS_SHEETS = ["products", "tables", "staff", "customers"] as const;
export type PosSheet = (typeof POS_SHEETS)[number];

/** The fields each list is read into. Products are the catalog CSV's columns. */
export const SHEET_FIELDS = {
    products: CSV_COLUMNS,
    tables: ["room", "table", "seats", "code"],
    staff: ["code", "name", "role", "pin"],
    customers: ["code", "name", "phone", "email", "note", "consent"]
} as const satisfies Record<PosSheet, readonly string[]>;
export type SheetField<S extends PosSheet> = (typeof SHEET_FIELDS)[S][number];

/** Header names read without a mapping, folded; the products list uses the catalog CSV's own. */
const ALIASES: { readonly [S in Exclude<PosSheet, "products">]: Readonly<Record<string, SheetField<S>>> } = {
    tables: { room: "room", sala: "room", zona: "room", table: "table", mesa: "table", seats: "seats", comensales: "seats", plazas: "seats", code: "code", codigo: "code" },
    staff: { code: "code", codigo: "code", name: "name", nombre: "name", empleado: "name", camarero: "name", role: "role", rol: "role", perfil: "role", pin: "pin", clave: "pin" },
    customers: {
        code: "code",
        codigo: "code",
        name: "name",
        nombre: "name",
        cliente: "name",
        phone: "phone",
        telefono: "phone",
        movil: "phone",
        email: "email",
        correo: "email",
        note: "note",
        notas: "note",
        observaciones: "note",
        consent: "consent",
        publicidad: "consent",
        marketing: "consent"
    }
};

/** Role words read as a Polaris role; anything else is a waiter. */
const ROLE_WORDS: Readonly<Record<string, (typeof PIN_ROLES)[number]>> = {
    manager: "manager",
    encargado: "manager",
    gerente: "manager",
    cashier: "cashier",
    cajero: "cashier",
    caja: "cashier",
    waiter: "waiter",
    camarero: "waiter",
    bar: "bar",
    barra: "bar",
    barman: "bar"
};

const header = z.string().trim().min(1).max(80);

/** Per list, a header as it is in the file -> the field it holds. */
export const posColumnsSchema = z
    .object({
        products: z.record(header, z.enum(SHEET_FIELDS.products)).default({}),
        tables: z.record(header, z.enum(SHEET_FIELDS.tables)).default({}),
        staff: z.record(header, z.enum(SHEET_FIELDS.staff)).default({}),
        customers: z.record(header, z.enum(SHEET_FIELDS.customers)).default({})
    })
    .refine((c) => POS_SHEETS.every((s) => Object.keys(c[s]).length <= 40));
export type PosColumns = z.infer<typeof posColumnsSchema>;

/** One CSV's text per list, at most 8 MiB in all (lib/pos-import checks the total). */
export const posSheetsSchema = z.object({
    products: z.string().optional(),
    tables: z.string().optional(),
    staff: z.string().optional(),
    customers: z.string().optional()
});
export type PosSheets = z.infer<typeof posSheetsSchema>;

export const posSourceInputSchema = z.object({
    source: z.enum(POS_SOURCES),
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
    venue: z.string().trim().max(80).default(""),
    sheets: posSheetsSchema,
    columns: posColumnsSchema.default({})
});
export type PosSourceInput = z.input<typeof posSourceInputSchema>;

export type PosRowIssue = { readonly sheet: PosSheet; readonly row: number; readonly reason: "name" | "price" | "category" | "table" | "duplicate" | "pin" | "limit" };

export interface PosRead {
    readonly bundle: PosImport;
    readonly issues: PosRowIssue[];
    /** Per list, the headers the file has that nothing reads: the preview offers them for mapping. */
    readonly unread: Partial<Record<PosSheet, string[]>>;
}

const keyed = (value: string) => fold(value).replace(/\s+/g, "");

/** A code from a name, for lists whose file has no code column: the same name always gives the same code. */
const codeOf = (...parts: string[]) => fold(parts.join("|")).replace(/\s+/g, " ").slice(0, 64);

/** The header row with each mapped or known header renamed to its field, and the headers nothing reads. */
function fieldsOf<S extends PosSheet>(sheet: S, row: readonly string[], columns: PosColumns): { fields: Array<SheetField<S> | null>; unread: string[] } {
    const mapped = new Map(Object.entries(columns[sheet]).map(([h, f]) => [keyed(h), f as SheetField<S>]));
    const known = sheet === "products" ? null : (ALIASES[sheet as Exclude<PosSheet, "products">] as Readonly<Record<string, SheetField<S>>>);
    const unread: string[] = [];
    const fields = row.map((h) => {
        const k = keyed(h);
        const field = mapped.get(k) ?? (known ? known[k] : undefined) ?? null;
        if (field === null && h.trim()) unread.push(h.trim());
        return field;
    });
    return { fields, unread };
}

function rowsOf<S extends PosSheet>(sheet: S, text: string | undefined, columns: PosColumns) {
    const rows = text ? parseCsv(text) : [];
    const { fields, unread } = fieldsOf(sheet, rows[0] ?? [], columns);
    const at = (row: readonly string[], field: SheetField<S>) => {
        const i = fields.indexOf(field);
        return i >= 0 ? (row[i] ?? "").trim() : "";
    };
    return { rows: rows.slice(1), header: rows[0] ?? [], fields, unread, at };
}

/** Reads the person's spreadsheets into one import bundle and the rows it could not take. */
export function readPosSheets(raw: PosSourceInput): PosRead {
    const input = posSourceInputSchema.parse(raw);
    const issues: PosRowIssue[] = [];
    const unread: PosRead["unread"] = {};

    // Products: the catalog CSV reader, with the mapped headers renamed to the names it knows.
    const products = rowsOf("products", input.sheets.products, input.columns);
    const productsUnread = products.unread.filter((h) => !readsCatalogHeader(h));
    if (productsUnread.length) unread.products = productsUnread;
    const catalog = readCatalogRows([products.header.map((h, i) => products.fields[i] ?? h), ...products.rows]);
    for (const s of catalog.skipped) issues.push({ sheet: "products", row: s.row, reason: s.reason });
    const categories = new Map<string, string>();
    const stations = new Map<string, string>();
    const seen = new Set<string>();
    const outProducts: PosImport["products"] = [];
    // Each product's own row in the file: the ones skipped above it are not in the list.
    const skippedRows = new Set(catalog.skipped.map((s) => s.row));
    const rowOf = products.rows.map((_, i) => i + 2).filter((n) => !skippedRows.has(n));
    catalog.products.forEach((p, i) => {
        const row = rowOf[i]!;
        const code = (p.sku ?? codeOf(p.category, p.name)).slice(0, 64);
        if (seen.has(code)) return void issues.push({ sheet: "products", row, reason: "duplicate" });
        const newCategory = !categories.has(codeOf(p.category));
        if (outProducts.length >= POS_IMPORT_LIMITS.products || (newCategory && categories.size >= POS_IMPORT_LIMITS.categories))
            return void issues.push({ sheet: "products", row, reason: "limit" });
        seen.add(code);
        const category = codeOf(p.category);
        if (!categories.has(category)) categories.set(category, p.category);
        const station = p.station ? codeOf(p.station) : null;
        if (station && !stations.has(station)) stations.set(station, p.station!);
        outProducts.push({
            code,
            category,
            name: p.name,
            price: p.price,
            tax: null,
            taxRateBp: p.taxRateBp,
            sku: p.sku,
            station,
            description: p.description,
            allergens: p.allergens,
            available: p.available,
            modifierSets: [],
            setMenu: null
        });
    });

    // Rooms and tables: one row per table, grouped by room.
    const tables = rowsOf("tables", input.sheets.tables, input.columns);
    if (tables.unread.length) unread.tables = tables.unread;
    const rooms = new Map<string, PosImport["rooms"][number]>();
    let tableCount = 0;
    tables.rows.forEach((row, i) => {
        const name = tables.at(row, "table");
        const roomName = tables.at(row, "room") || "-";
        if (!name) return void issues.push({ sheet: "tables", row: i + 2, reason: "table" });
        const roomCode = codeOf(roomName);
        const room = rooms.get(roomCode) ?? { code: roomCode, name: roomName.slice(0, 60), tables: [] };
        const code = (tables.at(row, "code") || name).slice(0, 64);
        if (room.tables.some((t) => t.code === code)) return void issues.push({ sheet: "tables", row: i + 2, reason: "duplicate" });
        if (tableCount >= POS_IMPORT_LIMITS.tables || room.tables.length >= 500 || (!rooms.has(roomCode) && rooms.size >= POS_IMPORT_LIMITS.rooms))
            return void issues.push({ sheet: "tables", row: i + 2, reason: "limit" });
        const seats = Number.parseInt(tables.at(row, "seats"), 10);
        room.tables.push({ code, name: name.slice(0, 40), seats: Number.isFinite(seats) ? Math.min(50, Math.max(1, seats)) : 4, shape: "square" });
        rooms.set(roomCode, room);
        tableCount++;
    });

    // Staff: a PIN that is not 4-8 digits is left out and reported, the person still imported.
    const staff = rowsOf("staff", input.sheets.staff, input.columns);
    if (staff.unread.length) unread.staff = staff.unread;
    const outStaff: PosImport["staff"] = [];
    staff.rows.forEach((row, i) => {
        const name = staff.at(row, "name");
        if (!name) return void issues.push({ sheet: "staff", row: i + 2, reason: "name" });
        const code = (staff.at(row, "code") || codeOf(name)).slice(0, 64);
        if (outStaff.some((s) => s.code === code)) return void issues.push({ sheet: "staff", row: i + 2, reason: "duplicate" });
        if (outStaff.length >= POS_IMPORT_LIMITS.staff) return void issues.push({ sheet: "staff", row: i + 2, reason: "limit" });
        const rawPin = staff.at(row, "pin");
        const pin = /^\d{4,8}$/.test(rawPin) ? rawPin : null;
        if (rawPin && !pin) issues.push({ sheet: "staff", row: i + 2, reason: "pin" });
        outStaff.push({ code, name: name.slice(0, 60), role: ROLE_WORDS[keyed(staff.at(row, "role"))] ?? "waiter", pin });
    });

    // Customers: a row needs a name, a phone or an email to be anybody.
    const customers = rowsOf("customers", input.sheets.customers, input.columns);
    if (customers.unread.length) unread.customers = customers.unread;
    const outCustomers: PosImport["customers"] = [];
    const customerCodes = new Set<string>();
    customers.rows.forEach((row, i) => {
        const name = customers.at(row, "name");
        const phone = customers.at(row, "phone");
        const email = customers.at(row, "email").toLowerCase();
        if (!name && !phone && !email) return void issues.push({ sheet: "customers", row: i + 2, reason: "name" });
        const code = (customers.at(row, "code") || codeOf(email || phone || name)).slice(0, 64);
        if (customerCodes.has(code)) return void issues.push({ sheet: "customers", row: i + 2, reason: "duplicate" });
        if (outCustomers.length >= POS_IMPORT_LIMITS.customers) return void issues.push({ sheet: "customers", row: i + 2, reason: "limit" });
        customerCodes.add(code);
        const consent = fold(customers.at(row, "consent"));
        outCustomers.push({
            code,
            name: name.slice(0, 120),
            phone: phone.slice(0, 40),
            email: email.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "",
            note: customers.at(row, "note").slice(0, 500),
            marketingConsent: consent !== "" && !NO.has(consent)
        });
    });

    const bundle = posImportSchema.parse({
        format: POS_IMPORT_FORMAT,
        version: POS_IMPORT_VERSION,
        source: input.source,
        currency: input.currency,
        venue: input.venue,
        categories: [...categories].map(([code, name]) => ({ code, name })),
        products: outProducts,
        rooms: [...rooms.values()],
        stations: [...stations].slice(0, POS_IMPORT_LIMITS.stations).map(([code, name]) => ({ code, name: name.slice(0, 40), kind: "kitchen", printer: null })),
        staff: outStaff,
        customers: outCustomers
    });
    return { bundle, issues, unread };
}

