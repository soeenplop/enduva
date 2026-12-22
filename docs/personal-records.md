# Historical AI personal records (#525)

The AI context uses only stored stream efforts. The records endpoint also handles summary records and legacy
Storage objects and keeps its separate reader.

## Strict cutoff and ties

Represent a start as signed microseconds from 2000-01-01 UTC. The high hexadecimal digit ranges from −8 to 7,
and each of the remaining 15 digits ranges from 0 to 15. Each live effort is indexed under its 16 successive
prefixes. Level 0 keeps every bit, and level 15 keeps the signed high digit.

Every start strictly before the cutoff first differs from it at exactly one digit. Its more significant digits
match and that digit is smaller. At each level the reader enumerates those smaller siblings by subtracting
1 through the current digit (offset by 8 at the signed level) from the cutoff prefix. These buckets are disjoint,
cover every earlier start and exclude equality, down to one microsecond.

For each standard distance there are at most 240 B-tree seeks, independent of history length. Equality on tenant,
sport, distance, level and bucket leaves the index ordered by elapsed seconds and then earliest start. Each seek
returns at most one candidate. Picking the best of these gives the same ordering across buckets, including ties.
No activity join or liveness filter follows the seek. Tree height, caching and MVCC cleanup still affect physical I/O.

## Writes and rollout

The storage trade-off is 16 rows and their indexes per distinct live stream distance. Replacing a stream or
editing sport, start or deletion status refreshes only that activity. Bulk imports never recalculate a suffix of
other activities. Hard deletes cascade through the composite stream ownership key. Runtime writes use the
caller's RLS identity. The export already includes the source data.

The migration runner builds the stream ownership index concurrently, retrying an interrupted invalid build.
The first migration attaches it as a constraint and installs the triggers under a two-second lock timeout.
The next step scans stream IDs by primary key in separate transactions of at most 64 streams, as the migrator
using the temporarily granted cross-tenant role. A transaction advisory lock per activity serializes refreshes.
Each refresh re-reads both sources after acquiring the lock under READ COMMITTED. Inserts behind the cursor
run the same trigger. The backfill does not change stream timestamps or revisions.

The old reader stays correct throughout. The readiness migration revokes the temporary grants after the last
batch. Deployment waits for the migration job before starting the new API and worker. If interrupted, rerun
the same migration job. The backfill restarts from the beginning and safely replaces any rows already written.
