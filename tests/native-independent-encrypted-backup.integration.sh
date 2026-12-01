#!/usr/bin/env bash
# Synthetic isolated CI only; no production endpoints or keys.
set -euo pipefail
umask 077
tmp="$(mktemp -d)"
cleanup() {
 if [[ -f "$tmp/data/postmaster.pid" ]]; then pg_ctl -D "$tmp/data" -m immediate -w stop >/dev/null 2>&1 || true; fi
 rm -rf "$tmp"
}
trap cleanup EXIT
unset PGSERVICE PGSERVICEFILE PGHOSTADDR PGPASSWORD PGOPTIONS PGSSLCRL PGSSLCRLDIR PGSSLCERT PGSSLKEY
export PGHOST=127.0.0.1 PGPORT=55431 PGUSER=backup_test PGDATABASE=postgres
export PGSSLMODE=verify-full PGSSLROOTCERT="$tmp/server.crt" PGPASSFILE="$tmp/pgpass" PGGSSENCMODE=disable
printf '%s\n' 'synthetic-ci-only-password' > "$tmp/password"
printf '%s\n' '127.0.0.1:55431:*:backup_test:synthetic-ci-only-password' > "$PGPASSFILE"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=localhost' -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' -keyout "$tmp/server.key" -out "$PGSSLROOTCERT" >/dev/null 2>&1
chmod 600 "$tmp/server.key" "$PGPASSFILE"
initdb -D "$tmp/data" --username="$PGUSER" --pwfile="$tmp/password" --auth-local=trust --auth-host=scram-sha-256 >/dev/null
pg_ctl -D "$tmp/data" -l "$tmp/server.log" -o "-p $PGPORT -h 127.0.0.1 -k $tmp -c ssl=on -c ssl_cert_file=$PGSSLROOTCERT -c ssl_key_file=$tmp/server.key" -w start >/dev/null
createdb --no-password fixture_source
createdb --no-password fixture_restore
export PGDATABASE=fixture_source
psql --no-password -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE public.accounts(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id text NOT NULL, name text NOT NULL);
CREATE TABLE public.entries(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, account_id bigint NOT NULL REFERENCES public.accounts(id), amount bigint NOT NULL CHECK(amount >= 0));
CREATE INDEX entries_account_idx ON public.entries(account_id);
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
age -d -i "$tmp/identity" "$out/database.dump.age" | pg_restore --no-password --exit-on-error --dbname=fixture_restore
# Compare data plus representative schema and sequence state.
query="SELECT jsonb_build_object('accounts',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.accounts a),'entries',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM public.entries e),'constraints',(SELECT count(*) FROM pg_constraint WHERE connamespace='public'::regnamespace),'indexes',(SELECT count(*) FROM pg_indexes WHERE schemaname='public'),'rls',(SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='public.accounts'::regclass),'policies',(SELECT count(*) FROM pg_policies WHERE schemaname='public'),'sequence',(SELECT last_value FROM public.accounts_id_seq));"
a="$(psql --no-password -X -Atq -v ON_ERROR_STOP=1 -d fixture_source -c "$query")"
b="$(psql --no-password -X -Atq -v ON_ERROR_STOP=1 -d fixture_restore -c "$query")"
[[ "$a" == "$b" ]] || { echo 'Fixture restore mismatch' >&2; exit 1; }
printf '%s\n' 'Actual synthetic PostgreSQL encrypted backup, TLS, wrong-key rejection and isolated database restore PASS'
