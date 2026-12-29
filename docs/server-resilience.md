# Keeping servers up

What Polaris does so that one service cannot take down the server it runs on.

## The overload guard

`crates/polaris-hostd/src/guard.rs`. It runs on each machine, not in the
dashboard, because the moment it is needed is the moment the machine stops
answering from outside. On the machine Polaris runs on it is a thread of the host
daemon; on any other server it is the same image, started over SSH as the
`polaris-guard` container (`lib/overload-guard/server-guard.ts`). The sandboxed
edition has no host daemon and therefore no guard.

From what nobody notices to what somebody does:

1. Every container without limits gets a ceiling: the machine's memory less a
   reserve, and 16,384 processes. Polaris's own containers get more processor
   weight.
2. When memory runs short, the container that is growing is held to what it uses
   plus half of what is left. If it goes on growing, the kernel ends a process
   inside that container instead of picking one on the machine.
3. When that container is PostgreSQL, the query using the most memory is cancelled
   first, and its connection ended if it is still there four seconds later. A
   process killed inside PostgreSQL drops every other connection; a cancelled
   query does not.
4. A container that saturates the processor for a minute is held to 70% of it.
5. About to stop answering, the largest container that is not protected is
   restarted: at most three times an hour each. Databases are never restarted.

Limits change on the running container, so nothing restarts for 1 to 4, and what
was held is let go after five minutes of calm (longer each time it repeats).

It keeps the last readings, with the three largest containers in each, synced to
the disk. A machine that went down short of memory says which container was using
it as soon as it is back.

The dashboard installs and updates it (`overload-guard`, every minute), hands it
the policy, and tells the administrators what it did. Its switches are on the
server's page; whether a service may be restarted is on the service's Settings.

## Limits

- Only PostgreSQL has its query cancelled. MySQL, MariaDB, MongoDB and Redis are
  held like any other container.
- Image builds run inside the engine, in no container the guard can see.
- A program installed on the server outside a container is not held back.
