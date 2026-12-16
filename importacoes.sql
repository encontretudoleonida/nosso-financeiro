-- NOSSO FINANCEIRO v3 — lotes de importação (idempotente, pode rodar de novo)
-- Rodar no Supabase > SQL Editor ANTES de publicar a versão do app com
-- "Importações realizadas". Sem isto, importar CSV falha com erro visível.
alter table public.lancamentos add column if not exists importacao_id text;
create index if not exists lancamentos_importacao_idx
  on public.lancamentos (household_id, importacao_id);

create table if not exists public.importacoes (
  id              uuid primary key default gen_random_uuid(),
  household_id    uuid not null references public.households (id) on delete cascade,
  legacy_id       text,
  arquivo         text,
  origem          text,
  quantidade      integer not null default 0 check (quantidade >= 0),
  valor_total     numeric(14,2),
  data_importacao timestamptz not null default now(),
  responsavel     text,
  criado_em       timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (household_id, legacy_id)
);
alter table public.importacoes enable row level security;
drop policy if exists importacoes_select_membro on public.importacoes;
create policy importacoes_select_membro on public.importacoes
  for select to authenticated using (public.is_household_member(household_id));
drop policy if exists importacoes_insert_membro on public.importacoes;
create policy importacoes_insert_membro on public.importacoes
  for insert to authenticated with check (public.is_household_member(household_id));
drop policy if exists importacoes_update_membro on public.importacoes;
create policy importacoes_update_membro on public.importacoes
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));
drop policy if exists importacoes_delete_membro on public.importacoes;
create policy importacoes_delete_membro on public.importacoes
  for delete to authenticated using (public.is_household_member(household_id));

revoke all on public.importacoes from anon;
grant select, insert, update, delete on public.importacoes to authenticated;

-- Espelho diário: garante tabela/políticas/grant do sync_status.
-- Sem o grant, o app logado recebe "permission denied for table sync_status"
-- mesmo com a tabela criada (bug 2026-12-15). Idempotente.
create table if not exists public.sync_status (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  status text not null check (status in ('ok', 'erro')),
  registros integer not null default 0,
  detalhe text,
  executado_em timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists sync_status_household_data_idx
  on public.sync_status (household_id, executado_em desc);
alter table public.sync_status enable row level security;
drop policy if exists sync_status_select on public.sync_status;
create policy sync_status_select on public.sync_status
  for select to authenticated using (public.is_household_member(household_id));
drop policy if exists sync_status_insert on public.sync_status;
create policy sync_status_insert on public.sync_status
  for insert to authenticated with check (public.is_household_member(household_id));
revoke all on public.sync_status from anon;
grant select, insert on public.sync_status to authenticated;
