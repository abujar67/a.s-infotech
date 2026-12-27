# Staff App — existing production maintenance

This is an already-deployed Staff App, not a fresh database setup. The Admin app, its deployment and the shared Supabase data must remain intact.

## Updating an existing installation
1. Save a recoverable Git branch before substantial source cleanup or structural work.
2. Keep both Staff HTML shells identical. Increment `www/app-version.json`, cache version, and changed asset URLs together.
3. Run the Staff regression script and check GitHub Pages and Supabase deployment results as applicable.
4. Verify the Cloudflare frontend version when possible. Test real Staff login/entry with authorized normal work, never with another person's PIN or fabricated production data.
5. In the Staff app, use Settings → App Update → Update Now. Pending sync and BGL photos must finish first. Do not clear app storage or uninstall to force an update.

## Server
The production database already exists. The shared Edge Function handles role authorization and Staff sync. Maintain the configured production secrets through the service's secure settings; do not paste them in chat, log them, or commit them. The initial schema is reference material for a new isolated environment only; `setup-admin.html` is not part of this Staff application.

## Integration checks
- Staff sync writes Supabase only; Admin manages Google Sheets export separately.
- Keep the BGL binary queue and Drive upload integration unchanged unless specifically testing and updating them.
- Telegram notices are dispatched after successful saves and session creation; a notification error must not undo a successful record save.
- Keep both original and generated shortcut assets. Android/Chrome decides when installed launcher icon updates appear.
