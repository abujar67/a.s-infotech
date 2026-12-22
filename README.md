# A.S. Aadhaar Desk

A separate rebuild of the A.S. Aadhaar Desk application.

## Non-negotiable separation
- This repository and its Supabase project are independent from the existing production app.
- The new database starts empty. No old staff, associate, entry, payment, or other records are imported.
- The existing production repository and Cloudflare deployment are reference-only and must remain untouched.
- Preserve the current UI, theme, navigation, and feature set while replacing the D1 backend with Supabase.

## Current migration status
- Original static UI source has been copied into `www/` as a visual/behavior baseline.
- Supabase schema is in `supabase/migrations/0001_initial_supabase.sql`.
- The copied browser script still targets the legacy `/api/app-api` endpoint. Do not deploy this baseline as production until the Supabase Edge Function adapter and authentication setup are complete.
- No Pages deployment workflow is enabled yet.

## Security
- Never commit Supabase secret/service-role keys, database passwords, Telegram tokens, or Google credentials.
- The publishable key may be used by the browser, but RLS must remain enabled.
- All privileged reads/writes and PIN authentication must run through a server-side Supabase Edge Function.
