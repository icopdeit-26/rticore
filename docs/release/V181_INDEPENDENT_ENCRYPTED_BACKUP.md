# AN-03 independent encrypted backup (operator-only)

Neon snapshot and isolated branch capacity are exhausted. This helper streams a full logical database archive directly into age encryption without writing a plaintext archive. It does not use Neon snapshot capacity and does not mutate the source database.

Before running: approve an independently managed private storage mount with retention and adequate capacity, confirm the direct source endpoint and database from the hosting console, arrange a privileged backup operator that can read all required rows (pg_dump must not silently filter RLS data), install a compatible pg_dump/psql client and age, and provision an age public-recipient file. Keep the private decryption key separately controlled. Use a mode-0600 libpq password file, not an inline URL or shell history. Do not use a shared CI runner or public storage.

Set PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSFILE, RTICORE_BACKUP_EXPECTED_HOST, RTICORE_BACKUP_EXPECTED_DATABASE, RTICORE_BACKUP_DIR, RTICORE_BACKUP_AGE_RECIPIENTS and RTICORE_BACKUP_CONFIRM=independently_verified_source_and_storage using approved operator configuration. Run:

    bash scripts/native-independent-encrypted-backup.sh

The output contains database.dump.age, SHA256SUMS, metadata.txt and COMPLETE. A COMPLETE marker means only encrypted archive creation and ciphertext checksum verification, not decryptability or recovery certification. Failed runs must be quarantined; never treat partial artifacts as backups. The script cannot independently establish physical separation of the storage mount or authorize costs.

On a separately authorized isolated recovery host, verify checksum, decrypt using the separately controlled age identity, inspect the archive with pg_restore --list, and restore to an empty isolated database with compatible PostgreSQL version. Never point pg_restore at production. Ensure sufficient protected storage for any temporary decrypted archive, or use a reviewed streaming restore; remove temporary plaintext securely according to storage policy. Verify database roles, memberships and grants (cluster-global roles require separate inventory/recreation), extensions, data, catalog parity, sequence state and application recovery. Record actual RPO/RTO. This helper alone does not satisfy AN-03 or AN-04.

CI exercises only mock command paths and cannot certify encryption, archive completeness or actual restore.
