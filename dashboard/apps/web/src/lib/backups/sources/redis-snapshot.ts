/**
 * The command that copies a Redis without stopping it.
 *
 * `SAVE` writes the snapshot on the thread that answers everybody, so a Redis of a few
 * gigabytes went silent for as long as its copy took. `BGSAVE` writes it from a child
 * process while the server goes on answering.
 *
 * It only says that the saving started, and refuses while another save or a rewrite of
 * the log is under way - one Redis began earlier would be a copy from before this was
 * asked for. So: wait for a quiet moment, start one, wait for it, and read whether it
 * went well. A server whose memory does not allow a child process is saved the old way,
 * which is still a copy.
 *
 * Pure: the command, run inside the container with `REDISCLI_AUTH` set.
 */

/** Plain `sh`, for the small images Redis comes in. Exits non-zero, with what Redis
 *  said, when there is no fresh snapshot. */
export function redisSnapshotShell(copyTo: string): string {
    return `
ask() { redis-cli --no-auth-warning "$@"; }
state() { ask INFO persistence | tr -d '\\r'; }
busy() { state | grep -qE '^(rdb_bgsave_in_progress|aof_rewrite_in_progress):1'; }
said=; tries=0
while [ "$tries" -lt 600 ]; do
  tries=$((tries + 1))
  if busy; then sleep 1; continue; fi
  said=$(ask BGSAVE)
  case "$said" in
    *started*) break ;;
    *progress*) sleep 1 ;;
    *) break ;;
  esac
done
case "$said" in
  *started*)
    while :; do
      now=$(state)
      case "$now" in
        *rdb_bgsave_in_progress:1*) sleep 1 ;;
        *rdb_last_bgsave_status:ok*) break ;;
        *) echo "Redis could not write its snapshot"; exit 1 ;;
      esac
    done ;;
  *fork*) [ "$(ask SAVE)" = OK ] || { echo "$said"; exit 1; } ;;
  *) echo "$said"; exit 1 ;;
esac
cp /data/dump.rdb ${copyTo}
`.trim();
}
