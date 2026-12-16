-- NOSSO FINANCEIRO v3 — limpeza das fontes de orçamento duplicadas
-- (bug da edição de orçamento, 2026-12-16). Idempotente e seguro.
--
-- O que aconteceu (lanche, dez/2026): editar o orçamento criava fontes
-- novas sem apagar as ativas antigas. Resultado no print do Bryan:
--   total 2.280 · saldo 1.510 + 1.510 = 3.020 · crédito 770 + 770 = 1.540
--   soma das fontes 4.560 ≠ total 2.280
-- Hipóteses dos números (NÃO assumimos — confira antes de rodar):
--   A) Intenção era subir o saldo de 510 p/ 1.510 (+1.000) e o total de
--      1.280 p/ 2.280 (1.510 + 770 = 2.280). Nesse caso, tirar as cópias
--      duplicadas deixa saldo 1.510 + crédito 770 = total 2.280. ✔
--   B) Intenção era manter saldo 510 + crédito 770 = total 1.280.
--      Nesse caso, depois desta limpeza edite o orçamento no app
--      (já corrigido) e volte saldo p/ 510 e total p/ 1.280.
-- Farmacia (40 + 230 = 270) segue a mesma regra: só cópias idênticas saem.
--
-- O que este SQL faz: DESATIVA (ativo=false, não apaga) fontes ativas
-- duplicadas IDÊNTICAS — mesmo orçamento + tipo + fonte + limite —
-- mantendo a mais antiga de cada grupo. Duplicadas com limite DIFERENTE
-- (ex.: 510 e 1.510 na mesma conta) NÃO são tocadas: aparecem na
-- conferência para decisão manual (ou editar o orçamento no app novo,
-- que limpa duplicadas ao salvar). Rodar de novo = no-op.

begin;

-- Conferência ANTES: grupos duplicados ativos
select o.categoria, o.mes, o.limite as total_orcamento,
       f.tipo_fonte, f.nome_fonte, f.limite as limite_fonte,
       count(*) as copias_ativas
  from public.orcamento_fontes f
  join public.orcamentos o
    on o.legacy_id = f.orcamento_id and o.household_id = f.household_id
 where f.ativo = true
 group by o.categoria, o.mes, o.limite, f.tipo_fonte, f.nome_fonte, f.limite
having count(*) > 1
 order by o.mes, o.categoria, f.tipo_fonte;

-- Desativa as cópias idênticas (mantém a mais antiga de cada grupo)
with duplicadas as (
  select id,
         row_number() over (
           partition by household_id, orcamento_id, tipo_fonte, fonte_id, limite
           order by created_at asc, id asc
         ) as posicao
    from public.orcamento_fontes
   where ativo = true
)
update public.orcamento_fontes f
   set ativo = false, updated_at = now()
  from duplicadas d
 where f.id = d.id
   and d.posicao > 1;

-- Conferência DEPOIS: soma das fontes ativas x total, por orçamento
-- (esperado lanche hipótese A: 1.510 + 770 = 2.280; farmacia: 40 + 230 = 270)
select o.categoria, o.mes, o.limite as total_orcamento,
       sum(f.limite) filter (where f.ativo and f.tipo_fonte = 'Conta')  as saldo_debito,
       sum(f.limite) filter (where f.ativo and f.tipo_fonte = 'Cartao') as credito,
       sum(f.limite) filter (where f.ativo) as soma_fontes_ativas,
       count(*) filter (where f.ativo) as fontes_ativas
  from public.orcamentos o
  left join public.orcamento_fontes f
         on f.orcamento_id = o.legacy_id and f.household_id = o.household_id
 where o.mes = '2026-12'
 group by o.categoria, o.mes, o.limite
 order by o.categoria;

-- Duplicadas com limite DIFERENTE restantes (decisão manual, se houver)
select o.categoria, o.mes, f.tipo_fonte, f.nome_fonte,
       count(*) as fontes_ativas_mesma_conta,
       string_agg(f.limite::text, ' + ' order by f.created_at) as limites
  from public.orcamento_fontes f
  join public.orcamentos o
    on o.legacy_id = f.orcamento_id and o.household_id = f.household_id
 where f.ativo = true
 group by o.categoria, o.mes, f.tipo_fonte, f.nome_fonte, f.fonte_id
having count(*) > 1
 order by o.mes, o.categoria;

commit;
