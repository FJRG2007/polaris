-- What is done to each machine and by whom, and which machines pause by
-- themselves when nobody uses them.

CREATE TABLE IF NOT EXISTS vm_operation (
    id uuid PRIMARY KEY,
    connection_id uuid NOT NULL REFERENCES vm_connection (id) ON DELETE CASCADE,
    instance text NOT NULL,
    -- create, start, stop, restart, pause, resume, copy, resize, delete, ...
    action text NOT NULL,
    -- What it was about beside the machine: a snapshot's name, the copy's name.
    subject text,
    -- The account that asked; null when Polaris did it by itself.
    actor_id uuid,
    -- running, done, failed
    status text NOT NULL,
    -- Why it failed, as one of the engine's codes: never its own words.
    failure text,
    -- To the millisecond, as a page's cursor carries it.
    started_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
    finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS vm_operation_started ON vm_operation (started_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS vm_operation_instance ON vm_operation (connection_id, instance, started_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS vm_operation_running ON vm_operation (started_at) WHERE status = 'running';

CREATE TABLE IF NOT EXISTS vm_idle (
    connection_id uuid NOT NULL REFERENCES vm_connection (id) ON DELETE CASCADE,
    instance text NOT NULL,
    minutes integer NOT NULL,
    -- The last reading, compared with the next one.
    read_at timestamptz,
    cpu_seconds double precision,
    network_bytes double precision,
    -- When it was last seen working, or somebody worked in it through Polaris.
    active_at timestamptz NOT NULL DEFAULT now(),
    -- Set while it is paused because nobody used it; null when somebody paused it.
    paused_at timestamptz,
    PRIMARY KEY (connection_id, instance)
);
