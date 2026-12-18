# Unit 27: Uploads (ADR 0018, 4.6)

## What was built

- `POST /v1/documents`: an owner, approver or payer records a paper
  (kind, file name, type, size, SHA-256). The answer says where the browser
  puts the file: the private `documents` bucket at `{workspace}/{id}`, with
  the Supabase upload address, and how many other papers here have the same
  SHA-256 (allowed; the app warns). A payee list must be a CSV, and a CSV
  must be a payee list or a bank statement (400, field `mime`).
- `POST /v1/documents/{id}/done`: checks the file is in the bucket at the
  size and type given, then marks the paper arrived, once, by the database
  clock. Not there yet, or a different size or type: 409. Saying done twice
  answers the same paper.
- `GET /v1/documents`: newest first, a page at a time, for everyone but
  developers. Each paper shows when it arrived, the read status, the
  suggestion and the confirmed version.
- `POST /v1/documents/{id}/review` (rule 27): `{accept: true}` confirms the
  suggestion as it is; `{accept: false, corrected: {...}}` confirms the
  person's own version; `{accept: false}` sets the reading aside. Not
  both (400). A paper is checked once (409 after), and only once it has
  arrived and the read has finished (409 while pending). Owners, approvers
  and payers only.
- Agent keys get 403 on all of it.
- Migration `0034_document_uploads.sql` (not applied to ase-dev; needs your
  yes):
  - `documents.uploaded_at`, set once by the database clock;
  - `documents.confirmed`, the person's own version, written only together
    with the check;
  - a rule that a paper is read only once it has arrived;
  - `app.document_file_arrived(id)`, which looks in `storage.objects` for
    the file at the path, size and type the person gave. It answers false
    where there is no storage schema (tests).
- Contract changes in 4.6:
  - `createDocumentResponse` is now `{id, bucket, path, uploadUrl,
sameFile}`; `expiresAt` is gone (see decision 1).
  - `documentItem` adds `uploadedAt` and `confirmed`.
  - `reviewDocumentRequest` refuses `accept: true` with `corrected`.

## Decisions to check (architectural assumptions)

1. **The browser uploads with the person's own Supabase session**, straight
   into the private bucket, under the 0024 storage policies (owners,
   approvers and payers of that workspace; files are never replaced or
   removed). The API never sees the file and needs no Supabase service key
   on Vercel: it keeps only `SUPABASE_URL`. The alternative is a signed
   upload address made by the API, which needs `SUPABASE_SERVICE_ROLE_KEY`
   on Vercel but works for a browser without a Supabase session. I chose
   the first because it keeps the most powerful key off Vercel. Say if you
   want the other.
2. **"Done" trusts Supabase's own record of the file.** It reads `size` and
   `mimetype` from `storage.objects.metadata`. I believe Supabase Storage
   writes those keys, but I haven't checked it on ase-dev yet; I'll check
   once 0034 is applied.
3. **The SHA-256 is not checked on arrival.** Storage doesn't compute it.
   The reader (unit 28) can check it when it downloads the file, and mark
   the read failed if it differs.
4. **A failed or capped read can still be checked by hand**: the person
   types their own version. Only accepting needs a suggestion.
5. **Without `SUPABASE_URL`**, the upload address uses Supabase's local
   address `http://127.0.0.1:54321`. Without it nobody can sign in anyway.
6. The file name is trimmed of spaces at the ends before it is stored.

## Checks

- `@ase/application`: 311 passed.
- `@ase/contracts`: 50 passed.
- `@ase/db`: 494 passed (4 new for 0034).
- `@ase/api`: 229 passed, 6 skipped (9 new for uploads).
- Typecheck, lint and Prettier clean.

## Also in this unit

PR 38's CI failed once on a worker test that found its run by the newest
receipt: each chaos run keeps its own clock, so the newest receipt could
belong to another run. `chaosRun` now returns the run it made. That fix
went into PR 38 before it merged.
