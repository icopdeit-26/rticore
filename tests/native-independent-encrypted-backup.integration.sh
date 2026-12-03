#!/usr/bin/env bash
# Synthetic isolated CI only; no production endpoints or keys.
set -euo pipefail
umask 077
tmp="$(mktemp -d)"
cleanup() {
 for cluster in data restore-data; do
  if [[ -f "$tmp/$cluster/postmaster.pid" ]]; then pg_ctl -D "$tmp/$cluster" -m immediate -w stop >/dev/null 2>&1 || true; fi
 done
 rm -rf "$tmp"
}
trap cleanup EXIT
unset PGSERVICE PGSERVICEFILE PGHOSTADDR PGPASSWORD PGOPTIONS PGSSLCRL PGSSLCRLDIR PGSSLCERT PGSSLKEY
export PGHOST=127.0.0.1 PGPORT=55431 PGUSER=backup_test PGDATABASE=postgres
export PGSSLMODE=verify-full PGSSLROOTCERT="$tmp/server.crt" PGPASSFILE="$tmp/pgpass" PGGSSENCMODE=disable
printf '%s\n' 'synthetic-ci-only-password' > "$tmp/password"
printf '%s\n' '127.0.0.1:55431:*:backup_test:synthetic-ci-only-password' '127.0.0.2:55432:*:backup_test:synthetic-ci-only-password' > "$PGPASSFILE"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=localhost' -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1,IP:127.0.0.2' -keyout "$tmp/server.key" -out "$PGSSLROOTCERT" >/dev/null 2>&1
chmod 600 "$tmp/server.key" "$PGPASSFILE"
initdb -D "$tmp/data" --username="$PGUSER" --pwfile="$tmp/password" --auth-local=trust --auth-host=scram-sha-256 >/dev/null
pg_ctl -D "$tmp/data" -l "$tmp/server.log" -o "-p $PGPORT -h 127.0.0.1 -k $tmp -c ssl=on -c ssl_cert_file=$PGSSLROOTCERT -c ssl_key_file=$tmp/server.key" -w start >/dev/null
createdb --no-password fixture_source

export PGDATABASE=fixture_source
psql --no-password -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE public.accounts(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id text NOT NULL, name text NOT NULL);
CREATE TABLE public.entries(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, account_id bigint NOT NULL REFERENCES public.accounts(id), amount bigint NOT NULL CHECK(amount >= 0));
CREATE INDEX entries_account_idx ON public.entries(account_id);
CREATE ROLE fixture_reader NOLOGIN;
GRANT SELECT (amount) ON public.entries TO fixture_reader;
CREATE SEQUENCE public.fixture_owned_seq OWNED BY public.entries.amount;
INSERT INTO public.accounts(tenant_id,name) VALUES ('tenant-a','Synthetic A'),('tenant-b','Synthetic B');
INSERT INTO public.entries(account_id,amount) VALUES (1,100),(2,200);
ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public.accounts USING(tenant_id=current_setting('fixture.tenant',true));
SQL
# Check actual connection is encrypted.
[[ "$(psql --no-password -X -Atq -v ON_ERROR_STOP=1 -c 'SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')" == t ]]
age-keygen -o "$tmp/identity" 2>/dev/null
age-keygen -y "$tmp/identity" > "$tmp/recipients"
mkdir "$tmp/encrypted"
export RTICORE_BACKUP_CONFIRM=independently_verified_source_and_storage RTICORE_BACKUP_EXPECTED_HOST="$PGHOST" RTICORE_BACKUP_EXPECTED_DATABASE="$PGDATABASE" RTICORE_BACKUP_DIR="$tmp/encrypted" RTICORE_BACKUP_AGE_RECIPIENTS="$tmp/recipients"
bash scripts/native-independent-encrypted-backup.sh
mapfile -t completed < <(find "$tmp/encrypted" -name COMPLETE -type f)
[[ "${#completed[@]}" -eq 1 ]]
out="$(dirname "${completed[0]}")"
(cd "$out"; sha256sum -c SHA256SUMS)
# Confirm incorrect key cannot decrypt, then restore via a pipe (no plaintext file).
age-keygen -o "$tmp/wrong-identity" 2>/dev/null
if age -d -i "$tmp/wrong-identity" "$out/database.dump.age" >/dev/null 2>&1; then echo 'Wrong identity accepted' >&2; exit 1; fi
# Separate local cluster and endpoint; synthetic CI, not independent infrastructure certification.
initdb -D "$tmp/restore-data" --username="$PGUSER" --pwfile="$tmp/password" --auth-local=trust --auth-host=scram-sha-256 >/dev/null
pg_ctl -D "$tmp/restore-data" -l "$tmp/restore-server.log" -o "-p 55432 -h 127.0.0.2 -k $tmp -c ssl=on -c ssl_cert_file=$PGSSLROOTCERT -c ssl_key_file=$tmp/server.key" -w start >/dev/null
PGHOST=127.0.0.2 PGPORT=55432 PGDATABASE=postgres createdb --no-password fixture_restore
PGHOST=127.0.0.2 PGPORT=55432 psql --no-password -X -v ON_ERROR_STOP=1 -d fixture_restore -c 'CREATE ROLE fixture_reader NOLOGIN' >/dev/null
mkdir "$tmp/restore-evidence"
export RTICORE_RESTORE_CONFIRM=independently_verified_empty_isolated_target RTICORE_RESTORE_EXPECTED_HOST=127.0.0.2 RTICORE_RESTORE_EXPECTED_DATABASE=fixture_restore
export RTICORE_RESTORE_BACKUP_DIR="$out" RTICORE_RESTORE_EVIDENCE_DIR="$tmp/restore-evidence"
export RTICORE_RESTORE_EXPECTED_ARCHIVE_SHA256="$(sha256sum "$out/database.dump.age" | awk '{print $1}')"
export RTICORE_RESTORE_EXPECTED_METADATA_SHA256="$(sha256sum "$out/metadata.txt" | awk '{print $1}')"
# Real operator rejects the wrong key before changing the target.
if PGHOST=127.0.0.2 PGPORT=55432 PGDATABASE=fixture_restore RTICORE_RESTORE_AGE_IDENTITY="$tmp/wrong-identity" bash scripts/native-independent-encrypted-restore.sh >"$tmp/wrong-restore.log" 2>&1; then
 echo 'Restore operator accepted wrong key' >&2; exit 1
fi
[[ "$(PGHOST=127.0.0.2 PGPORT=55432 psql --no-password -X -Atq -v ON_ERROR_STOP=1 -d fixture_restore -c "SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace")" == 0 ]]
PGHOST=127.0.0.2 PGPORT=55432 PGDATABASE=fixture_restore RTICORE_RESTORE_AGE_IDENTITY="$tmp/identity" bash scripts/native-independent-encrypted-restore.sh
mapfile -t restored < <(find "$tmp/restore-evidence" -name RESTORE_COMPLETE -type f)
[[ "${#restored[@]}" -eq 1 ]]
grep -qx 'status=restored_not_parity_certified' "$(dirname "${restored[0]}")/restore-result.txt"
# A second restore into a populated target must fail.
if PGHOST=127.0.0.2 PGPORT=55432 PGDATABASE=fixture_restore RTICORE_RESTORE_AGE_IDENTITY="$tmp/identity" bash scripts/native-independent-encrypted-restore.sh >"$tmp/nonempty-restore.log" 2>&1; then
 echo 'Restore operator accepted populated target' >&2; exit 1
fi
grep -q 'Restore target is not empty' "$tmp/nonempty-restore.log"
# Compare data plus representative schema and sequence state.
query="SELECT jsonb_build_object('accounts',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.accounts a),'entries',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM public.entries e),'constraints',(SELECT count(*) FROM pg_constraint WHERE connamespace='public'::regnamespace),'indexes',(SELECT count(*) FROM pg_indexes WHERE schemaname='public'),'rls',(SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='public.accounts'::regclass),'policies',(SELECT count(*) FROM pg_policies WHERE schemaname='public'),'sequence',(SELECT last_value FROM public.accounts_id_seq));"
a="$(psql --no-password -X -Atq -v ON_ERROR_STOP=1 -d fixture_source -c "$query")"
b="$(PGHOST=127.0.0.2 PGPORT=55432 psql --no-password -X -Atq -v ON_ERROR_STOP=1 -d fixture_restore -c "$query")"
[[ "$a" == "$b" ]] || { echo 'Fixture restore mismatch' >&2; exit 1; }
printf '%s\n' 'Actual synthetic PostgreSQL backup and restore operator, separate clusters, TLS, wrong-key/nonempty rejection and representative parity PASS'

# Exercise the actual recovery catalog query against both synthetic clusters.
sequence_sql="$(cat scripts/native-recovery-sequence-catalog.sql)"
sequence_query="SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY sequencename COLLATE \"C\"),'[]'::jsonb) FROM ($sequence_sql) s"
source_sequences="$(psql --no-password -X -Atq -v ON_ERROR_STOP=1 -d fixture_source -c "$sequence_query")"
restore_sequences() {
 PGHOST=127.0.0.2 PGPORT=55432 psql --no-password -X -Atq -v ON_ERROR_STOP=1 -d fixture_restore -c "$sequence_query"
}
[[ "$source_sequences" == "$(restore_sequences)" ]] || { echo 'Sequence ownership parity mismatch' >&2; exit 1; }
# Detach only the synthetic fixture sequence. Numeric sequence state is unchanged.
PGHOST=127.0.0.2 PGPORT=55432 psql --no-password -X -v ON_ERROR_STOP=1 -d fixture_restore -c 'ALTER SEQUENCE public.fixture_owned_seq OWNED BY NONE' >/dev/null
[[ "$source_sequences" != "$(restore_sequences)" ]] || { echo 'Detached sequence ownership was not detected' >&2; exit 1; }
PGHOST=127.0.0.2 PGPORT=55432 psql --no-password -X -v ON_ERROR_STOP=1 -d fixture_restore -c 'ALTER SEQUENCE public.fixture_owned_seq OWNED BY public.entries.amount' >/dev/null
[[ "$source_sequences" == "$(restore_sequences)" ]] || { echo 'Reattached sequence ownership mismatch' >&2; exit 1; }
printf '%s\n' 'Actual sequence ownership positive, detached and reattached parity PASS'

# Column privileges must survive restore, not just relation-level ACLs.
grants_sql="$(cat scripts/native-recovery-grants-catalog.sql)"
grants_query="SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY to_jsonb(g)::text COLLATE \"C\"),'[]'::jsonb) FROM ($grants_sql) g"
source_grants="$(psql --no-password -X -Atq -v ON_ERROR_STOP=1 -d fixture_source -c "$grants_query")"
restore_grants() {
 PGHOST=127.0.0.2 PGPORT=55432 psql --no-password -X -Atq -v ON_ERROR_STOP=1 -d fixture_restore -c "$grants_query"
}
[[ "$source_grants" == "$(restore_grants)" ]] || { echo 'Restored ACL mismatch' >&2; exit 1; }
PGHOST=127.0.0.2 PGPORT=55432 psql --no-password -X -v ON_ERROR_STOP=1 -d fixture_restore -c 'REVOKE SELECT (amount) ON public.entries FROM fixture_reader' >/dev/null
[[ "$source_grants" != "$(restore_grants)" ]] || { echo 'Missing column privilege was not detected' >&2; exit 1; }
PGHOST=127.0.0.2 PGPORT=55432 psql --no-password -X -v ON_ERROR_STOP=1 -d fixture_restore -c 'GRANT SELECT (amount) ON public.entries TO fixture_reader' >/dev/null
[[ "$source_grants" == "$(restore_grants)" ]] || { echo 'Reinstated column privilege mismatch' >&2; exit 1; }
printf '%s\n' 'Actual relation and column ACL parity, missing grant and reinstatement PASS'
