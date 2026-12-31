-- The number each machine is protected under in Backups. It stays the machine's when it
-- moves to another server, and after it is gone, so that its copies can still be put back.

CREATE TABLE IF NOT EXISTS vm_backup (
    id uuid PRIMARY KEY,
    -- No reference: copies outlive the hypervisor being disconnected.
    connection_id uuid NOT NULL,
    instance text NOT NULL,
    -- Deferrable is checked at the end of a statement, which lets a move swap two.
    CONSTRAINT vm_backup_machine UNIQUE (connection_id, instance) DEFERRABLE INITIALLY IMMEDIATE
);
