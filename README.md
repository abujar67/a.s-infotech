# A.S. INFOTECH — Staff App

Production Staff app: https://a-s-infotech.pages.dev/  
The direct Staff link `/staff.html` and the installed shortcut root both use the same Staff-only shell. Admin has a separate application and repository.

## Current release (V2.2.19)
- Staff-only mobile Desk, Report, Entry, Payment and Settings.
- Four-digit PIN login; Staff can change their own PIN.
- Supabase is the shared production data store. Staff access is authorized by account, bank and branch. Staff cannot delete records or edit existing payments.
- Staff Entry edits are verified on the server; pending offline work remains queued until confirmed. BGL metadata is preserved during allowed edits.
- Weekly payment history separates opening due, new amount, paid, waiver and total due. All zero rows are hidden. The agreed new due ledger starts 28 Dec 2026; previous work is settled for due purposes, not erased from reports.
- Staff does not export data to Google Sheets. That workflow belongs to Admin. BGL slip files use the configured Drive upload endpoint and device queue.
- Staff login/entry notifications use the Supabase background task; actual Telegram delivery is a separate best-effort operation.

## Layout and deployment
- `www/index.html`, `www/staff.html`: identical Staff shells.
- `www/script.js`, CSS and `www/sw.js`: Staff logic, themes and offline assets.
- `supabase/functions/app-api/`: shared server API plus Staff sync authorization.
- `scripts/verify-staff-v2.1.2.mjs` and `scripts/verify-staff-sync.mjs`: regression tests (historic script name retained for workflow compatibility).
- GitHub Actions deploy Pages and the existing Supabase Edge Function. Cloudflare Pages serves the production Staff app.
- The original logo source is retained for the shortcut icon workflow; the app loads the optimized WebP logo.

Do not run initial migrations or bootstrap against an existing production database just to update the frontend. Do not delete the live records, offline storage or deployed secrets. Never commit credentials or PINs.
