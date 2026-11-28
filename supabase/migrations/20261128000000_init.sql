-- eBay selling agent: workflow state, events, price cache.
create extension if not exists pgcrypto;

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null unique,
  default_strategy text not null default 'balanced' check (default_strategy in ('quick', 'balanced', 'max')),
  created_at timestamptz not null default now()
);

create table if not exists items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  chat_id bigint not null,
  state text not null default 'INTAKE',
  brand text,
  model text,
  category text,
  condition text,
  attributes jsonb not null default '{}'::jsonb,
  photo_urls text[] not null default '{}',
  min_price numeric(10, 2),
  strategy text check (strategy in ('quick', 'balanced', 'max')),
  start_price numeric(10, 2),
  current_price numeric(10, 2),
  listing_id text,
  listing_url text,
  next_check_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists items_user_idx on items (user_id, created_at desc);
create index if not exists items_due_idx on items (next_check_at) where state = 'LIVE';
create index if not exists items_state_idx on items (state);

create table if not exists events (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items(id) on delete cascade,
  type text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists events_item_idx on events (item_id, created_at);

create table if not exists price_cache (
  query text not null,
  site text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  primary key (query, site)
);

-- The bot uses the service key; keep the tables closed to anon/authenticated clients.
alter table users enable row level security;
alter table items enable row level security;
alter table events enable row level security;
alter table price_cache enable row level security;

-- Private bucket for item photos (served to the bot via signed URLs).
insert into storage.buckets (id, name, public)
values ('item-photos', 'item-photos', false)
on conflict (id) do nothing;
