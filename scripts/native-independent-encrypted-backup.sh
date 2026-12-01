#!/usr/bin/env bash
# Operator-only. Never run this with production credentials in a shared CI runner.
set -euo pipefail
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ ${RTICORE_BACKUP_CONFIRM:-} == independently_verified_source_and_storage ]] || fail 'Explicit operator confirmation required'
: "${PGHOST:?}" "${PGPORT:?}" "${PGDATABASE:?}" "${PGUSER:?}" "${PGPASSFILE:?}" "${RTICORE_BACKUP_EXPECTED_HOST:?}" "${RTICORE_BACKUP_EXPECTED_DATABASE:?}" "${RTICORE_BACKUP_DIR:?}" "${RTICORE_BACKUP_AGE_RECIPIENTS:?}"
[[ "$PGHOST" == "$RTICORE_BACKUP_EXPECTED_HOST" && "$PGDATABASE" == "$RTICORE_BACKUP_EXPECTED_DATABASE" ]] || fail 'Source identity mismatch'
[[ "$PGHOST" =~ ^[a-zA-Z0-9.-]+$ && "$PGHOST" != *-pooler* && "$PGPORT" =~ ^[0-9]+$ ]] || fail 'Use an independently verified direct PostgreSQL endpoint'
[[ "$PGDATABASE" =~ ^[a-zA-Z0-9_-]+$ && "$PGUSER" =~ ^[a-zA-Z0-9_.-]+$ ]] || fail 'Unsupported database or user name'
[[ -z ${PGSERVICE:-}${PGSERVICEFILE:-}${PGHOSTADDR:-}${PGPASSWORD:-}${PGOPTIONS:-} ]] || fail 'Conflicting or unsafe libpq environment'
[[ -r "$PGPASSFILE" && -f "$PGPASSFILE" && -r "$RTICORE_BACKUP_AGE_RECIPIENTS" && -s "$RTICORE_BACKUP_AGE_RECIPIENTS" && -d "$RTICORE_BACKUP_DIR" ]] || fail 'Password file, age recipients and external backup directory required'
for cmd in pg_dump psql age sha256sum mktemp; do command -v "$cmd" >/dev/null || fail "Required tool missing: $cmd"; done
export PGSSLMODE=verify-full PGGSSENCMODE=disable PGCONNECT_TIMEOUT=10
# Confirm client/server major versions before invoking pg_dump.
identity="$(psql --no-password -X -Atq -v ON_ERROR_STOP=1 -c "SELECT current_setting('server_version_num'), current_database(), current_user, COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()),false)")"
IFS='|' read -r server actual_database actual_role actual_tls <<< "$identity"
[[ "$server" =~ ^[0-9]+$ ]] || fail 'Invalid server version'
[[ "$identity" == "$server|$PGDATABASE|$PGUSER|t" ]] || fail 'Connected database, role or TLS verification mismatch'
version="$(pg_dump --version)"
[[ "$version" =~ ([0-9]+)\.[0-9]+ ]] || fail 'Unknown pg_dump version'
(( ${BASH_REMATCH[1]} >= server / 10000 )) || fail 'pg_dump client older than server'
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
out="$(mktemp -d "$RTICORE_BACKUP_DIR/rticore-${stamp}-XXXXXX")"
# A failed run leaves only an incomplete encrypted file, never a plaintext dump.
trap 'if [[ ! -f "$out/COMPLETE" ]]; then printf "%s\n" "Backup incomplete; quarantine the encrypted partial output." >&2; fi' EXIT
pg_dump --no-password --format=custom --lock-wait-timeout=15s | age -R "$RTICORE_BACKUP_AGE_RECIPIENTS" -o "$out/database.dump.age.partial"
[[ -s "$out/database.dump.age.partial" ]] || fail 'Empty encrypted output'
mv "$out/database.dump.age.partial" "$out/database.dump.age"
# Bind recovery metadata to the archive checksum set; do not publish COMPLETE until verified.
finished="$(date -u +%Y%m%dT%H%M%SZ)"
printf 'timestamp_utc=%s\ncompleted_at_utc=%s\nserver_version_num=%s\npg_dump_version=%s\nsource_host=%s\nsource_port=%s\nsource_database=%s\nsource_role=%s\nsource_tls=verified\nstatus=encrypted_dump_created_not_restore_certified\n' "$stamp" "$finished" "$server" "$version" "$PGHOST" "$PGPORT" "$actual_database" "$actual_role" > "$out/metadata.txt"
( cd "$out"; sha256sum database.dump.age metadata.txt > SHA256SUMS; sha256sum -c SHA256SUMS >/dev/null )
printf '%s\n' 'Encrypted archive created; isolated restore and key verification still required.' > "$out/COMPLETE.partial"
mv "$out/COMPLETE.partial" "$out/COMPLETE"
printf '%s\n' "Encrypted backup created: $out"
