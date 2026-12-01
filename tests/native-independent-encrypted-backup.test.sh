#!/usr/bin/env bash
set -euo pipefail
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin" "$tmp/out"
printf 'test-only\n' > "$tmp/pass"
printf 'test-only\n' > "$tmp/recipients"
chmod 600 "$tmp/pass"
cat > "$tmp/bin/psql" <<'MOCK'
#!/usr/bin/env bash
[[ "$PGSSLMODE" == verify-full ]] || exit 9
printf '180000\n'
MOCK
cat > "$tmp/bin/pg_dump" <<'MOCK'
#!/usr/bin/env bash
if [[ "${1:-}" == --version ]]; then printf 'pg_dump (PostgreSQL) %s.0\n' "${MOCK_MAJOR:-18}"; exit 0; fi
[[ "$PGSSLMODE" == verify-full ]] || exit 9
printf 'synthetic archive bytes\n'
[[ "${MOCK_DUMP_FAIL:-0}" == 0 ]]
MOCK
cat > "$tmp/bin/age" <<'MOCK'
#!/usr/bin/env bash
while [[ $# -gt 0 ]]; do if [[ "$1" == -o ]]; then out="$2"; shift 2; else shift; fi; done
cat >/dev/null
printf 'mock ciphertext only\n' > "$out"
[[ "${MOCK_AGE_FAIL:-0}" == 0 ]]
MOCK
chmod +x "$tmp/bin/"*
export PATH="$tmp/bin:$PATH"
export PGHOST=source.test PGPORT=5432 PGDATABASE=rticore_test PGUSER=test_user PGPASSFILE="$tmp/pass"
unset PGSERVICE PGSERVICEFILE PGHOSTADDR PGPASSWORD PGOPTIONS
export RTICORE_BACKUP_CONFIRM=independently_verified_source_and_storage RTICORE_BACKUP_EXPECTED_HOST=source.test RTICORE_BACKUP_EXPECTED_DATABASE=rticore_test RTICORE_BACKUP_DIR="$tmp/out" RTICORE_BACKUP_AGE_RECIPIENTS="$tmp/recipients"
script=scripts/native-independent-encrypted-backup.sh
bash -n "$script"
bash "$script"
[[ "$(find "$tmp/out" -name COMPLETE | wc -l)" -eq 1 ]]
[[ "$(find "$tmp/out" -name database.dump.age | wc -l)" -eq 1 ]]
completed="$(find "$tmp/out" -name COMPLETE -type f)"
archive_dir="$(dirname "$completed")"
(
 cd "$archive_dir"
 sha256sum -c SHA256SUMS
 grep -q '  metadata.txt
if RTICORE_BACKUP_EXPECTED_HOST=wrong.test bash "$script"; then exit 1; fi
if MOCK_MAJOR=17 bash "$script"; then exit 1; fi
if MOCK_DUMP_FAIL=1 bash "$script"; then exit 1; fi
if MOCK_AGE_FAIL=1 bash "$script"; then exit 1; fi
[[ "$(find "$tmp/out" -name COMPLETE | wc -l)" -eq 1 ]]
[[ "$(find "$tmp/out" -name '*.partial' | wc -l)" -eq 2 ]]
printf 'Mock operator backup success and fail-closed paths verified\n'
 SHA256SUMS
 grep -q '^completed_at_utc=' metadata.txt
 grep -q '^pg_dump_version=pg_dump (PostgreSQL) 18.0
if RTICORE_BACKUP_EXPECTED_HOST=wrong.test bash "$script"; then exit 1; fi
if MOCK_MAJOR=17 bash "$script"; then exit 1; fi
if MOCK_DUMP_FAIL=1 bash "$script"; then exit 1; fi
if MOCK_AGE_FAIL=1 bash "$script"; then exit 1; fi
[[ "$(find "$tmp/out" -name COMPLETE | wc -l)" -eq 1 ]]
[[ "$(find "$tmp/out" -name '*.partial' | wc -l)" -eq 2 ]]
printf 'Mock operator backup success and fail-closed paths verified\n'
 metadata.txt
 cp metadata.txt metadata.original
 printf '%s\n' 'tampered' >> metadata.txt
 if sha256sum -c SHA256SUMS >/dev/null 2>&1; then echo 'Tampered metadata accepted' >&2; exit 1; fi
 mv metadata.original metadata.txt
 sha256sum -c SHA256SUMS
 [[ ! -e COMPLETE.partial ]]
)
if RTICORE_BACKUP_EXPECTED_HOST=wrong.test bash "$script"; then exit 1; fi
if MOCK_MAJOR=17 bash "$script"; then exit 1; fi
if MOCK_DUMP_FAIL=1 bash "$script"; then exit 1; fi
if MOCK_AGE_FAIL=1 bash "$script"; then exit 1; fi
[[ "$(find "$tmp/out" -name COMPLETE | wc -l)" -eq 1 ]]
[[ "$(find "$tmp/out" -name '*.partial' | wc -l)" -eq 2 ]]
printf 'Mock operator backup success and fail-closed paths verified\n'
