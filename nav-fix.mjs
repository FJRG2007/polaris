import { readFileSync, writeFileSync } from "node:fs";
const labels = { en: {}, es: {} };
const pairs = [["Finance","Finanzas"],["Money","Dinero"],["Movements","Movimientos"],["Contacts","Contactos"],["Categories","Categorías"],["Setup","Ajustes"],["Bank connections","Conexiones bancarias"],["Subscriptions","Suscripciones"],["Plan","Plan"],["Supplier prices","Precios de compra"],["Venues","Locales"],["New movement","Nuevo movimiento"]];
for (const [loc, i, desc] of [["en-US", 0, "Accounts, movements, invoices and budgets"], ["es-ES", 1, "Cuentas, movimientos, facturas y presupuestos"]]) {
    const file = `messages/${loc}/nav.json`;
    const j = JSON.parse(readFileSync(file, "utf8"));
    j.apps.finance = { description: desc };
    for (const p of pairs) { if (j.labels[p[0]] !== undefined) throw new Error(p[0]); j.labels[p[0]] = p[i]; }
    writeFileSync(file, JSON.stringify(j, null, 4) + "\n");
}
