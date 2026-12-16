-- Correção das FONTES dos orçamentos de dez/2026 (decisão do Bryan, 2026-12-16)
--
-- Contexto: no sistema antigo, "mover verba" (12/12/2026, farmacia ->
-- mercadinho, R$ 150 duas vezes) mudou só o limite TOTAL e não mexeu nas
-- fontes débito/crédito. Estado atual no banco:
--   farmacia:          total 150,  saldo 150 + crédito 300 = 450
--   lanche+mercadinho: total 1400, saldo 400 + crédito 700 = 1100
--
-- Decisão do Bryan: farmacia fica saldo débito 40 + crédito 230 (total 270);
-- o resto das fontes originais (saldo 150-40=110, crédito 300-230=70)
-- transfere pras fontes respectivas do lanche:
--   farmacia:          total 150 -> 270,  saldo 150 -> 40,  crédito 300 -> 230
--   lanche+mercadinho: total 1400 -> 1280, saldo 400 -> 510, crédito 700 -> 770
-- (soma geral preservada: 270 + 1280 = 1550 = 450 + 1100)
--
-- Seguro/idempotente: cada UPDATE só age se o valor atual ainda for o antigo
-- (rodar de novo = no-op; se o Bryan já editou no app, nada é sobrescrito).
-- Só fontes ATIVAS são tocadas (lanche tem fontes inativas duplicadas de
-- 400/700 que ficam intactas). Nenhum lançamento é alterado.

begin;

-- Conferência ANTES
select o.categoria, o.mes, o.limite as total,
       sum(f.limite) filter (where f.ativo and f.tipo_fonte = 'Conta')  as saldo_debito,
       sum(f.limite) filter (where f.ativo and f.tipo_fonte = 'Cartao') as credito,
       sum(f.limite) filter (where f.ativo) as soma_fontes
  from public.orcamentos o
  left join public.orcamento_fontes f
         on f.orcamento_id = o.legacy_id and f.household_id = o.household_id
 where o.mes = '2026-12' and o.categoria in ('farmacia', 'lanche')
 group by o.categoria, o.mes, o.limite
 order by o.categoria;

-- farmacia: fontes saldo 150 -> 40, crédito 300 -> 230
update public.orcamento_fontes
   set limite = 40, updated_at = now()
 where legacy_id = '601b7f23-20d0-48f3-910a-02e71f6abe8d'  -- farmacia / picpay saldo
   and tipo_fonte = 'Conta' and limite = 150 and ativo = true;

update public.orcamento_fontes
   set limite = 230, updated_at = now()
 where legacy_id = '5d12d479-54f8-44a1-b0c9-2002bc3b31fb'  -- farmacia / cartao picpay bryan
   and tipo_fonte = 'Cartao' and limite = 300 and ativo = true;

-- lanche+mercadinho: fontes saldo 400 -> 510 (+110), crédito 700 -> 770 (+70)
update public.orcamento_fontes
   set limite = 510, updated_at = now()
 where legacy_id = 'af9e89df-6f38-41b7-b315-3c52e5d45149'  -- lanche / picpay saldo (ativa)
   and tipo_fonte = 'Conta' and limite = 400 and ativo = true;

update public.orcamento_fontes
   set limite = 770, updated_at = now()
 where legacy_id = '59ae046b-8aa7-4379-aa82-03b02d960723'  -- lanche / cartao picpay bryan (ativa)
   and tipo_fonte = 'Cartao' and limite = 700 and ativo = true;

-- Limites totais: farmacia 150 -> 270, lanche 1400 -> 1280
update public.orcamentos
   set limite = 270, updated_at = now()
 where legacy_id = 'b2ec77b1-48b5-4972-a689-91da228ad4e9'
   and mes = '2026-12' and categoria = 'farmacia' and limite = 150;

update public.orcamentos
   set limite = 1280, updated_at = now()
 where legacy_id = 'fb815878-c90a-4334-8974-531f3cdf8101'
   and mes = '2026-12' and categoria = 'lanche' and limite = 1400;

-- Registro no histórico dos dois orçamentos (idempotente pelo legacy_id fixo)
insert into public.orcamento_historico
  (household_id, legacy_id, orcamento_id, data_alteracao, usuario,
   valor_total_anterior, valor_total_novo, distribuicao_nova_json)
select o.household_id,
       'correcao-fontes-2026-12-' || o.categoria,
       o.legacy_id, now(), 'Bryan',
       case o.categoria when 'farmacia' then 150 else 1400 end,
       o.limite,
       jsonb_build_object('movimento', 'correcao fontes dez/2026',
                          'farmacia', jsonb_build_object('saldo', 40, 'credito', 230),
                          'lanche',   jsonb_build_object('saldo', 510, 'credito', 770))
  from public.orcamentos o
 where o.mes = '2026-12' and o.categoria in ('farmacia', 'lanche')
   and o.limite = case o.categoria when 'farmacia' then 270 else 1280 end
on conflict (household_id, legacy_id) do nothing;

-- Conferência DEPOIS (esperado: farmacia 270 = 40 + 230;
-- lanche 1280 = 510 + 770)
select o.categoria, o.mes, o.limite as total,
       sum(f.limite) filter (where f.ativo and f.tipo_fonte = 'Conta')  as saldo_debito,
       sum(f.limite) filter (where f.ativo and f.tipo_fonte = 'Cartao') as credito,
       sum(f.limite) filter (where f.ativo) as soma_fontes
  from public.orcamentos o
  left join public.orcamento_fontes f
         on f.orcamento_id = o.legacy_id and f.household_id = o.household_id
 where o.mes = '2026-12' and o.categoria in ('farmacia', 'lanche')
 group by o.categoria, o.mes, o.limite
 order by o.categoria;

commit;
