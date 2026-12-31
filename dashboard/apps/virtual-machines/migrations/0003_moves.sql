-- The machines on their way to another server. A row lives as long as the move
-- does; the history of it is in vm_operation, under the same id.

CREATE TABLE IF NOT EXISTS vm_move (
    id uuid PRIMARY KEY,
    from_connection uuid NOT NULL REFERENCES vm_connection (id) ON DELETE CASCADE,
    to_connection uuid NOT NULL REFERENCES vm_connection (id) ON DELETE CASCADE,
    instance text NOT NULL,
    -- live, short, off
    mode text NOT NULL,
    -- copying, stopping, cleaning
    stage text NOT NULL DEFAULT 'copying',
    -- What was carried so far.
    bytes double precision NOT NULL DEFAULT 0,
    -- When whoever carries it last said so: silent for minutes, somebody else takes over.
    beat_at timestamptz NOT NULL DEFAULT now(),
    -- One move at a time for a machine.
    UNIQUE (instance, from_connection)
);

CREATE INDEX IF NOT EXISTS vm_move_from ON vm_move (from_connection);
CREATE INDEX IF NOT EXISTS vm_move_to ON vm_move (to_connection);
CREATE INDEX IF NOT EXISTS vm_move_beat ON vm_move (beat_at);
