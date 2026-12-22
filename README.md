# A.S. Aadhaar Desk

A separate rebuild of the A.S. Aadhaar Desk application using GitHub Pages and Supabase.

## Separation
- This repository and its Supabase project are independent from the existing production app.
- The new database starts empty. No old staff, associate, entry, payment, or other records are imported.
- The existing production repository and Cloudflare deployment are reference-only and remain untouched.

## Repository layout
- `www/` — original UI baseline and static app assets.
- `supabase/migrations/` — fresh empty database schema with RLS enabled.
- `supabase/functions/app-api/` — server-side API adapter for PIN authentication and core app data.
- `.github/workflows/deploy-pages.yml` — GitHub Pages deployment.
- `.github/workflows/deploy-supabase.yml` — manual Supabase migration and Edge Function deployment.
- `www/setup-admin.html` — one-time Admin account bootstrap page.

## Current status
The UI is connected in source to the new Supabase Edge Function URL. The backend source and deployment workflows are committed, but they still need to be deployed to the Supabase project and tested. Google Sheets delivery and Telegram notifications are not connected yet. Payment/Due behavior must be validated with test records before production use.

## Security
- Never commit Supabase secret/service-role keys, database passwords, Telegram tokens, or Google credentials.
- The publishable key is intended for browser use. RLS remains enabled and direct browser writes are not allowed.
- PINs are stored as salted PBKDF2 verifiers, never as plaintext.
- Privileged data access and PIN authentication run through the server-side Edge Function.
- Keep the existing production app running independently.
