# Application storage encryption

For a first deployment, shipping the image before provisioning the key and running the offline migration will stop Anansi. Do not deploy it as a routine rolling update.

## Coverage and limits

- The registry in `src/server/storage/fields.ts` covers personal text, private JSON, profile dates, birthdays, credentials and file metadata across 32 tables. Add a migration and tests whenever you add a protected field. A Drizzle driver codec encrypts writes and decrypts results. Raw SQL must handle ciphertext. Queries that compare encrypted content run in application memory.
- Each installation has one 256-bit secret. HKDF-SHA256 separates column keys. AES-256-GCM uses a fresh random 96-bit nonce per value. Four exact lookup fields use deterministic [AES-SIV](https://www.rfc-editor.org/info/rfc5297/) with a 64-byte key. Equality within those fields is visible. SQL defaults for empty journal content, highlights and block content remain recognizable. Column authentication does not prevent replay or swapping values between rows of the same column. The key is shared by accounts in the installation.
- Each object gets a fresh 32-byte salt and a key derived from the installation secret, salt and logical object name. AES-256-GCM authenticates each 1 MiB chunk, including its position and total file length. Temporary media uses a separate random in-memory key. A range read authenticates only the requested chunks. The storage path is `sealed/<key fingerprint>/files/<id>`.
- IDs, relations, dates used for scheduling and indexing, timestamps, sizes, counts, enums, flags, graph geometry, external identifiers and some operational data stay readable. This does not hide activity patterns. The running app can decrypt data. Root, a compromised server process or code running with its key access can read it. The TPM credential is machine-bound without boot PCR policy. It does not protect a stolen running machine.
- Filesystem snapshots, WAL, old tuples, previous downloads, object history, logs, device caches, screenshots and data sent to integrations are outside this migration. No ZFS settings change. Inventory old copies separately. Removing logical rows or objects does not erase historical blocks.
- The browser encrypts new exports with an independent random 256-bit key. Store that key separately for each export. Import accepts the encrypted file and older JSON. Exports omit avatar and contact pictures and file bodies over 10 MB. They cannot serve as full disaster recovery copies.

## Provisioning and recovery

Use a protected operator environment. Keep raw keys out of Git, shell arguments, process environments, container layers and persistent files. The key tool reads 64 random hex characters from standard input. Supply them via a protected secret input, with a separate password manager copy. Run it with permission to use the TPM.

- `node scripts/storage-key.mjs create <stem>` creates a random data root, checks both decryption paths and writes only a TPM credential and an AES-GCM recovery envelope. The files have suffixes `.cred` and `.recovery`. It refuses to overwrite either.
- Keep the recovery envelope and key in separate failure domains. The recovery key alone cannot reconstruct the data root. Test `verify` with both files. To move to a new TPM, copy the envelope to a new stem, run `restore` with the same offline secret, then `verify`. To replace just the recovery secret, copy the credential to a new stem and run `rewrap` with the new secret. Earlier envelopes remain valid with their earlier secrets.
- Provide the credential to a service using systemd encrypted credentials named `anansi-key`. Set `ANANSI_KEY_FILE` to the read-only runtime path of the decrypted **raw 32 bytes**. Mount only this file inside the app. Use the same key for maintenance and server processes. Keep the recovery secret outside the app. A local development database without this variable remains plaintext. Use only disposable data there.

## Offline cutover

1. Stop all writers including background jobs. Retain a verified, access-controlled full database and object backup. Rehearse recovery on a separate database and bucket. Allow space for both object generations and temporary encrypted media.
2. Use the matching source checkout with dependencies installed and the intended DATABASE_URL and S3 variables. Apply `pnpm db:migrate` including 0023. Schema migration alone does not encrypt records. Do not run the older app against this schema.
3. Set ANANSI_KEY_FILE. Run `pnpm exec tsx scripts/storage.ts seal --offline` once. The tool copies each referenced file into a new namespace and checks its decrypted hash. It rewrites records inside one database transaction, checks the returned data, adds plaintext guards and records the key fingerprint. If the transaction rolls back, keep the original data and retry with the same key. If the result is ambiguous, run verify first.
4. Run `pnpm exec tsx scripts/storage.ts verify` while offline. This takes table locks and checks every protected field and referenced file. Investigate any untracked originals separately. The tool never deletes unknown objects. Test the new image against the migrated copy, including login, media ranges, backup export and restore. On failure retain both namespaces and keys. Restore the complete pre-cutover copy and compatible app together if needed.
5. Only after verification and approval to remove the old objects, run `pnpm exec tsx scripts/storage.ts retire --offline --remove-verified-sources` before reopening writes. It compares each surviving source to its authenticated replacement before deletion. Re-run verify. Check retention of all older copies separately.
6. For data key rotation, provision and test a fresh pair. Point ANANSI_PREVIOUS_KEY_FILE to the old runtime key and ANANSI_KEY_FILE to the new one. Use `rotate --offline` instead of seal. Keep both keys through verification and retirement. Keep old recovery material as long as any backup depends on it.

## Local integration check

Run `pnpm exec tsx scripts/check-storage.ts` with PGHOST set to a disposable local Unix socket, PGUSER set to its test owner, DATABASE_URL set to `postgres:///anansi_storage_test`, and a disposable AUTH_SECRET. The database must be empty. This uses synthetic records and an in-memory object store. No production credentials are needed.

## Legacy journal snapshots

The original installation also contains three standalone `_backup_20261202_*` tables owned by the database administrator. After the main seal or rotation, while still offline, run `pnpm exec tsx scripts/legacy-storage.ts seal --offline` or `rotate --offline`, then `pnpm exec tsx scripts/legacy-storage.ts verify`. Use the same key files, PGHOST pointing at the local Unix socket, PGDATABASE and the table owner as PGUSER. These commands apply only to that installation. The script seals every text and JSONB column, including legacy text IDs, with a separate table and column context. Calendar days, timestamps, UUIDs, types and sizes remain visible. To recover an archived value, use `fieldCodec` with the original physical table and column names joined by a dot and the JSON flag set for JSONB.
