# Navigation, settings, import, one-account-per-email, agent deploy awareness: live verification (CodaqDev)

Run on CodaqDev after a full `cdk deploy` (no hotswap drift). No model calls. Both suites take the shared test lock and delete what they create.

## `services/api/eval/accounts-import.ts`: 34/34 PASS
- **One account per email.** Emails count as the same if they differ only in case, gmail dots or `+tags`.
  - A sign-up using a variant of an existing account's email is refused (409), and no Cognito user is created.
  - A second variant is refused while the first is still unverified. Re-sending to the same address still works.
  - Suppose two variants both register (the hold expired) and both get confirmed. PostConfirmation then refuses the second one and deletes it, leaving exactly one profile.
  - An owner record left behind by a deleted account heals itself.
  - `UpdateUserAttributes(email)` is refused by the custom-message trigger, and the email is unchanged. Name updates still work.
- **Profile.** `PUT /me` changes the name, an empty name returns 400, and `/me` returns `createdAt`.
- **Import from GitHub.** A public repo imports (15 files, at the root, no `node_modules`/`.git`), as does an explicit branch.
- **Import from GitLab.** A public repo imports (17 files). GitLab's archive endpoints return 406 to AWS Lambda, so the importer falls back to the file API.
- **Import error handling.**
  - A missing repo returns 404 with a hint.
  - A URL that isn't GitHub or GitLab returns 400, so the importer can't be pointed at other hosts (SSRF).
  - Listing repos without a connected account returns 400 `NOT_CONNECTED`, and a bad token returns 400 `TOKEN_REJECTED`.
  - `github` is not accepted as a deploy target (404).
- **Agent status block** for the imported project reports: not published, no custom domain, the import source, a readiness verdict, and the options for any cloud.

## `services/api/eval/ui-nav.ts`: 19/19 PASS (Chromium, Pixel 7 + 1440×900)
- **Login.** The show/hide password toggle works, and sign-in lands on /home.
- **Sidebar.** Recent-project rows are 54px tall with 15px names. Exactly one main item is highlighted.
- **No flash.** Sampled every 15 ms, the phone menu stays over the old page until the URL changes, then closes.
- **Back navigation.** Library → project → Back returns to Library. Settings sections are history entries, and the phone Back button returns to the Settings menu.
- **Settings.** All 7 sections are present. Security has password, 2FA and sessions. Name changes save.
- **Support form.** There are no native `<select>` elements; the custom dropdown works, and Cancel returns to the previous page.
- **Zip upload.** Uploading a zip creates a project with 3 files; `node_modules` and `.env` are skipped.
- **Errors.** No uncaught page errors.
