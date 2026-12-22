# Setup checklist

## What is already in this repository
- UI baseline copied to `www/`.
- Supabase schema and API adapter source.
- GitHub Pages deployment workflow.
- One-time Admin setup page.

## Before using the app
1. In the new Supabase project, open SQL Editor and run `supabase/migrations/0001_initial_supabase.sql` (or use the Supabase Backend workflow after adding its GitHub secrets).
2. Add these GitHub repository Actions secrets under Settings → Secrets and variables → Actions:
   - `SUPABASE_ACCESS_TOKEN` — create in Supabase account access tokens.
   - `SUPABASE_DB_PASSWORD` — the database password for the NEW Supabase project only.
   - `AUTH_LOOKUP_SECRET` — a newly generated random secret, at least 32 characters.
   - `ADMIN_BOOTSTRAP_SECRET` — a different temporary random secret.
3. Run Actions → Deploy Supabase Backend → Run workflow.
4. In GitHub repository Settings → Pages, set the source to **GitHub Actions**. Then wait for the Pages deployment workflow.
5. Open the published `/setup-admin.html` page, enter the Admin mobile, choose a new 4-digit Admin PIN, and enter the temporary bootstrap secret.
6. After Admin setup succeeds, remove `ADMIN_BOOTSTRAP_SECRET` from GitHub Actions secrets and remove it from Supabase Function Secrets if it was retained there. Keep `AUTH_LOOKUP_SECRET`.
7. Sign in from the main app.

## Important limitations before production use
- The Supabase API currently covers PIN login, Admin bootstrap, Staff creation/PIN setup, paginated reads, and core record sync.
- Google Sheets delivery and Telegram notifications are not connected yet. Their old integrations must not be pointed at the old spreadsheet or old production bot configuration without explicit confirmation.
- The old D1 readiness and Sheet status panels are placeholders until those integrations are built.
- Validate Admin/Staff payment and due behavior with test records before entering real work.
- Do not paste the database password, service-role key, or temporary secrets into chat or commit them to this repository.

## Separation guarantee
No old app data is imported by these migrations or workflows. The existing Cloudflare app and its repository are not modified.
