#!/usr/bin/env bash
# Operator-only. Use a dedicated, independently provisioned, empty restore database.
# Never execute against the production endpoint. Do not share the private restore log.
set -euo pipefail
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ ${RTICORE_RESTORE_CONFIRM:-} == independently_verified_empty_isolated_target ]] || fail 'Explicit isolated restore confirmation required'
: "${PGHOST:?}" "${PGPORT:?}" "${PGDATABASE:?}" "${PGUSER:?}" "${PGPASSFILE:?}" "${RTICORE_RESTORE_EXPECTED_HOST:?}" "${RTICORE_RESTORE_EXPECTED_DATABASE:?}" "${RTICORE_RESTORE_BACKUP_DIR:?}" "${RTICORE_RESTORE_AGE_IDENTITY:?}" "${RTICORE_RESTORE_EXPECTED_ARCHIVE_SHA256:?}" "${RTICORE_RESTORE_EXPECTED_METADATA_SHA256:?}" "${RTICORE_RESTORE_EVIDENCE_DIR:?}"
[[ "$PGHOST" == "$RTICORE_RESTORE_EXPECTED_HOST" && "$PGDATABASE" == "$RTICORE_RESTORE_EXPECTED_DATABASE" ]] || fail 'Target identity mismatch'
[[ "$PGHOST" =~ ^[a-zA-Z0-9.-]+$ && "$PGHOST" != *-pooler* && "$PGPORT" =~ ^[0-9]+$ && "$PGDATABASE" =~ ^[a-zA-Z0-9_-]+$ && "$PGUSER" =~ ^[a-zA-Z0-9_.-]+$ ]] || fail 'Direct PostgreSQL endpoint required'
[[ -z ${PGSERVICE:-}${PGSERVICEFILE:-}${PGHOSTADDR:-}${PGPASSWORD:-}${PGOPTIONS:-} ]] || fail 'Conflicting or unsafe libpq environment'
[[ "$RTICORE_RESTORE_EXPECTED_ARCHIVE_SHA256" =~ ^[a-f0-9]{64}$ && "$RTICORE_RESTORE_EXPECTED_METADATA_SHA256" =~ ^[a-f0-9]{64}$ ]] || fail 'Independently verified checksum values required'
[[ -f "$PGPASSFILE" && -r "$PGPASSFILE" && -f "$RTICORE_RESTORE_AGE_IDENTITY" && -r "$RTICORE_RESTORE_AGE_IDENTITY" && -d "$RTICORE_RESTORE_EVIDENCE_DIR" ]] || fail 'Private operator files and evidence directory required'
for cmd in pg_restore psql age sha256sum mktemp cp awk; do command -v "$cmd" >/dev/null || fail "Required tool missing: $cmd"; done
for file in database.dump.age metadata.txt SHA256SUMS COMPLETE; do
 [[ -f "$RTICORE_RESTORE_BACKUP_DIR/$file" && ! -L "$RTICORE_RESTORE_BACKUP_DIR/$file" && -s "$RTICORE_RESTORE_BACKUP_DIR/$file" ]] || fail 'Incomplete or unexpected archive bundle'
done
work="$(mktemp -d "$RTICORE_RESTORE_EVIDENCE_DIR/restore-XXXXXXXX")"
trap 'if [[ ! -f "$work/RESTORE_COMPLETE" ]]; then printf "%s\n" "Restore not certified; quarantine isolated target and private evidence." >&2; fi' EXIT
# Copy encrypted bytes into a private directory to avoid changes between checks and restore.
cp -- "$RTICORE_RESTORE_BACKUP_DIR/database.dump.age" "$RTICORE_RESTORE_BACKUP_DIR/metadata.txt" "$RTICORE_RESTORE_BACKUP_DIR/SHA256SUMS" "$work/"
expected="$(printf '%s  database.dump.age\n%s  metadata.txt' "$RTICORE_RESTORE_EXPECTED_ARCHIVE_SHA256" "$RTICORE_RESTORE_EXPECTED_METADATA_SHA256")"
[[ "$(cat "$work/SHA256SUMS")" == "$expected" ]] || fail 'Manifest does not match independently verified checksums'
( cd "$work"; sha256sum -c SHA256SUMS >/dev/null )
# Parse only the required fields. Never source or execute archive metadata.
field() { awk -F= -v key="$1" '$1==key {n++; sub(/^[^=]*=/,""); value=$0} END {if(n!=1)exit 1; print value}' "$work/metadata.txt"; }
source_host="$(field source_host)"
source_db="$(field source_database)"
source_version="$(field server_version_num)"
[[ "$source_host" =~ ^[a-zA-Z0-9.-]+$ && "$source_db" =~ ^[a-zA-Z0-9_-]+$ && "$source_version" =~ ^[0-9]+$ ]] || fail 'Invalid source metadata'
[[ "${source_host,,}" != "${PGHOST,,}" ]] || fail 'Restore must use a different independently verified host'
[[ "$(field source_tls)" == verified && "$(field status)" == encrypted_dump_created_not_restore_certified ]] || fail 'Unverified source metadata'
export PGSSLMODE=verify-full PGGSSENCMODE=disable PGCONNECT_TIMEOUT=10
identity="$(psql --no-password -X -Atq -v ON_ERROR_STOP=1 -c "SELECT current_setting('server_version_num'),current_database(),current_user,COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()),false)")"
IFS='|' read -r server actual_db actual_role tls <<< "$identity"
[[ "$server" =~ ^[0-9]+$ && "$identity" == "$server|$PGDATABASE|$PGUSER|t" ]] || fail 'Target database, role or TLS mismatch'
(( server / 10000 >= source_version / 10000 )) || fail 'Target server older than source'
version="$(pg_restore --version)"
[[ "$version" =~ ([0-9]+)\.[0-9]+ ]] || fail 'Unknown pg_restore version'
(( ${BASH_REMATCH[1]} >= server / 10000 )) || fail 'Restore client older than target'
# Roles must already be provisioned on this isolated server. Preserve ownership and ACLs.
# Reject existing user objects; the operator must also ensure exclusive target access.
empty="$(psql --no-password -X -Atq -v ON_ERROR_STOP=1 -c "SELECT (NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname NOT IN ('pg_catalog','information_schema','public') AND nspname NOT LIKE 'pg_%') AND NOT EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace) AND NOT EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace='public'::regnamespace) AND NOT EXISTS(SELECT 1 FROM pg_type WHERE typnamespace='public'::regnamespace) AND NOT EXISTS(SELECT 1 FROM pg_extension WHERE extname<>'plpgsql'))")"
[[ "$empty" == t ]] || fail 'Restore target is not empty'
# Authenticate the entire ciphertext first, then stream plaintext directly into pg_restore.
# No plaintext archive on disk, no destructive clean/create options, no ACL/owner suppression.
age -d -i "$RTICORE_RESTORE_AGE_IDENTITY" "$work/database.dump.age" >/dev/null
started="$(date -u +%Y%m%dT%H%M%SZ)"
age -d -i "$RTICORE_RESTORE_AGE_IDENTITY" "$work/database.dump.age" | pg_restore --no-password --exit-on-error --single-transaction --dbname "$PGDATABASE" >"$work/restore.log" 2>&1
finished="$(date -u +%Y%m%dT%H%M%SZ)"
printf 'archive_sha256=%s\nmetadata_sha256=%s\nrestore_started_utc=%s\nrestore_completed_utc=%s\nstatus=restored_not_parity_certified\n' "$RTICORE_RESTORE_EXPECTED_ARCHIVE_SHA256" "$RTICORE_RESTORE_EXPECTED_METADATA_SHA256" "$started" "$finished" >"$work/restore-result.txt"
printf '%s\n' 'Restore completed; independent parity, role/ACL, sequence and rollback validation still required.' >"$work/RESTORE_COMPLETE.partial"
mv "$work/RESTORE_COMPLETE.partial" "$work/RESTORE_COMPLETE"
printf '%s\n' 'Isolated restore completed; not a release certification.'
