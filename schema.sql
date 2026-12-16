-- ============================================================================
-- NOSSO FINANCEIRO CRM v3 — schema Supabase (Postgres)
-- ============================================================================
-- O QUE É: o banco de dados "de verdade" da v3. O app (GitHub Pages) fala
-- direto com o Supabase por REST (Auth e-mail/senha + PostgREST).
-- A chave "anon/public" pode ficar no frontend: quem protege os dados é o
-- RLS (Row Level Security) abaixo — só membros do household enxergam algo.
-- A chave "service_role"/"secret" NUNCA entra no frontend nem no repositório.
--
-- COMO RODAR: Supabase Dashboard > SQL Editor > cole este arquivo inteiro >
-- Run. Veja PASSO_A_PASSO.md. Pode rodar de novo sem apagar dados
-- (create table if not exists; policies/triggers são recriados).
--
-- DECISÃO IMPORTANTE — referências por legacy_id (texto):
-- As tabelas de dados se referenciam pelo legacy_id (ex.: lancamentos.cartao_id
-- guarda o legacy_id do cartão), NÃO por FK uuid para a outra tabela.
-- Por quê: a migração da planilha é idempotente e simples — cada registro
-- antigo já tem um ID próprio, e o upsert usa unique(household_id, legacy_id)
-- sem precisar traduzir IDs nem importar em ordem de dependência.
-- Trade-off: o Postgres não garante sozinho que o cartao_id apontado existe
-- (sem FK, pode sobrar referência órfã se o app apagar um cartão e deixar os
-- lançamentos). Quem garante a coerência é o app; em troca, migração e
-- sincronização ficam muito mais simples e à prova de re-execução.
-- Registros NOVOS criados pelo app devem preencher legacy_id com um ID
-- próprio (ex.: um uuid em texto gerado no app), para continuarem
-- referenciáveis do mesmo jeito. legacy_id nulo é aceito (vários nulos não
-- colidem no unique), mas não é o caminho recomendado.
--
-- REGRAS FINANCEIRAS: ficam no app, não aqui. Este SQL só tem constraints
-- simples (valor >= 0 onde o sinal já é dado pelo campo "tipo", dia 1..31,
-- mês no formato yyyy-MM em orcamentos). Não há view de saldo de propósito:
-- saldo envolve regra do app (status, fatura, orçamento...) e duplicar a
-- regra no SQL criaria duas verdades que divergem.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Estrutura da família (household) e dos usuários
-- ----------------------------------------------------------------------------

create table if not exists public.households (
  id         uuid primary key default gen_random_uuid(),
  nome       text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  nome       text,
  email      text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.household_members (
  household_id uuid not null references public.households (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  papel        text not null default 'membro' check (papel in ('admin', 'membro')),
  created_at   timestamptz not null default now(),
  primary key (household_id, user_id)
);

create index if not exists idx_household_members_user
  on public.household_members (user_id);

-- ----------------------------------------------------------------------------
-- 2. Tabelas de dados
-- Todas têm: id uuid, household_id (dono), legacy_id (ID da planilha/app),
-- created_at/updated_at e unique(household_id, legacy_id) p/ upsert idempotente.
-- Campos de negócio são propositalmente permissivos (quase tudo pode ser nulo):
-- dado antigo da planilha incompleto não pode travar a migração.
-- Dinheiro é numeric(14,2) — nunca float.
-- ----------------------------------------------------------------------------

create table if not exists public.contas (
  id             uuid primary key default gen_random_uuid(),
  household_id   uuid not null references public.households (id) on delete cascade,
  legacy_id      text,
  nome           text,
  tipo           text,
  saldo_inicial  numeric(14,2),  -- pode ser negativo (conta no vermelho): sem check
  ativa          boolean not null default true,
  responsavel    text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (household_id, legacy_id)
);

create table if not exists public.categorias (
  id             uuid primary key default gen_random_uuid(),
  household_id   uuid not null references public.households (id) on delete cascade,
  legacy_id      text,
  nome           text,
  tipo           text,
  categoria_pai  text,
  ativa          boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (household_id, legacy_id)
);

create table if not exists public.lancamentos (
  id               uuid primary key default gen_random_uuid(),
  household_id     uuid not null references public.households (id) on delete cascade,
  legacy_id        text,
  criado_em        timestamptz,
  data             date,
  tipo             text,  -- direção do dinheiro (receita/despesa/...); valor é sempre positivo
  descricao        text,
  categoria        text,
  conta            text,
  forma_pagamento  text,
  valor            numeric(14,2) check (valor >= 0),
  status           text,
  vencimento       date,
  competencia      text,  -- mês de competência, ex.: '2026-12' (formato do app)
  responsavel      text,
  observacoes      text,
  parcela_atual    integer check (parcela_atual >= 0),
  total_parcelas   integer check (total_parcelas >= 1),
  anexo            text,
  cartao_id        text,  -- legacy_id do cartão (ver decisão no topo)
  data_efetivacao  date,
  transferencia_id text,  -- legacy_id da transferência
  fatura_id        text,  -- legacy_id da fatura
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (household_id, legacy_id)
);

create table if not exists public.cartoes (
  id                  uuid primary key default gen_random_uuid(),
  household_id        uuid not null references public.households (id) on delete cascade,
  legacy_id           text,
  nome                text,
  emissor             text,
  titular             text,
  final_cartao        text,  -- só os últimos dígitos; NUNCA o número inteiro
  limite_total        numeric(14,2) check (limite_total >= 0),
  disponivel_inicial  numeric(14,2),
  data_cadastro       date,
  dia_fechamento      integer check (dia_fechamento between 1 and 31),
  dia_vencimento      integer check (dia_vencimento between 1 and 31),
  conta_pagamento     text,
  ativo               boolean not null default true,
  responsavel         text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (household_id, legacy_id)
);

create table if not exists public.compras_cartao (
  id                  uuid primary key default gen_random_uuid(),
  household_id        uuid not null references public.households (id) on delete cascade,
  legacy_id           text,
  cartao_id           text,  -- legacy_id do cartão
  data_compra         date,
  descricao           text,
  estabelecimento     text,
  categoria           text,
  valor_total         numeric(14,2) check (valor_total >= 0),
  parcela_atual       integer check (parcela_atual >= 0),
  total_parcelas      integer check (total_parcelas >= 1),
  valor_parcela       numeric(14,2) check (valor_parcela >= 0),
  competencia_fatura  text,  -- ex.: '2026-12'
  origem              text,
  chave_importacao    text,  -- deduplica importação de fatura/extrato
  criado_em           timestamptz,
  responsavel         text,
  status              text not null default 'Aberta',  -- Aberta/Cancelada (auditoria 2026-12-16)
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (household_id, legacy_id)
);

-- A mesma compra importada duas vezes não entra duas vezes:
create unique index if not exists uq_compras_cartao_chave_importacao
  on public.compras_cartao (household_id, chave_importacao)
  where chave_importacao is not null and chave_importacao <> '';

create table if not exists public.faturas (
  id               uuid primary key default gen_random_uuid(),
  household_id     uuid not null references public.households (id) on delete cascade,
  legacy_id        text,
  cartao_id        text,  -- legacy_id do cartão
  competencia      text,  -- ex.: '2026-12'
  vencimento       date,
  valor_total      numeric(14,2),  -- sem check: fatura pode fechar com crédito (negativa)
  status           text,
  data_pagamento   date,
  conta_pagamento  text,
  importacao_id    text,
  ajuste_manual    numeric(14,2),  -- pode ser negativo de propósito
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (household_id, legacy_id)
);

create table if not exists public.orcamentos (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id) on delete cascade,
  legacy_id     text,
  mes           text check (mes ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),  -- 'yyyy-MM'
  categoria     text,
  limite        numeric(14,2) check (limite >= 0),
  responsavel   text,
  criado_em     timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (household_id, legacy_id)
);

create table if not exists public.orcamento_fontes (
  id             uuid primary key default gen_random_uuid(),
  household_id   uuid not null references public.households (id) on delete cascade,
  legacy_id      text,
  orcamento_id   text,  -- legacy_id do orçamento
  tipo_fonte     text,
  fonte_id       text,  -- legacy_id da fonte (conta/cartão), conforme tipo_fonte
  nome_fonte     text,
  limite         numeric(14,2) check (limite >= 0),
  ativo          boolean not null default true,
  data_inicio    date,
  data_fim       date,
  criado_em      timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (household_id, legacy_id)
);

create table if not exists public.orcamento_categorias (
  id             uuid primary key default gen_random_uuid(),
  household_id   uuid not null references public.households (id) on delete cascade,
  legacy_id      text,
  orcamento_id   text,  -- legacy_id do orçamento
  categoria      text,
  criado_em      timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (household_id, legacy_id)
);

create table if not exists public.orcamento_historico (
  id                          uuid primary key default gen_random_uuid(),
  household_id                uuid not null references public.households (id) on delete cascade,
  legacy_id                   text,
  orcamento_id                text,  -- legacy_id do orçamento
  data_alteracao              timestamptz,
  usuario                     text,
  valor_total_anterior        numeric(14,2),
  valor_total_novo            numeric(14,2),
  distribuicao_anterior_json  jsonb,
  distribuicao_nova_json      jsonb,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),
  unique (household_id, legacy_id)
);

create table if not exists public.transferencias (
  id                      uuid primary key default gen_random_uuid(),
  household_id            uuid not null references public.households (id) on delete cascade,
  legacy_id               text,
  data                    date,
  conta_origem            text,
  conta_destino           text,
  valor                   numeric(14,2) check (valor >= 0),
  descricao               text,
  responsavel             text,
  lancamento_origem_id    text,  -- legacy_id do lançamento de saída
  lancamento_destino_id   text,  -- legacy_id do lançamento de entrada
  origem                  text,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  unique (household_id, legacy_id)
);

create table if not exists public.recorrentes (
  id                  uuid primary key default gen_random_uuid(),
  household_id        uuid not null references public.households (id) on delete cascade,
  legacy_id           text,
  descricao           text,
  tipo                text,
  categoria           text,
  conta               text,
  cartao_id           text,  -- legacy_id do cartão
  forma_pagamento     text,
  valor               numeric(14,2) check (valor >= 0),
  dia_vencimento      integer check (dia_vencimento between 1 and 31),
  frequencia          text,
  data_inicio         date,
  data_fim            date,
  total_parcelas      integer check (total_parcelas >= 1),
  parcelas_restantes  integer check (parcelas_restantes >= 0),
  prioridade          text,
  ativo               boolean not null default true,
  responsavel         text,
  criado_em           timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (household_id, legacy_id)
);

create table if not exists public.metas (
  id             uuid primary key default gen_random_uuid(),
  household_id   uuid not null references public.households (id) on delete cascade,
  legacy_id      text,
  nome           text,
  tipo           text,
  valor_alvo     numeric(14,2) check (valor_alvo >= 0),
  valor_atual    numeric(14,2) not null default 0 check (valor_atual >= 0),
  data_alvo      date,
  ativo          boolean not null default true,
  pausada        boolean not null default false,
  responsavel    text,
  criado_em      timestamptz,
  conta          text,  -- conta onde o aporte fica guardado (auditoria 2026-12-16)
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (household_id, legacy_id)
);

create table if not exists public.regras_categoria (
  id             uuid primary key default gen_random_uuid(),
  household_id   uuid not null references public.households (id) on delete cascade,
  legacy_id      text,
  nome           text,
  campo          text,
  operador       text,
  valor          text,  -- texto de propósito: é o termo comparado (ex.: nome do estabelecimento)
  categoria      text,
  conta          text,
  prioridade     integer,
  ativo          boolean not null default true,
  criado_em      timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (household_id, legacy_id)
);

create table if not exists public.patrimonio_historico (
  id             uuid primary key default gen_random_uuid(),
  household_id   uuid not null references public.households (id) on delete cascade,
  legacy_id      text,
  mes            text,  -- ex.: '2026-12' (formato do app)
  saldo_total    numeric(14,2),  -- pode ser negativo: sem check
  criado_em      timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (household_id, legacy_id)
);

create table if not exists public.configuracoes (
  id             uuid primary key default gen_random_uuid(),
  household_id   uuid not null references public.households (id) on delete cascade,
  legacy_id      text,
  chave          text not null,
  valor          text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (household_id, legacy_id),
  unique (household_id, chave)
);

-- ----------------------------------------------------------------------------
-- 3. Índices de consulta (o app quase sempre filtra por household + mês/data)
-- ----------------------------------------------------------------------------

create index if not exists idx_contas_household_ativa
  on public.contas (household_id, ativa);
create index if not exists idx_categorias_household_tipo
  on public.categorias (household_id, tipo);
create index if not exists idx_lancamentos_household_data
  on public.lancamentos (household_id, data);
create index if not exists idx_lancamentos_household_competencia
  on public.lancamentos (household_id, competencia);
create index if not exists idx_lancamentos_household_vencimento
  on public.lancamentos (household_id, vencimento);
create index if not exists idx_lancamentos_household_status
  on public.lancamentos (household_id, status);
create index if not exists idx_lancamentos_household_cartao
  on public.lancamentos (household_id, cartao_id);
create index if not exists idx_lancamentos_household_fatura
  on public.lancamentos (household_id, fatura_id);
create index if not exists idx_cartoes_household_ativo
  on public.cartoes (household_id, ativo);
create index if not exists idx_compras_cartao_household_data
  on public.compras_cartao (household_id, data_compra);
create index if not exists idx_compras_cartao_household_competencia
  on public.compras_cartao (household_id, competencia_fatura);
create index if not exists idx_compras_cartao_household_cartao
  on public.compras_cartao (household_id, cartao_id);
create index if not exists idx_faturas_household_competencia
  on public.faturas (household_id, competencia);
create index if not exists idx_faturas_household_vencimento
  on public.faturas (household_id, vencimento);
create index if not exists idx_faturas_household_cartao
  on public.faturas (household_id, cartao_id);
create index if not exists idx_orcamentos_household_mes
  on public.orcamentos (household_id, mes);
create index if not exists idx_orcamento_fontes_household_orcamento
  on public.orcamento_fontes (household_id, orcamento_id);
create index if not exists idx_orcamento_categorias_household_orcamento
  on public.orcamento_categorias (household_id, orcamento_id);
create index if not exists idx_orcamento_historico_household_orcamento
  on public.orcamento_historico (household_id, orcamento_id);
create index if not exists idx_transferencias_household_data
  on public.transferencias (household_id, data);
create index if not exists idx_recorrentes_household_ativo_dia
  on public.recorrentes (household_id, ativo, dia_vencimento);
create index if not exists idx_metas_household_ativo
  on public.metas (household_id, ativo);
create index if not exists idx_regras_categoria_household_ativo_prioridade
  on public.regras_categoria (household_id, ativo, prioridade);
create index if not exists idx_patrimonio_historico_household_mes
  on public.patrimonio_historico (household_id, mes);
create index if not exists idx_configuracoes_household
  on public.configuracoes (household_id);

-- ----------------------------------------------------------------------------
-- 4. Funções de apoio
-- security definer: rodam com o dono da função e por isso NÃO disparam o RLS
-- de household_members de novo (sem isso a policy chamaria a si mesma).
-- auth.uid() continua sendo o usuário logado da requisição.
-- ----------------------------------------------------------------------------

create or replace function public.is_household_member(p_household_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.household_members hm
    where hm.household_id = p_household_id
      and hm.user_id = auth.uid()
  );
$$;

create or replace function public.is_household_admin(p_household_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.household_members hm
    where hm.household_id = p_household_id
      and hm.user_id = auth.uid()
      and hm.papel = 'admin'
  );
$$;

revoke all on function public.is_household_member(uuid) from public, anon;
revoke all on function public.is_household_admin(uuid) from public, anon;
grant execute on function public.is_household_member(uuid) to authenticated;
grant execute on function public.is_household_admin(uuid) to authenticated;

-- updated_at automático em qualquer update:
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 5. Trigger de updated_at em todas as tabelas que têm a coluna
-- ----------------------------------------------------------------------------

drop trigger if exists trg_households_updated_at on public.households;
create trigger trg_households_updated_at
  before update on public.households
  for each row execute function public.set_updated_at();

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists trg_contas_updated_at on public.contas;
create trigger trg_contas_updated_at
  before update on public.contas
  for each row execute function public.set_updated_at();

drop trigger if exists trg_categorias_updated_at on public.categorias;
create trigger trg_categorias_updated_at
  before update on public.categorias
  for each row execute function public.set_updated_at();

drop trigger if exists trg_lancamentos_updated_at on public.lancamentos;
create trigger trg_lancamentos_updated_at
  before update on public.lancamentos
  for each row execute function public.set_updated_at();

drop trigger if exists trg_cartoes_updated_at on public.cartoes;
create trigger trg_cartoes_updated_at
  before update on public.cartoes
  for each row execute function public.set_updated_at();

drop trigger if exists trg_compras_cartao_updated_at on public.compras_cartao;
create trigger trg_compras_cartao_updated_at
  before update on public.compras_cartao
  for each row execute function public.set_updated_at();

drop trigger if exists trg_faturas_updated_at on public.faturas;
create trigger trg_faturas_updated_at
  before update on public.faturas
  for each row execute function public.set_updated_at();

drop trigger if exists trg_orcamentos_updated_at on public.orcamentos;
create trigger trg_orcamentos_updated_at
  before update on public.orcamentos
  for each row execute function public.set_updated_at();

drop trigger if exists trg_orcamento_fontes_updated_at on public.orcamento_fontes;
create trigger trg_orcamento_fontes_updated_at
  before update on public.orcamento_fontes
  for each row execute function public.set_updated_at();

drop trigger if exists trg_orcamento_categorias_updated_at on public.orcamento_categorias;
create trigger trg_orcamento_categorias_updated_at
  before update on public.orcamento_categorias
  for each row execute function public.set_updated_at();

drop trigger if exists trg_orcamento_historico_updated_at on public.orcamento_historico;
create trigger trg_orcamento_historico_updated_at
  before update on public.orcamento_historico
  for each row execute function public.set_updated_at();

drop trigger if exists trg_transferencias_updated_at on public.transferencias;
create trigger trg_transferencias_updated_at
  before update on public.transferencias
  for each row execute function public.set_updated_at();

drop trigger if exists trg_recorrentes_updated_at on public.recorrentes;
create trigger trg_recorrentes_updated_at
  before update on public.recorrentes
  for each row execute function public.set_updated_at();

drop trigger if exists trg_metas_updated_at on public.metas;
create trigger trg_metas_updated_at
  before update on public.metas
  for each row execute function public.set_updated_at();

drop trigger if exists trg_regras_categoria_updated_at on public.regras_categoria;
create trigger trg_regras_categoria_updated_at
  before update on public.regras_categoria
  for each row execute function public.set_updated_at();

drop trigger if exists trg_patrimonio_historico_updated_at on public.patrimonio_historico;
create trigger trg_patrimonio_historico_updated_at
  before update on public.patrimonio_historico
  for each row execute function public.set_updated_at();

drop trigger if exists trg_configuracoes_updated_at on public.configuracoes;
create trigger trg_configuracoes_updated_at
  before update on public.configuracoes
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 6. Usuário novo no Auth ganha profile automaticamente
-- ----------------------------------------------------------------------------

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, nome, email)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'nome', new.raw_user_meta_data ->> 'name', ''),
    new.email
  )
  on conflict (id) do update set email = excluded.email;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Se algum usuário foi criado ANTES deste schema, cria o profile dele agora:
insert into public.profiles (id, nome, email)
select u.id,
       coalesce(u.raw_user_meta_data ->> 'nome', u.raw_user_meta_data ->> 'name', ''),
       u.email
from auth.users u
on conflict (id) do nothing;

-- ----------------------------------------------------------------------------
-- 7. RLS (Row Level Security) — a fechadura de verdade
-- Sem login (anon): nada. Logado mas fora do household: nada.
-- Membro do household: lê e escreve os dados da família.
-- ----------------------------------------------------------------------------

alter table public.households enable row level security;
alter table public.profiles enable row level security;
alter table public.household_members enable row level security;
alter table public.contas enable row level security;
alter table public.categorias enable row level security;
alter table public.lancamentos enable row level security;
alter table public.cartoes enable row level security;
alter table public.compras_cartao enable row level security;
alter table public.faturas enable row level security;
alter table public.orcamentos enable row level security;
alter table public.orcamento_fontes enable row level security;
alter table public.orcamento_categorias enable row level security;
alter table public.orcamento_historico enable row level security;
alter table public.transferencias enable row level security;
alter table public.recorrentes enable row level security;
alter table public.metas enable row level security;
alter table public.regras_categoria enable row level security;
alter table public.patrimonio_historico enable row level security;
alter table public.configuracoes enable row level security;

-- households: membro vê; só admin altera. Criar/apagar household é só pelo
-- SQL Editor (bloco de setup no fim) — o app não cria família nova.
drop policy if exists households_select_membro on public.households;
create policy households_select_membro on public.households
  for select to authenticated
  using (public.is_household_member(id));

drop policy if exists households_update_admin on public.households;
create policy households_update_admin on public.households
  for update to authenticated
  using (public.is_household_admin(id))
  with check (public.is_household_admin(id));

-- profiles: cada um vê e edita só o próprio perfil.
drop policy if exists profiles_select_proprio on public.profiles;
create policy profiles_select_proprio on public.profiles
  for select to authenticated
  using (id = auth.uid());

drop policy if exists profiles_insert_proprio on public.profiles;
create policy profiles_insert_proprio on public.profiles
  for insert to authenticated
  with check (id = auth.uid());

drop policy if exists profiles_update_proprio on public.profiles;
create policy profiles_update_proprio on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- household_members: membro vê quem está na família; só admin mexe.
drop policy if exists household_members_select_membro on public.household_members;
create policy household_members_select_membro on public.household_members
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists household_members_insert_admin on public.household_members;
create policy household_members_insert_admin on public.household_members
  for insert to authenticated
  with check (public.is_household_admin(household_id));

drop policy if exists household_members_update_admin on public.household_members;
create policy household_members_update_admin on public.household_members
  for update to authenticated
  using (public.is_household_admin(household_id))
  with check (public.is_household_admin(household_id));

drop policy if exists household_members_delete_admin on public.household_members;
create policy household_members_delete_admin on public.household_members
  for delete to authenticated
  using (public.is_household_admin(household_id));

-- Tabelas de dados: select/insert/update/delete só para membros do household.
-- O with check também impede mover um registro para outra família.

drop policy if exists contas_select_membro on public.contas;
create policy contas_select_membro on public.contas
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists contas_insert_membro on public.contas;
create policy contas_insert_membro on public.contas
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists contas_update_membro on public.contas;
create policy contas_update_membro on public.contas
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists contas_delete_membro on public.contas;
create policy contas_delete_membro on public.contas
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists categorias_select_membro on public.categorias;
create policy categorias_select_membro on public.categorias
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists categorias_insert_membro on public.categorias;
create policy categorias_insert_membro on public.categorias
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists categorias_update_membro on public.categorias;
create policy categorias_update_membro on public.categorias
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists categorias_delete_membro on public.categorias;
create policy categorias_delete_membro on public.categorias
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists lancamentos_select_membro on public.lancamentos;
create policy lancamentos_select_membro on public.lancamentos
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists lancamentos_insert_membro on public.lancamentos;
create policy lancamentos_insert_membro on public.lancamentos
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists lancamentos_update_membro on public.lancamentos;
create policy lancamentos_update_membro on public.lancamentos
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists lancamentos_delete_membro on public.lancamentos;
create policy lancamentos_delete_membro on public.lancamentos
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists cartoes_select_membro on public.cartoes;
create policy cartoes_select_membro on public.cartoes
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists cartoes_insert_membro on public.cartoes;
create policy cartoes_insert_membro on public.cartoes
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists cartoes_update_membro on public.cartoes;
create policy cartoes_update_membro on public.cartoes
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists cartoes_delete_membro on public.cartoes;
create policy cartoes_delete_membro on public.cartoes
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists compras_cartao_select_membro on public.compras_cartao;
create policy compras_cartao_select_membro on public.compras_cartao
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists compras_cartao_insert_membro on public.compras_cartao;
create policy compras_cartao_insert_membro on public.compras_cartao
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists compras_cartao_update_membro on public.compras_cartao;
create policy compras_cartao_update_membro on public.compras_cartao
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists compras_cartao_delete_membro on public.compras_cartao;
create policy compras_cartao_delete_membro on public.compras_cartao
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists faturas_select_membro on public.faturas;
create policy faturas_select_membro on public.faturas
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists faturas_insert_membro on public.faturas;
create policy faturas_insert_membro on public.faturas
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists faturas_update_membro on public.faturas;
create policy faturas_update_membro on public.faturas
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists faturas_delete_membro on public.faturas;
create policy faturas_delete_membro on public.faturas
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists orcamentos_select_membro on public.orcamentos;
create policy orcamentos_select_membro on public.orcamentos
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists orcamentos_insert_membro on public.orcamentos;
create policy orcamentos_insert_membro on public.orcamentos
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists orcamentos_update_membro on public.orcamentos;
create policy orcamentos_update_membro on public.orcamentos
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists orcamentos_delete_membro on public.orcamentos;
create policy orcamentos_delete_membro on public.orcamentos
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists orcamento_fontes_select_membro on public.orcamento_fontes;
create policy orcamento_fontes_select_membro on public.orcamento_fontes
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists orcamento_fontes_insert_membro on public.orcamento_fontes;
create policy orcamento_fontes_insert_membro on public.orcamento_fontes
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists orcamento_fontes_update_membro on public.orcamento_fontes;
create policy orcamento_fontes_update_membro on public.orcamento_fontes
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists orcamento_fontes_delete_membro on public.orcamento_fontes;
create policy orcamento_fontes_delete_membro on public.orcamento_fontes
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists orcamento_categorias_select_membro on public.orcamento_categorias;
create policy orcamento_categorias_select_membro on public.orcamento_categorias
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists orcamento_categorias_insert_membro on public.orcamento_categorias;
create policy orcamento_categorias_insert_membro on public.orcamento_categorias
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists orcamento_categorias_update_membro on public.orcamento_categorias;
create policy orcamento_categorias_update_membro on public.orcamento_categorias
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists orcamento_categorias_delete_membro on public.orcamento_categorias;
create policy orcamento_categorias_delete_membro on public.orcamento_categorias
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists orcamento_historico_select_membro on public.orcamento_historico;
create policy orcamento_historico_select_membro on public.orcamento_historico
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists orcamento_historico_insert_membro on public.orcamento_historico;
create policy orcamento_historico_insert_membro on public.orcamento_historico
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists orcamento_historico_update_membro on public.orcamento_historico;
create policy orcamento_historico_update_membro on public.orcamento_historico
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists orcamento_historico_delete_membro on public.orcamento_historico;
create policy orcamento_historico_delete_membro on public.orcamento_historico
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists transferencias_select_membro on public.transferencias;
create policy transferencias_select_membro on public.transferencias
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists transferencias_insert_membro on public.transferencias;
create policy transferencias_insert_membro on public.transferencias
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists transferencias_update_membro on public.transferencias;
create policy transferencias_update_membro on public.transferencias
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists transferencias_delete_membro on public.transferencias;
create policy transferencias_delete_membro on public.transferencias
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists recorrentes_select_membro on public.recorrentes;
create policy recorrentes_select_membro on public.recorrentes
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists recorrentes_insert_membro on public.recorrentes;
create policy recorrentes_insert_membro on public.recorrentes
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists recorrentes_update_membro on public.recorrentes;
create policy recorrentes_update_membro on public.recorrentes
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists recorrentes_delete_membro on public.recorrentes;
create policy recorrentes_delete_membro on public.recorrentes
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists metas_select_membro on public.metas;
create policy metas_select_membro on public.metas
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists metas_insert_membro on public.metas;
create policy metas_insert_membro on public.metas
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists metas_update_membro on public.metas;
create policy metas_update_membro on public.metas
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists metas_delete_membro on public.metas;
create policy metas_delete_membro on public.metas
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists regras_categoria_select_membro on public.regras_categoria;
create policy regras_categoria_select_membro on public.regras_categoria
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists regras_categoria_insert_membro on public.regras_categoria;
create policy regras_categoria_insert_membro on public.regras_categoria
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists regras_categoria_update_membro on public.regras_categoria;
create policy regras_categoria_update_membro on public.regras_categoria
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists regras_categoria_delete_membro on public.regras_categoria;
create policy regras_categoria_delete_membro on public.regras_categoria
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists patrimonio_historico_select_membro on public.patrimonio_historico;
create policy patrimonio_historico_select_membro on public.patrimonio_historico
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists patrimonio_historico_insert_membro on public.patrimonio_historico;
create policy patrimonio_historico_insert_membro on public.patrimonio_historico
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists patrimonio_historico_update_membro on public.patrimonio_historico;
create policy patrimonio_historico_update_membro on public.patrimonio_historico
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists patrimonio_historico_delete_membro on public.patrimonio_historico;
create policy patrimonio_historico_delete_membro on public.patrimonio_historico
  for delete to authenticated
  using (public.is_household_member(household_id));

drop policy if exists configuracoes_select_membro on public.configuracoes;
create policy configuracoes_select_membro on public.configuracoes
  for select to authenticated
  using (public.is_household_member(household_id));

drop policy if exists configuracoes_insert_membro on public.configuracoes;
create policy configuracoes_insert_membro on public.configuracoes
  for insert to authenticated
  with check (public.is_household_member(household_id));

drop policy if exists configuracoes_update_membro on public.configuracoes;
create policy configuracoes_update_membro on public.configuracoes
  for update to authenticated
  using (public.is_household_member(household_id))
  with check (public.is_household_member(household_id));

drop policy if exists configuracoes_delete_membro on public.configuracoes;
create policy configuracoes_delete_membro on public.configuracoes
  for delete to authenticated
  using (public.is_household_member(household_id));
-- ----------------------------------------------------------------------------
-- 8. Permissões de tabela (o RLS acima filtra as linhas; sem grant o
-- PostgREST nem enxerga a tabela). anon fica sem nada, de propósito.
-- ----------------------------------------------------------------------------

revoke all on table
  public.households,
  public.profiles,
  public.household_members,
  public.contas,
  public.categorias,
  public.lancamentos,
  public.cartoes,
  public.compras_cartao,
  public.faturas,
  public.orcamentos,
  public.orcamento_fontes,
  public.orcamento_categorias,
  public.orcamento_historico,
  public.transferencias,
  public.recorrentes,
  public.metas,
  public.regras_categoria,
  public.patrimonio_historico,
  public.configuracoes
  from anon;

grant select, insert, update, delete on table
  public.households,
  public.profiles,
  public.household_members,
  public.contas,
  public.categorias,
  public.lancamentos,
  public.cartoes,
  public.compras_cartao,
  public.faturas,
  public.orcamentos,
  public.orcamento_fontes,
  public.orcamento_categorias,
  public.orcamento_historico,
  public.transferencias,
  public.recorrentes,
  public.metas,
  public.regras_categoria,
  public.patrimonio_historico,
  public.configuracoes
  to authenticated;

-- ----------------------------------------------------------------------------
-- 9. Seed: NENHUM dado pessoal entra neste arquivo.
-- Exemplo (fictício, só para entender o formato — não rode com dado real aqui):
--   insert into public.configuracoes (household_id, legacy_id, chave, valor)
--   values ('<uuid-da-familia>', 'exemplo-1', 'moeda', 'BRL');
-- Os dados de verdade entram pela migração/app, já logado como membro.
-- ----------------------------------------------------------------------------

-- ============================================================================
-- 10. SETUP DA FAMÍLIA — rodar DEPOIS que os dois logins existirem
-- ============================================================================
-- Pré-requisito: os dois usuários já criados em Authentication > Users
-- (veja PASSO_A_PASSO.md). Troque os e-mails e o nome da família abaixo,
-- tire o "-- " do começo de cada linha do bloco e rode no SQL Editor.
-- Pode rodar mais de uma vez: não duplica família nem membro.
-- ============================================================================
--
-- do $$
-- declare
--   v_household_id uuid;
--   v_admin_id     uuid;
--   v_membro_id    uuid;
-- begin
--   select id into v_admin_id  from auth.users where email = 'EMAIL_DO_BRYAN@exemplo.com';
--   select id into v_membro_id from auth.users where email = 'EMAIL_DA_ESPOSA@exemplo.com';
--
--   if v_admin_id is null then
--     raise exception 'Usuário admin não encontrado: crie o login em Authentication > Users e confira o e-mail.';
--   end if;
--   if v_membro_id is null then
--     raise exception 'Usuária membro não encontrada: crie o login em Authentication > Users e confira o e-mail.';
--   end if;
--
--   select id into v_household_id
--   from public.households
--   where nome = 'NOME_DA_FAMILIA'
--   order by created_at
--   limit 1;
--
--   if v_household_id is null then
--     insert into public.households (nome)
--     values ('NOME_DA_FAMILIA')
--     returning id into v_household_id;
--   end if;
--
--   insert into public.household_members (household_id, user_id, papel)
--   values (v_household_id, v_admin_id, 'admin')
--   on conflict (household_id, user_id) do update set papel = 'admin';
--
--   insert into public.household_members (household_id, user_id, papel)
--   values (v_household_id, v_membro_id, 'membro')
--   on conflict (household_id, user_id) do update set papel = 'membro';
--
--   raise notice 'Família pronta. household_id = %', v_household_id;
-- end;
-- $$;
--
-- Conferência (deve listar os dois, um admin e um membro):
-- select h.nome as familia, p.email, hm.papel, h.id as household_id
-- from public.household_members hm
-- join public.households h on h.id = hm.household_id
-- join public.profiles p on p.id = hm.user_id
-- order by hm.papel;
-- ============================================================================

-- ============================================================================
-- Espelho diário banco -> planilha: status da sincronização
-- (mesmo conteúdo de sincronizacao/schema-sync-status.sql)
-- ============================================================================
-- O app lê a linha mais recente e mostra "última sincronização" /
-- alerta visível em caso de falha ou atraso. Nunca silencioso.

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

-- sem update/delete pelo app: histórico de sincronização é imutável
-- para membros comuns (correção só pelo painel do Supabase).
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

revoke all on public.sync_status from anon;
grant select, insert on public.sync_status to authenticated;

revoke all on public.importacoes from anon;
grant select, insert, update, delete on public.importacoes to authenticated;

-- ============================================================================
-- Auditoria 2026-12-16: colunas que faltavam em bancos já criados
-- (compras_cartao.status e metas.conta existiam na tela, mas não no banco:
-- cancelar compra / conta da meta não persistiam). Idempotente.
-- ============================================================================
alter table public.compras_cartao
  add column if not exists status text not null default 'Aberta';
update public.compras_cartao set status = 'Aberta'
 where status is null or status = '';
alter table public.metas
  add column if not exists conta text;
