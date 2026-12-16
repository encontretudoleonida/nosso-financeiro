-- NOSSO FINANCEIRO v3 — correção da auditoria 2026-12-16 (idempotente)
-- Rodar no Supabase > SQL Editor ANTES de publicar a versão nova do app.
-- O app novo também se protege: se a coluna ainda não existir, ele grava
-- sem ela e avisa na tela — mas cancelar compra e a conta da meta só
-- persistem depois deste SQL. Nenhum dado é apagado ou alterado de valor.

-- 1) Status da compra no cartão (Aberta/Cancelada): existia na tela e nos
--    filtros, mas não no banco — cancelar uma compra "voltava" ao recarregar.
alter table public.compras_cartao
  add column if not exists status text not null default 'Aberta';
update public.compras_cartao set status = 'Aberta'
 where status is null or status = '';

-- 2) Conta da meta (onde o aporte fica guardado): idem, não persistia.
alter table public.metas
  add column if not exists conta text;

-- Conferência (esperado: as duas colunas listadas)
select table_name, column_name, data_type, column_default
  from information_schema.columns
 where table_schema = 'public'
   and ((table_name = 'compras_cartao' and column_name = 'status')
     or (table_name = 'metas' and column_name = 'conta'))
 order by table_name, column_name;
