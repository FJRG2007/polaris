/**
 * Virtual machines' own tables (`app_virtual_machines`, from its migrations),
 * through the host's scoped client: parameters bound, never string-built.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { host } from "@polaris/app-host";

export const APP_ID = "virtual-machines";

export interface ConnectionRow {
    readonly id: string;
    readonly name: string;
    readonly engine: string;
    readonly address: string;
    readonly port: number;
    readonly host_id: string | null;
    readonly host_owner_id: string | null;
    readonly project: string;
    readonly storage_pool: string;
    readonly client_certificate: string;
    readonly client_key_sealed: string;
    readonly server_fingerprint: string;
    readonly created_at: Date;
}

/** The most connections one Polaris lists: a hypervisor is a machine, not a row a minute. */
export const MAX_CONNECTIONS = 200;

const db = () => host.appData.openAppDatabase(APP_ID);

const COLUMNS =
    "id, name, engine, address, port, host_id, host_owner_id, project, storage_pool, client_certificate, client_key_sealed, server_fingerprint, created_at";

export async function listConnections(): Promise<ConnectionRow[]> {
    return (await db()).query<ConnectionRow>(`SELECT ${COLUMNS} FROM vm_connection ORDER BY created_at ASC LIMIT $1`, MAX_CONNECTIONS);
}

export async function findConnection(id: string): Promise<ConnectionRow | null> {
    const rows = await (await db()).query<ConnectionRow>(`SELECT ${COLUMNS} FROM vm_connection WHERE id = $1::uuid`, id);
    return rows[0] ?? null;
}

export async function insertConnection(row: Omit<ConnectionRow, "id" | "created_at">, createdBy: string): Promise<string> {
    const id = randomUUID();
    await (await db()).execute(
        `INSERT INTO vm_connection (id, name, engine, address, port, host_id, host_owner_id, project, storage_pool, client_certificate, client_key_sealed, server_fingerprint, created_by)
         VALUES ($1::uuid, $2, $3, $4, $5, $6::uuid, $7::uuid, $8, $9, $10, $11, $12, $13::uuid)`,
        id,
        row.name,
        row.engine,
        row.address,
        row.port,
        row.host_id,
        row.host_owner_id,
        row.project,
        row.storage_pool,
        row.client_certificate,
        row.client_key_sealed,
        row.server_fingerprint,
        createdBy
    );
    return id;
}

export async function removeConnection(id: string): Promise<void> {
    await (await db()).execute("DELETE FROM vm_connection WHERE id = $1::uuid", id);
}

export interface LicenseRow {
    readonly instance: string;
    readonly product_key_sealed: string | null;
    readonly kms_host: string | null;
}

export async function findLicense(connectionId: string, instance: string): Promise<LicenseRow | null> {
    const rows = await (await db()).query<LicenseRow>(
        "SELECT instance, product_key_sealed, kms_host FROM vm_license WHERE connection_id = $1::uuid AND instance = $2",
        connectionId,
        instance
    );
    return rows[0] ?? null;
}

export async function saveLicense(connectionId: string, instance: string, productKeySealed: string | null, kmsHost: string | null): Promise<void> {
    await (await db()).execute(
        `INSERT INTO vm_license (connection_id, instance, product_key_sealed, kms_host, updated_at) VALUES ($1::uuid, $2, $3, $4, now())
         ON CONFLICT (connection_id, instance) DO UPDATE SET product_key_sealed = EXCLUDED.product_key_sealed, kms_host = EXCLUDED.kms_host, updated_at = now()`,
        connectionId,
        instance,
        productKeySealed,
        kmsHost
    );
}

export async function moveLicense(from: string, instance: string, to: string): Promise<void> {
    await forgetLicense(to, instance);
    await (await db()).execute("UPDATE vm_license SET connection_id = $3::uuid WHERE connection_id = $1::uuid AND instance = $2", from, instance, to);
}

export async function forgetLicense(connectionId: string, instance: string): Promise<void> {
    await (await db()).execute("DELETE FROM vm_license WHERE connection_id = $1::uuid AND instance = $2", connectionId, instance);
}

export interface ImportRow {
    readonly id: string;
    readonly name: string;
    readonly status: "running" | "done" | "failed";
    readonly failure: string | null;
    readonly started_at: Date;
}

export async function startImport(connectionId: string, name: string, startedBy: string): Promise<string> {
    const id = randomUUID();
    await (await db()).execute(
        "INSERT INTO vm_iso_import (id, connection_id, name, status, started_by) VALUES ($1::uuid, $2::uuid, $3, 'running', $4::uuid)",
        id,
        connectionId,
        name,
        startedBy
    );
    return id;
}

export async function finishImport(id: string, failure: string | null): Promise<void> {
    await (await db()).execute(
        "UPDATE vm_iso_import SET status = $2, failure = $3, finished_at = now() WHERE id = $1::uuid",
        id,
        failure ? "failed" : "done",
        failure
    );
}

/** An import left running by a server that restarted mid-way never finishes: say so. */
export async function failStaleImports(): Promise<void> {
    await (await db()).execute(
        "UPDATE vm_iso_import SET status = 'failed', failure = 'interrupted', finished_at = now() WHERE status = 'running' AND started_at < now() - interval '7 hours'"
    );
}

export async function recentImports(connectionId: string): Promise<ImportRow[]> {
    return (await db()).query<ImportRow>(
        "SELECT id, name, status, failure, started_at FROM vm_iso_import WHERE connection_id = $1::uuid ORDER BY started_at DESC LIMIT 10",
        connectionId
    );
}
