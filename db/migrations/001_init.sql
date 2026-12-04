-- Reference data: who we bill and what we agreed with carriers.
create table customers (
  id   text primary key,
  name text not null
);

create table customer_rules (
  id          serial primary key,
  customer_id text not null references customers(id),
  rule        jsonb not null,
  source      text not null default 'seed' check (source in ('seed', 'operator')),
  created_at  timestamptz not null default now()
);

create table shipments (
  id               text primary key,
  customer_id      text not null references customers(id),
  carrier          text not null,
  container_number text not null unique,
  currency         text not null
);

create table shipment_rates (
  shipment_id text not null references shipments(id) on delete cascade,
  code        text not null,
  amount      numeric(12, 2) not null,
  primary key (shipment_id, code)
);

-- One row per received carrier invoice; the Temporal workflow moves it through statuses.
create table invoices (
  id               uuid primary key default gen_random_uuid(),
  seq              bigserial unique,               -- arrival order, used for duplicate detection
  source_name      text not null,
  document_text    text not null,
  status           text not null default 'received',
  carrier          text,
  invoice_number   text,
  container_number text,
  shipment_id      text references shipments(id),
  extraction       jsonb,                          -- ExtractedInvoice after alias memory
  alias_lines      jsonb not null default '[]',    -- line indexes whose code came from memory
  findings         jsonb not null default '[]',
  route_reasons    jsonb not null default '[]',
  customer_lines   jsonb,
  send_after       timestamptz,
  workflow_id      text unique,
  model            text,
  received_at      timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index invoices_status_idx on invoices (status);
create index invoices_carrier_number_idx on invoices (lower(carrier), invoice_number);

-- The agent's memory: charge descriptions an operator has mapped for a given carrier.
create table charge_aliases (
  carrier_key         text not null,
  description_key     text not null,
  code                text not null,
  description_example text not null,
  created_by          text not null,
  created_at          timestamptz not null default now(),
  primary key (carrier_key, description_key)
);

-- Append-only audit trail: every agent and human action on an invoice.
create table invoice_events (
  id         bigserial primary key,
  invoice_id uuid not null references invoices(id),
  actor      text not null,
  action     text not null,
  detail     jsonb not null default '{}',
  at         timestamptz not null default now()
);
create index invoice_events_invoice_idx on invoice_events (invoice_id, id);
