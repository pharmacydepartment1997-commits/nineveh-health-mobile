# Nineveh Health — Standalone Read-Only Mobile PWA

Static, read-only Progressive Web App for monitoring pharmacy supply metrics (Nineveh Health Directorate / Pharmacy Department).

- Read-only (no login PIN, no write permissions).
- Connects directly to isolated Supabase read views (`public.nh_get_mobile_view` / `public.nh_mobile_public_read`).
- Runtime configuration (`mobile-config.json`) is generated only during GitHub Actions deployment from repository secrets and is never committed to git.
- Server/desktop application code remains completely separate in a private repository.