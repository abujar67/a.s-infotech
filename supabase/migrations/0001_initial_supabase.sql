-- A.S. Aadhaar Desk — fresh Supabase schema.
-- This migration creates an EMPTY database. It does not import or copy legacy data.
-- Browser clients must never write these tables directly; the Edge Function uses
-- the server-side service role and enforces role/branch permissions.
create extension if not exists pgcrypto;

create table if not exists public.app_profiles (
  account_id text primary key,
  role text not null check (role in ('ADMIN','STAFF')),
  mobile_number text,
  profile_json jsonb not null default '{}'::jsonb,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.app_auth_credentials (
  credential_id uuid primary key default gen_random_uuid(),
  account_id text not null references public.app_profiles(account_id) on delete cascade,
  role text not null check (role in ('ADMIN','STAFF')),
  lookup_digest text not null unique,
  pin_salt text not null,
  pin_verifier text not null,
  kdf_iterations integer not null default 100000,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(role, account_id)
);

create table if not exists public.app_sessions (
  token_hash text primary key,
  account_id text not null references public.app_profiles(account_id) on delete cascade,
  role text not null check (role in ('ADMIN','STAFF')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen_at timestamptz
);
create index if not exists app_sessions_expiry_idx on public.app_sessions(expires_at);

create table if not exists public.app_records (
  collection text not null check (collection in
    ('staff','entries','agents','payments','salaryPayments','attendance',
     'investments','weeklyFundEvents','weeklyClosings','dailyClosings')),
  record_id text not null,
  staff_id text,
  bank_name text,
  branch_name text,
  record_type text,
  payload_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(collection, record_id)
);
create index if not exists app_records_scope_idx
  on public.app_records(bank_name, branch_name, collection);
create index if not exists app_records_staff_idx
  on public.app_records(staff_id, collection);
create index if not exists app_records_type_idx
  on public.app_records(collection, record_type);

create table if not exists public.app_audit_log (
  id bigint generated always as identity primary key,
  actor_account_id text,
  actor_role text,
  action text not null,
  collection text,
  record_id text,
  details_json jsonb,
  created_at timestamptz not null default now()
);
create index if not exists app_audit_created_idx on public.app_audit_log(created_at desc);

create table if not exists public.app_meta (
  meta_key text primary key,
  meta_value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- No anon/authenticated policies are intentionally created. RLS blocks direct
-- browser access; trusted Edge Functions use the server-side service role.
alter table public.app_profiles enable row level security;
alter table public.app_auth_credentials enable row level security;
alter table public.app_sessions enable row level security;
alter table public.app_records enable row level security;
alter table public.app_audit_log enable row level security;
alter table public.app_meta enable row level security;

comment on table public.app_records is 'Application records only; starts empty. Access through validated Edge Function.';
comment on table public.app_auth_credentials is 'PIN verifiers only; plaintext PINs must never be stored.';

-- Login throttling for public PIN authentication.
create table if not exists public.app_login_attempts (
  attempt_key text primary key,
  attempt_count integer not null default 0,
  window_started_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.app_login_attempts enable row level security;
