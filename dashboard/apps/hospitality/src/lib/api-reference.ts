/**
 * The REST API's routes as the Polaris API reference and its OpenAPI document
 * list them (`AppExtension.apiRoutes`), only while Hospitality is installed.
 * Each route's own header comment is the long form; this is the index.
 */

import type { AppHostTypes } from "@polaris/app-host";

type AppApiRoute = AppHostTypes["AppApiRoute"];

const read = (path: string, summary: string, scope: AppApiRoute["scope"] = "hospitality.use"): AppApiRoute => ({
    method: "GET",
    path,
    summary,
    scope,
    changes: false
});

export const hospitalityApiRoutes: readonly AppApiRoute[] = [
    read("/api/hospitality/v1/venues", "The venues, in the menu's order, a page at a time"),
    read("/api/hospitality/v1/menu", "The menu as one venue sells it"),
    read("/api/hospitality/v1/orders", "Orders of any day, oldest change first, a page at a time"),
    read("/api/hospitality/v1/orders/{id}", "One order with its lines and totals"),
    read("/api/hospitality/v1/customers", "The customers of a venue", "hospitality.manage"),
    read("/api/hospitality/v1/invoices", "The book of full and rectifying invoices", "hospitality.manage"),
    read("/api/hospitality/v1/invoices/{id}", "One full or rectifying invoice", "hospitality.manage"),
    read("/api/hospitality/v1/sales", "The sales report of the reports screen", "hospitality.manage"),
    read("/api/hospitality/v1/stock/items", "Stock items with what is on hand", "hospitality.manage"),
    read("/api/hospitality/v1/reservations", "The reservations of a venue"),
    { method: "POST", path: "/api/hospitality/v1/reservations", summary: "Book a table", scope: "hospitality.use", changes: true },
    { method: "PATCH", path: "/api/hospitality/v1/products/{id}", summary: "Mark a product sold out or back on sale", scope: "hospitality.use", changes: true },
    { method: "POST", path: "/api/hospitality/v1/stock/movements", summary: "Record a purchase received or a stock correction", scope: "hospitality.manage", changes: true },
    { method: "POST", path: "/api/hospitality/v1/import", summary: "Start an import from another point of sale", scope: "hospitality.manage", changes: true },
    read("/api/hospitality/v1/import/{id}", "An import run: parts received, status, what it created", "hospitality.manage"),
    { method: "POST", path: "/api/hospitality/v1/import/{id}/chunks", summary: "Send the next part of the export file", scope: "hospitality.manage", changes: true },
    { method: "POST", path: "/api/hospitality/v1/import/{id}/preview", summary: "What the import would add, skip or reprice", scope: "hospitality.manage", changes: false },
    { method: "POST", path: "/api/hospitality/v1/import/{id}/commit", summary: "Apply the previewed import", scope: "hospitality.manage", changes: true },
    { method: "POST", path: "/api/hospitality/v1/import/{id}/undo", summary: "Remove what an import created, where nothing uses it yet", scope: "hospitality.manage", changes: true }
];
