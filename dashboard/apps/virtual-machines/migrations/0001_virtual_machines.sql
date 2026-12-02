-- Virtual machines: the hypervisors Polaris talks to, the licences kept beside
-- Windows machines, and installer ISOs being brought in from a link. The
-- machines themselves live in the hypervisor and are read from it.

CREATE TABLE IF NOT EXISTS vm_connection (
    id uuid PRIMARY KEY,
    name text NOT NULL,
    engine text NOT NULL DEFAULT 'incus',
    -- host:port of the API; through host_id's SSH session when that is set.
    address text NOT NULL,
    port integer NOT NULL,
    -- The enrolled Polaris server it runs on, reached over its SSH session.
    host_id uuid,
    -- The account that enrolled that server: whose server list it is read from.
    host_owner_id uuid,
    project text NOT NULL DEFAULT 'default',
    storage_pool text NOT NULL DEFAULT 'default',
    client_certificate text NOT NULL,
    -- The client key, sealed under the instance's master key; never stored plain.
    client_key_sealed text NOT NULL,
    -- SHA-256 of the server's certificate, lowercase hex: the pin.
    server_fingerprint text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS vm_connection_created_at ON vm_connection (created_at);

CREATE TABLE IF NOT EXISTS vm_licence (
    connection_id uuid NOT NULL REFERENCES vm_connection (id) ON DELETE CASCADE,
    instance text NOT NULL,
    -- The person's own Windows product key, sealed.
    product_key_sealed text,
    kms_host text,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (connection_id, instance)
);

CREATE TABLE IF NOT EXISTS vm_iso_import (
    id uuid PRIMARY KEY,
    connection_id uuid NOT NULL REFERENCES vm_connection (id) ON DELETE CASCADE,
    name text NOT NULL,
    -- running, done, failed
    status text NOT NULL,
    failure text,
    started_by uuid NOT NULL,
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS vm_iso_import_connection ON vm_iso_import (connection_id, started_at DESC);
