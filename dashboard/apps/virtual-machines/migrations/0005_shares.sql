-- The ports of machines that are on an address of their own. Polaris keeps the share
-- itself; this is which machine it belongs to, so it follows it and ends with it.

CREATE TABLE IF NOT EXISTS vm_share (
    share_id uuid PRIMARY KEY,
    owner_id uuid NOT NULL,
    -- No reference: what is open must still be closed once the hypervisor is disconnected.
    connection_id uuid NOT NULL,
    instance text NOT NULL,
    -- Where the share leads now, compared with where the machine is.
    host_id uuid NOT NULL,
    address text NOT NULL,
    -- Since when its server says there is no such machine.
    missing_since timestamptz
);

CREATE INDEX IF NOT EXISTS vm_share_machine ON vm_share (connection_id, instance);
