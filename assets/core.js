/**
 * NOSSO FINANCEIRO CRM v3 — núcleo de regras (puro, sem DOM, sem rede).
 *
 * Mesma semântica da v2.10 (Apps Script), decisões do Bryan preservadas:
 * - Orçamento: crédito conta SÓ compra à vista (TotalParcelas == 1), uma vez,
 *   no mês da DataCompra, pelo ValorTotal. Parcelada conta ZERO no orçamento
 *   em qualquer mês — só consome o limite do cartão.
 * - Contagem mensal pela data da TRANSAÇÃO (Data), não da efetivação.
 * - Orçamento não filtra por Responsavel.
 * - Transferências entre contas próprias não são entrada nem gasto, mas
 *   movem o saldo de cada conta (pernas).
 * - Lançamento-espelho de cartão (FormaPagamento crédito + CartaoID) não
 *   sai do saldo da conta; quem sai é o pagamento da fatura.
 * - Valor sempre número; parse aceita pt-BR na entrada.
 *
 * state = coleções com campos em português, iguais aos da planilha:
 * { Contas, Categorias, Lancamentos, Cartoes, ComprasCartao, Faturas,
 *   Orcamentos, OrcamentoFontes, OrcamentoCategorias, Transferencias,
 *   Recorrentes, Metas, RegrasCategoria }
 */

export function normalize(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/** "1.234,56" -> 1234.56 ; "1234.56" -> 1234.56 ; "-45,90" -> -45.9 ; inválido -> NaN */
export function amount(v) {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return v;
  if (v instanceof Date) return NaN;
  let s = String(v).trim().replace(/\s/g, '').replace(/R\$/gi, '');
  if (!s) return 0;
  const neg = /^[-−–]/.test(s);
  s = s.replace(/^[+\-−–]/, '');
  if (s.indexOf(',') >= 0) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  if (!isFinite(n)) return NaN;
  return neg ? -Math.abs(n) : Math.abs(n);
}

export function money(v) {
  const n = amount(v);
  return Math.round(((typeof n === 'number' && isFinite(n)) ? n : 0) * 100) / 100;
}

export function isSettled(status) {
  return ['Pago', 'Recebido', 'Efetuado', 'Efetuada'].includes(String(status || '').trim());
}
export function isPending(status) {
  return ['Pendente', 'A pagar', 'A receber'].includes(String(status || '').trim());
}
export function isCancelled(status) {
  return String(status || '').trim().toLowerCase() === 'cancelado';
}
export function isActive(v) {
  return v === true || ['true', 'sim', '1', 'ativo'].includes(String(v || '').trim().toLowerCase());
}

/** Lançamentos que nunca entram em resumo/orçamento (transferência e pagamento de fatura). */
export function isExcludedLancamento(x) {
  return !!x.TransferenciaID ||
    String(x.Tipo || '').toLowerCase().includes('transfer') ||
    ['pagamento de fatura de cartao', 'transferencia entre contas'].includes(normalize(x.Categoria));
}

/** Espelho de compra no cartão: não sai do saldo da conta (sai no pagamento da fatura). */
export function isCardMirror(x) {
  return normalize(x.FormaPagamento) === 'credito' && !!x.CartaoID;
}

function linkedLaunchIds(purchases) {
  const ids = new Set();
  (purchases || []).forEach(p => {
    const m = String(p.ChaveImportacao || '').match(/^launch\|(.+?)(?:\|parcela-\d+)?$/i);
    if (m) ids.add(m[1]);
  });
  return ids;
}

/** Chave de UMA compra no cartão (agrupa as linhas de parcela). */
export function compraChave(p) {
  const key = String(p.ChaveImportacao || '').trim();
  if (key) return 'k|' + key.replace(/\|parcela-\d+$/i, '');
  const desc = normalize(String(p.Descricao || '').replace(/\s*\(\d+\s*\/\s*\d+\)\s*$/, ''));
  return 'f|' + String(p.CartaoID || '') + '|' + String(p.DataCompra || '').slice(0, 10) + '|' + desc +
    '|' + String(Math.round((amount(p.ValorTotal) || 0) * 100) / 100) +
    '|' + String(parseInt(p.TotalParcelas || 1, 10) || 1);
}

export function agruparComprasCartao(purchases) {
  const map = new Map();
  (purchases || []).forEach(p => {
    const k = compraChave(p);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(p);
  });
  return [...map.entries()].map(([k, linhas0]) => {
    const linhas = linhas0.slice().sort((a, b) =>
      (parseInt(a.ParcelaAtual || 1, 10) || 1) - (parseInt(b.ParcelaAtual || 1, 10) || 1));
    const rep = linhas[0];
    return {
      cartaoId: String(rep.CartaoID || ''),
      categoria: String(rep.Categoria || '').trim(),
      descricao: String(rep.Descricao || ''),
      dataCompra: String(rep.DataCompra || ''),
      competenciaFatura: String(rep.CompetenciaFatura || ''),
      valorTotal: Math.abs(amount(rep.ValorTotal) || 0),
      totalParcelas: parseInt(rep.TotalParcelas || 1, 10) || 1,
      parcelaAtual: parseInt(rep.ParcelaAtual || 1, 10) || 1,
      chave: k,
      linhas
    };
  });
}

export function budgetCategories(state, b) {
  const principal = String(b.Categoria || '').trim();
  const links = (state && state.OrcamentoCategorias) || [];
  const cats = links.filter(x => String(x.OrcamentoID) === String(b.ID))
    .map(x => String(x.Categoria || '').trim()).filter(Boolean);
  if (!cats.length) return principal ? [principal] : [];
  const seen = new Set(), ordered = [];
  if (principal && cats.some(c => normalize(c) === normalize(principal))) {
    ordered.push(principal); seen.add(normalize(principal));
  }
  cats.forEach(c => { const k = normalize(c); if (!seen.has(k)) { seen.add(k); ordered.push(c); } });
  return ordered;
}

/** Orçamentos do mês com consumo por fonte — regra v2.8/v2.6/v2.7 idêntica. */
export function budgetSummary(state, ym) {
  const budgets = (state.Orcamentos || []).filter(b => String(b.Mes || '').slice(0, 7) === ym);
  const tx = state.Lancamentos || [], purchases = state.ComprasCartao || [];
  const cards = state.Cartoes || [], accounts = state.Contas || [];
  const allocations = (state.OrcamentoFontes || []).filter(a => isActive(a.Ativo));
  const linked = linkedLaunchIds(purchases);
  const amt = x => Math.abs(amount(x.Valor) || 0);

  return budgets.map(b => {
    const categories = budgetCategories(state, b);
    const catSet = new Set(categories);
    const sources = allocations.filter(a => String(a.OrcamentoID) === String(b.ID)).map(a => {
      const current = a.TipoFonte === 'Conta'
        ? accounts.find(x => String(x.ID) === String(a.FonteID))
        : cards.find(x => String(x.ID) === String(a.FonteID));
      return {
        TipoFonte: String(a.TipoFonte || ''), FonteID: String(a.FonteID || ''),
        NomeFonte: String((current && current.Nome) || a.NomeFonte || ''),
        Limite: Math.max(0, Number(a.Limite) || 0), Utilizado: 0, Pendente: 0
      };
    });
    let used = 0, reserved = 0, unassignedUsed = 0, unassignedPending = 0, comprometidoFuturo = 0;

    tx.forEach(x => {
      if (String(x.Tipo || '').trim() !== 'Saída' || isCancelled(x.Status) ||
          isExcludedLancamento(x) || linked.has(String(x.ID || ''))) return;
      if (!catSet.has(String(x.Categoria || '').trim())) return;
      const isPaid = isSettled(x.Status) && String(x.Data || x.DataEfetivacao || '').slice(0, 7) === ym;
      const isPend = ['pendente', 'a pagar'].includes(String(x.Status || '').trim().toLowerCase()) &&
        String(x.Vencimento || x.Data || '').slice(0, 7) === ym;
      if (!isPaid && !isPend) return;
      const value = amt(x);
      if (isPaid) used += value; else reserved += value;
      const source = sources.find(a => a.TipoFonte === 'Conta' && String(x.Conta || '') === a.NomeFonte);
      if (source) { if (isPaid) source.Utilizado += value; else source.Pendente += value; }
      else if (isPaid) unassignedUsed += value; else unassignedPending += value;
    });

    agruparComprasCartao(purchases).forEach(g => {
      if (g.totalParcelas !== 1) return; // parcelada: zero no orçamento
      if (!catSet.has(g.categoria)) return;
      const mesCompra = String(g.dataCompra || '').slice(0, 7) || String(g.competenciaFatura || '').slice(0, 7);
      if (mesCompra === ym) {
        used += g.valorTotal;
        const source = sources.find(a => a.TipoFonte === 'Cartao' && String(a.FonteID) === String(g.cartaoId));
        if (source) source.Utilizado += g.valorTotal; else unassignedUsed += g.valorTotal;
      }
    });

    purchases.forEach(p => {
      if (!catSet.has(String(p.Categoria || '').trim())) return;
      const comp = String(p.CompetenciaFatura || '').slice(0, 7);
      if (comp && comp > ym) comprometidoFuturo += Math.abs(Number(p.ValorParcela || 0));
    });

    sources.forEach(a => {
      a.Disponivel = money(a.Limite - a.Utilizado - a.Pendente);
      a.Percentual = a.Limite > 0 ? Math.round((a.Utilizado + a.Pendente) / a.Limite * 10000) / 100 : 0;
      a.Excedido = Math.max(0, money(-a.Disponivel));
      a.Utilizado = money(a.Utilizado); a.Pendente = money(a.Pendente);
      a.SomaFontesConfere = true;
    });
    const limit = Math.max(0, Number(b.Limite) || 0), available = limit - used - reserved;
    const somaFontes = money(sources.reduce((s, a) => s + a.Limite, 0));
    return {
      ID: String(b.ID || ''), Mes: ym, Categoria: String(b.Categoria || '').trim(),
      Categorias: categories, Responsavel: String(b.Responsavel || 'Familiar').trim(),
      Limite: limit, Utilizado: money(used), Pendente: money(reserved),
      Disponivel: money(available),
      Percentual: limit > 0 ? Math.round((used + reserved) / limit * 10000) / 100 : ((used + reserved) > 0 ? 100 : 0),
      Excedido: Math.max(0, money(-available)),
      ComprometidoFuturo: money(comprometidoFuturo),
      Fontes: sources, SomaFontes: somaFontes,
      FontesDivergemDoTotal: sources.length > 0 && Math.abs(somaFontes - limit) > 0.005,
      SemFonte: { Utilizado: money(unassignedUsed), Pendente: money(unassignedPending) }
    };
  }).sort((a, b) => a.Categoria.localeCompare(b.Categoria, 'pt-BR'));
}

function isTransferOrExcludedSummary(x) {
  return !!x.TransferenciaID ||
    String(x.Tipo || '').toLowerCase().includes('transfer') ||
    ['Transferência entre contas'].includes(String(x.Categoria || '').trim()) ||
    isCardMirror(x);
}

export function summary(state, ym) {
  const tx = state.Lancamentos || [];
  const amt = x => Math.abs(amount(x.Valor) || 0);
  const realizedMonth = tx.filter(x =>
    isSettled(x.Status) && !isCancelled(x.Status) &&
    String(x.Data || x.DataEfetivacao || '').slice(0, 7) === ym &&
    !isTransferOrExcludedSummary(x));
  const pendingMonth = tx.filter(x => {
    if (!isPending(x.Status) || isCancelled(x.Status) || isTransferOrExcludedSummary(x)) return false;
    return String(x.Vencimento || x.Data || x.Competencia || '').slice(0, 7) === ym;
  });
  const sum = (arr, type) => arr.filter(x => String(x.Tipo || '').trim() === type)
    .reduce((t, x) => t + amt(x), 0);
  const entradas = sum(realizedMonth, 'Entrada'), saidas = sum(realizedMonth, 'Saída');
  const saldoInicial = (state.Contas || [])
    .filter(x => x.Ativa !== false && String(x.Ativa).toLowerCase() !== 'false')
    .reduce((a, c) => a + (Number(c.SaldoInicial) || 0), 0);
  const allSettled = tx.filter(x => isSettled(x.Status) && !isCancelled(x.Status) && !isTransferOrExcludedSummary(x));
  const paid = sum(allSettled, 'Entrada') - sum(allSettled, 'Saída');
  return {
    mes: ym, entradas: money(entradas), saidas: money(saidas),
    resultado: money(entradas - saidas),
    disponibilidade: money(saldoInicial + paid),
    aPagar: money(sum(pendingMonth, 'Saída')),
    aReceber: money(sum(pendingMonth, 'Entrada')),
    quantidade: realizedMonth.length,
    quantidadePendentePagar: pendingMonth.filter(x => x.Tipo === 'Saída').length,
    quantidadePendenteReceber: pendingMonth.filter(x => x.Tipo === 'Entrada').length,
    orcamentos: budgetSummary(state, ym)
  };
}

/** Saldo por conta — mesma regra do extrato v2.10 (pernas de transferência movem). */
export function accountBalances(state) {
  const transfers = state.Transferencias || [];
  const settled = (state.Lancamentos || []).filter(x =>
    isSettled(x.Status) && !isCancelled(x.Status) && !isCardMirror(x));
  const signed = (x, contaNome) => {
    const v = Math.abs(amount(x.Valor) || 0), type = String(x.Tipo || '');
    if (type.toLowerCase().includes('transfer')) {
      const tr = transfers.find(t => String(t.ID) === String(x.TransferenciaID));
      if (tr && String(tr.ContaDestino || '') === String(contaNome)) return v;
      return -v;
    }
    return type === 'Entrada' ? v : (type === 'Saída' ? -v : 0);
  };
  return (state.Contas || []).map(c => {
    const mov = settled.filter(x => String(x.Conta || '') === String(c.Nome))
      .reduce((s, x) => s + signed(x, c.Nome), 0);
    return {
      ID: String(c.ID || ''), Nome: String(c.Nome || ''), Tipo: String(c.Tipo || ''),
      SaldoInicial: money(c.SaldoInicial), SaldoAtual: money((Number(c.SaldoInicial) || 0) + mov),
      Ativa: c.Ativa !== false && String(c.Ativa).toLowerCase() !== 'false',
      Responsavel: String(c.Responsavel || '')
    };
  });
}

/** Limite do cartão: DisponivelInicial − Σ ValorParcela + Σ faturas pagas (sem clamp). */
export function cardStates(state, hojeISO) {
  const hoje = hojeISO || new Date().toISOString().slice(0, 10);
  return (state.Cartoes || []).map(c => {
    const novas = (state.ComprasCartao || [])
      .filter(x => String(x.CartaoID) === String(c.ID))
      .reduce((a, x) => a + Number(x.ValorParcela || 0), 0);
    const pagas = (state.Faturas || [])
      .filter(x => String(x.CartaoID) === String(c.ID) && x.Status === 'Paga')
      .reduce((a, x) => a + Number(x.ValorTotal || 0), 0);
    const disponivel = money((Number(c.DisponivelInicial) || 0) - novas + pagas);
    const faturas = (state.Faturas || []).filter(f => String(f.CartaoID) === String(c.ID))
      .slice().sort((a, b) => String(a.Competencia).localeCompare(String(b.Competencia)));
    const proxima = faturas.find(f => String(f.Status || '') !== 'Paga') || null;
    return {
      ...c, ID: String(c.ID || ''), Nome: String(c.Nome || ''),
      LimiteTotal: money(c.LimiteTotal), DisponivelAtual: disponivel,
      Utilizado: money((Number(c.LimiteTotal) || 0) - disponivel),
      Excedido: disponivel < 0,
      Faturas: faturas.map(f => ({
        ...f, ValorTotal: money(f.ValorTotal),
        StatusExibicao: invoiceDisplayStatus(f, c, hoje)
      })),
      proximaFatura: proxima ? {
        Competencia: String(proxima.Competencia || ''), ValorTotal: money(proxima.ValorTotal),
        Vencimento: String(proxima.Vencimento || '').slice(0, 10), Status: String(proxima.Status || '')
      } : null
    };
  });
}

export function invoiceDisplayStatus(fatura, cartao, hojeISO) {
  if (String(fatura.Status || '') === 'Paga') return 'Paga';
  const comp = String(fatura.Competencia || '').slice(0, 7);
  const atual = String(hojeISO || '').slice(0, 7);
  if (!comp || !atual) return 'Aberta';
  if (comp < atual) return 'Fechada';
  if (comp > atual) return 'Aberta';
  const fechamento = Number(cartao && cartao.DiaFechamento) || 31;
  return Number(String(hojeISO).slice(8, 10)) > fechamento ? 'Fechada' : 'Aberta';
}

/** Competência da fatura de uma compra pelo dia de fechamento (compra após fechar -> mês seguinte). */
export function competenciaFatura(dataCompraISO, diaFechamento) {
  const d = String(dataCompraISO || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return '';
  const dia = Number(d.slice(8, 10)), fech = Number(diaFechamento) || 31;
  return dia > fech ? addMonths(d.slice(0, 7), 1) : d.slice(0, 7);
}

export function gastoPorCategoriaMes(state, ym) {
  const map = {};
  const linked = linkedLaunchIds(state.ComprasCartao || []);
  const add = (cat, v) => {
    const k = String(cat || 'Outros').trim() || 'Outros';
    map[k] = money((map[k] || 0) + v);
  };
  (state.Lancamentos || []).forEach(x => {
    if (String(x.Tipo || '').trim() !== 'Saída' || isCancelled(x.Status) || isExcludedLancamento(x)) return;
    if (linked.has(String(x.ID || ''))) return;
    if (!isSettled(x.Status)) return;
    if (String(x.Data || x.DataEfetivacao || '').slice(0, 7) !== ym) return;
    add(x.Categoria, Math.abs(amount(x.Valor) || 0));
  });
  agruparComprasCartao(state.ComprasCartao || []).forEach(g => {
    if (g.totalParcelas !== 1) return;
    const mesCompra = String(g.dataCompra || '').slice(0, 7) || String(g.competenciaFatura || '').slice(0, 7);
    if (mesCompra !== ym) return;
    add(g.categoria, g.valorTotal);
  });
  return map;
}

// ---------- datas ----------
export function addMonths(ym, n) {
  const [y, m] = String(ym).split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
export function daysInMonth(ym) {
  const [y, m] = String(ym).split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
export function addDays(iso, n) {
  const d = new Date(String(iso).slice(0, 10) + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function daysBetween(a, b) {
  return Math.round((Date.parse(String(b).slice(0, 10)) - Date.parse(String(a).slice(0, 10))) / 86400000);
}
export function isValidDateStr(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/** Ocorrências de um recorrente mensal entre duas datas (dia limitado ao fim do mês). */
export function recurringOccurrences(rec, deISO, ateISO) {
  if (!isActive(rec.Ativo)) return [];
  const dia = Math.min(31, Math.max(1, parseInt(rec.DiaVencimento || 1, 10) || 1));
  const inicio = String(rec.DataInicio || '').slice(0, 10);
  const fim = String(rec.DataFim || '').slice(0, 10);
  const out = [];
  let ym = String(deISO).slice(0, 7);
  const ymFim = String(ateISO).slice(0, 7);
  while (ym <= ymFim) {
    const data = ym + '-' + String(Math.min(dia, daysInMonth(ym))).padStart(2, '0');
    if (data >= deISO && data <= ateISO && (!inicio || data >= inicio) && (!fim || data <= fim)) {
      out.push({ data, chave: ym });
    }
    ym = addMonths(ym, 1);
  }
  return out;
}

/**
 * Previsão de saldo mês a mês: saldo atual + pendentes registrados +
 * faturas não pagas + recorrentes previstos (sem lançamento já gerado).
 */
export function forecastMonths(state, hojeISO, meses = 6) {
  const hoje = String(hojeISO).slice(0, 10);
  const saldoAtual = summary(state, hoje.slice(0, 7)).disponibilidade;
  const fim = addDays(hoje, meses * 31);
  const eventos = [];
  (state.Lancamentos || []).forEach(x => {
    if (!isPending(x.Status) || isCancelled(x.Status) || isExcludedLancamento(x) || isCardMirror(x)) return;
    const venc = String(x.Vencimento || x.Data || '').slice(0, 10);
    if (!isValidDateStr(venc)) return;
    // vencidos entram no mês atual (precisam ser pagos), futuros no seu mês
    const data = venc < hoje ? hoje : venc;
    if (data > fim) return;
    eventos.push({ data, vencimentoOriginal: venc, descricao: String(x.Descricao || 'Lançamento'),
      valor: money(Math.abs(amount(x.Valor) || 0)), tipo: String(x.Tipo || 'Saída'), origem: 'registrado' });
  });
  (state.Faturas || []).forEach(f => {
    if (String(f.Status || '') === 'Paga') return;
    const venc = String(f.Vencimento || '').slice(0, 10);
    if (!isValidDateStr(venc)) return;
    const data = venc < hoje ? hoje : venc;
    if (data > fim) return;
    const card = (state.Cartoes || []).find(c => String(c.ID) === String(f.CartaoID));
    eventos.push({ data, vencimentoOriginal: venc,
      descricao: 'Fatura ' + (card ? String(card.Nome) : 'Cartão') + ' ' + String(f.Competencia || ''),
      valor: money(f.ValorTotal), tipo: 'Saída', origem: 'fatura' });
  });
  const gerados = new Set((state.Lancamentos || []).map(x => {
    const m = String(x.Observacoes || '').match(/RECORRENTE:[^\s|]+/);
    return m ? m[0] : null;
  }).filter(Boolean));
  (state.Recorrentes || []).forEach(rec => {
    recurringOccurrences(rec, hoje, fim).forEach(occ => {
      if (gerados.has('RECORRENTE:' + String(rec.ID) + ':' + occ.chave)) return;
      // pendente já registrado com mesmo nome/mês evita dupla contagem grosseira
      eventos.push({ data: occ.data, vencimentoOriginal: occ.data,
        descricao: String(rec.Descricao || 'Recorrente') + ' (previsto)',
        valor: money(Math.abs(amount(rec.Valor) || 0)),
        tipo: String(rec.Tipo || 'Saída'), origem: 'previsto' });
    });
  });

  const out = [];
  let saldo = saldoAtual;
  for (let i = 0; i < meses; i++) {
    const ym = addMonths(hoje.slice(0, 7), i);
    const evs = eventos.filter(e => e.data.slice(0, 7) === ym)
      .sort((a, b) => a.data.localeCompare(b.data));
    const entradas = money(evs.filter(e => e.tipo === 'Entrada').reduce((s, e) => s + e.valor, 0));
    const saidas = money(evs.filter(e => e.tipo !== 'Entrada').reduce((s, e) => s + e.valor, 0));
    const faturas = money(evs.filter(e => e.origem === 'fatura').reduce((s, e) => s + e.valor, 0));
    saldo = money(saldo + entradas - saidas);
    out.push({ mes: ym, entradasPrevistas: entradas, saidasPrevistas: saidas,
      faturas, saldoProjetado: saldo, eventos: evs });
  }
  return out;
}

/** Alertas: orçamento estourado/perto/preditivo, fontes divergentes, vencidos, fatura próxima. */
export function budgetAlerts(state, ym, hojeISO) {
  const hoje = String(hojeISO || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const alertas = [];
  const brl = v => 'R$ ' + money(v).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
  const diaAtual = ym === hoje.slice(0, 7) ? Number(hoje.slice(8, 10)) : daysInMonth(ym);
  budgetSummary(state, ym).forEach(b => {
    if (b.FontesDivergemDoTotal) {
      alertas.push({ nivel: 'atencao', titulo: 'Fontes de ' + b.Categoria + ' não somam o total',
        detalhe: 'Total ' + brl(b.Limite) + ', fontes somam ' + brl(b.SomaFontes) + '. Confira a configuração.' });
    }
    if (b.Limite <= 0) return;
    const usado = b.Utilizado + b.Pendente;
    if (b.Percentual >= 100) {
      alertas.push({ nivel: 'critico', titulo: 'Orçamento estourado: ' + b.Categoria,
        detalhe: 'Usado ' + brl(usado) + ' de ' + brl(b.Limite) + ' (' + b.Percentual + '%).' });
    } else if (b.Percentual >= 80) {
      alertas.push({ nivel: 'atencao', titulo: 'Orçamento perto do limite: ' + b.Categoria,
        detalhe: 'Usado ' + brl(usado) + ' de ' + brl(b.Limite) + ' (' + b.Percentual + '%). Restam ' + brl(b.Disponivel) + '.' });
    }
    b.Fontes.forEach(f => {
      if (f.Limite > 0 && f.Percentual >= 90 && f.Percentual < 100) {
        alertas.push({ nivel: 'atencao', titulo: 'Fonte quase no limite: ' + f.NomeFonte + ' (' + b.Categoria + ')',
          detalhe: f.Percentual + '% da fonte usado. Restam ' + brl(f.Disponivel) + ' nessa fonte.' });
      }
    });
    if (ym === hoje.slice(0, 7) && diaAtual > 0 && usado > 0 && b.Percentual < 100) {
      const projecao = usado / diaAtual * daysInMonth(ym);
      if (projecao > b.Limite) {
        const porDia = usado / diaAtual;
        const dias = Math.max(1, Math.floor((b.Limite - usado) / porDia));
        alertas.push({ nivel: 'atencao', titulo: 'Neste ritmo, ' + b.Categoria + ' estoura em ~' + dias + ' dia(s)',
          detalhe: 'Projeção de ' + brl(projecao) + ' até o fim do mês, contra o limite de ' + brl(b.Limite) + '.' });
      }
    }
  });
  paymentPlan(state, hoje, 7).forEach(it => {
    if (it.atrasado) {
      alertas.push({ nivel: 'critico', titulo: 'Vencido: ' + it.descricao,
        detalhe: 'Venceu em ' + it.vencimento.split('-').reverse().join('/') + ' — ' + brl(it.valor) + '.' });
    } else if (daysBetween(hoje, it.vencimento) <= 3) {
      alertas.push({ nivel: 'atencao', titulo: 'Vence em breve: ' + it.descricao,
        detalhe: 'Vencimento ' + it.vencimento.split('-').reverse().join('/') + ' — ' + brl(it.valor) + '.' });
    }
  });
  return alertas;
}

const CATEGORY_HINTS = [
  [/mercado|supermercado|atacad|mercadinho|feira|hortifruti/, 'mercadinho'],
  [/ifood|lanche|pizza|hamburg|burger|restaurante|padaria|cafe|açaí|acai|delivery/, 'lanche'],
  [/posto|gasolina|combustivel|etanol|shell|ipiranga/, 'gasolina'],
  [/farmacia|drogaria|remedio|medicamento/, 'farmacia'],
  [/uber|99|taxi|onibus|metro|pedagio|estacionamento/, 'transporte'],
  [/netflix|spotify|assinatura|prime|hbo|disney|youtube/, 'assinaturas'],
  [/aluguel|condominio|energia|enel|agua|sabesp|internet|telefone|celular/, 'moradia'],
  [/salario|pagamento recebido|pix recebido/, 'salario']
];

/** Sugestão de categoria: regras cadastradas > histórico do próprio usuário > dicas comuns. */
export function suggestCategory(descricao, state) {
  const desc = normalize(descricao);
  if (!desc) return null;
  for (const r of (state.RegrasCategoria || [])) {
    if (!isActive(r.Ativo)) continue;
    const valor = normalize(r.Valor);
    if (!valor) continue;
    const ok = String(r.Operador || 'contem').toLowerCase().includes('igual')
      ? desc === valor : desc.includes(valor);
    if (ok) return { categoria: String(r.Categoria || ''), confianca: 0.95, motivo: 'regra cadastrada' };
  }
  const historico = new Map();
  (state.Lancamentos || []).forEach(x => {
    const d = normalize(String(x.Descricao || '').replace(/\s*\(\d+\s*\/\s*\d+\)\s*$/, ''));
    if (!d || !x.Categoria) return;
    if (d === desc || desc.includes(d) || d.includes(desc)) {
      const k = String(x.Categoria);
      historico.set(k, (historico.get(k) || 0) + (d === desc ? 3 : 1));
    }
  });
  if (historico.size) {
    const [categoria, pontos] = [...historico.entries()].sort((a, b) => b[1] - a[1])[0];
    return { categoria, confianca: Math.min(0.9, 0.55 + pontos * 0.1), motivo: 'você já lançou assim antes' };
  }
  for (const [re, cat] of CATEGORY_HINTS) {
    if (re.test(desc)) {
      const existente = (state.Categorias || []).find(c => normalize(c.Nome) === normalize(cat));
      return { categoria: existente ? String(existente.Nome) : cat, confianca: 0.5, motivo: 'palavra conhecida' };
    }
  }
  return null;
}

/**
 * Plano de pagamento por prioridade: vencidos primeiro, depois vencimento;
 * dentro do mesmo dia, maior valor primeiro. saldoApos mostra o efeito no caixa.
 */
export function paymentPlan(state, hojeISO, dias = 30) {
  const hoje = String(hojeISO).slice(0, 10);
  const limite = addDays(hoje, dias);
  const itens = [];
  (state.Lancamentos || []).forEach(x => {
    if (!isPending(x.Status) || isCancelled(x.Status) || isExcludedLancamento(x) || isCardMirror(x)) return;
    if (String(x.Tipo || '').trim() !== 'Saída') return;
    const venc = String(x.Vencimento || x.Data || '').slice(0, 10);
    if (!isValidDateStr(venc) || venc > limite) return;
    itens.push({ descricao: String(x.Descricao || 'Lançamento'), vencimento: venc,
      valor: money(Math.abs(amount(x.Valor) || 0)), origem: 'lancamento',
      conta: String(x.Conta || ''), categoria: String(x.Categoria || ''), id: String(x.ID || '') });
  });
  (state.Faturas || []).forEach(f => {
    if (String(f.Status || '') === 'Paga') return;
    const venc = String(f.Vencimento || '').slice(0, 10);
    if (!isValidDateStr(venc) || venc > limite) return;
    const card = (state.Cartoes || []).find(c => String(c.ID) === String(f.CartaoID));
    itens.push({ descricao: 'Fatura ' + (card ? String(card.Nome) : 'Cartão') + ' ' + String(f.Competencia || ''),
      vencimento: venc, valor: money(f.ValorTotal), origem: 'fatura',
      conta: String(f.ContaPagamento || ''), categoria: 'Pagamento de fatura de cartão',
      id: String(f.ID || '') });
  });
  itens.sort((a, b) => a.vencimento.localeCompare(b.vencimento) || b.valor - a.valor);
  let saldo = summary(state, hoje.slice(0, 7)).disponibilidade;
  return itens.map((it, i) => {
    saldo = money(saldo - it.valor);
    return { ...it, prioridade: i + 1, atrasado: it.vencimento < hoje, saldoApos: saldo };
  });
}

export function monthlySummary(state, ym) {
  const s = summary(state, ym);
  const gastos = gastoPorCategoriaMes(state, ym);
  const anterior = gastoPorCategoriaMes(state, addMonths(ym, -1));
  let maiorCategoria = null, maiorValor = 0;
  Object.entries(gastos).forEach(([c, v]) => { if (v > maiorValor) { maiorValor = v; maiorCategoria = c; } });
  let comparacao = null;
  Object.entries(gastos).forEach(([c, v]) => {
    const ant = anterior[c] || 0;
    if (ant > 0 && Math.abs(v - ant) >= 50) {
      const variacaoPct = Math.round((v / ant - 1) * 100);
      if (!comparacao || Math.abs(variacaoPct) > Math.abs(comparacao.variacaoPct)) {
        comparacao = { categoria: c, atual: money(v), anterior: money(ant), variacaoPct };
      }
    }
  });
  const brl = v => 'R$ ' + money(v).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
  const [y, m] = ym.split('-');
  let texto = 'Em ' + m + '/' + y + ' entraram ' + brl(s.entradas) + ', saíram ' + brl(s.saidas) +
    ' e o resultado foi ' + brl(s.resultado) + '.';
  if (maiorCategoria) texto += ' Maior gasto: ' + maiorCategoria + ' (' + brl(maiorValor) + ').';
  if (s.aPagar > 0) texto += ' Ainda há ' + brl(s.aPagar) + ' a pagar no mês.';
  if (comparacao) {
    texto += ' ' + comparacao.categoria + ' ' + (comparacao.variacaoPct >= 0 ? 'subiu ' : 'caiu ') +
      Math.abs(comparacao.variacaoPct) + '% vs. o mês anterior.';
  }
  return { texto, maiorCategoria, maiorValor: money(maiorValor),
    gastosPorCategoria: gastos, comparacaoAnterior: comparacao, resumo: s };
}

export function goalProgress(meta, state, hojeISO) {
  const hoje = String(hojeISO || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const alvo = money(meta.ValorAlvo);
  let atual = money(meta.ValorAtual || 0);
  // aportes lançados com categoria/meta no nome contam se ValorAtual não foi usado
  if (!atual && state) {
    atual = money((state.Lancamentos || [])
      .filter(x => isSettled(x.Status) && normalize(x.Categoria) === normalize('Meta: ' + (meta.Nome || '')))
      .reduce((s, x) => s + Math.abs(amount(x.Valor) || 0), 0));
  }
  const falta = Math.max(0, money(alvo - atual));
  const dataAlvo = String(meta.DataAlvo || '').slice(0, 10);
  let mesesRestantes = null, aporte = null;
  if (isValidDateStr(dataAlvo)) {
    mesesRestantes = Math.max(0,
      (Number(dataAlvo.slice(0, 4)) - Number(hoje.slice(0, 4))) * 12 +
      (Number(dataAlvo.slice(5, 7)) - Number(hoje.slice(5, 7))));
    aporte = mesesRestantes > 0 ? money(falta / mesesRestantes) : falta;
  }
  return { atual, alvo, percentual: alvo > 0 ? Math.min(100, Math.round(atual / alvo * 10000) / 100) : 0,
    falta, mesesRestantes, aporteMensalNecessario: aporte };
}

export function validateLancamento(x) {
  const erros = [];
  if (!isValidDateStr(String(x.Data || '').slice(0, 10))) erros.push('Data inválida.');
  if (!['Entrada', 'Saída', 'Transferência'].includes(String(x.Tipo || '').trim())) erros.push('Tipo inválido.');
  if (!String(x.Descricao || '').trim()) erros.push('Descrição obrigatória.');
  const v = amount(x.Valor);
  if (!isFinite(v) || v <= 0) erros.push('Valor deve ser número maior que zero.');
  if (x.Vencimento && !isValidDateStr(String(x.Vencimento).slice(0, 10))) erros.push('Vencimento inválido.');
  return { ok: erros.length === 0, erros, valorNumerico: isFinite(v) ? money(Math.abs(v)) : null };
}

/** Parcelas de uma compra: ancora na parcela 1, competência pelo fechamento. */
export function installmentSchedule({ dataCompra, valorTotal, totalParcelas, diaFechamento, diaVencimento }) {
  const n = Math.max(1, parseInt(totalParcelas || 1, 10) || 1);
  const total = money(Math.abs(amount(valorTotal) || 0));
  const base = Math.floor(total * 100 / n) / 100;
  const resto = money(total - base * n);
  const comp1 = competenciaFatura(dataCompra, diaFechamento);
  return Array.from({ length: n }, (_, i) => {
    const comp = addMonths(comp1, i);
    const vencDia = Math.min(Number(diaVencimento) || 10, daysInMonth(comp));
    return {
      parcelaAtual: i + 1, totalParcelas: n,
      valorParcela: money(base + (i === n - 1 ? resto : 0)),
      competenciaFatura: comp,
      vencimento: comp + '-' + String(vencDia).padStart(2, '0')
    };
  });
}

// ---------- paridade v2.10: mover verba / transferência de limite ----------
// v2 moverVerbaOrcamento: move limite total entre orçamentos do mês, teto =
// disponível da origem, cria destino se não existir, grava OrcamentoHistorico.
// v3 amplia: separa DÉBITO (fonte Conta) e CRÉDITO (fonte Cartao) — move a
// fonte e o total juntos; mesmo orçamento pode trocar débito<->crédito.
const TIPO_FONTE = { debito: 'Conta', credito: 'Cartao' };
export const rotuloTipoLimite = t => t === 'credito' ? 'crédito' : 'débito';
function fontesDoTipo(state, orcamentoId, tipo) {
  return (state.OrcamentoFontes || []).filter(a =>
    String(a.OrcamentoID) === String(orcamentoId) &&
    String(a.TipoFonte) === TIPO_FONTE[tipo] && isActive(a.Ativo));
}
function acharOrcamento(state, mes, id, categoria) {
  const doMes = (state.Orcamentos || []).filter(b => String(b.Mes || '').slice(0, 7) === mes);
  if (id) return doMes.find(b => String(b.ID) === String(id)) || null;
  if (categoria) return doMes.find(b =>
    budgetCategories(state, b).some(c => normalize(c) === normalize(categoria))) || null;
  return null;
}
export function previewTransferBudgetLimit(state, opts = {}) {
  const erros = [];
  const mes = String(opts.mes || '').slice(0, 7);
  const tipo = opts.tipo === 'credito' ? 'credito' : 'debito';
  const paraTipo = opts.paraTipo === 'credito' || opts.paraTipo === 'debito' ? opts.paraTipo : tipo;
  const valor = money(Math.abs(amount(opts.valor) || 0));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) erros.push('Selecione um mês válido.');
  if (!(valor > 0)) erros.push('O valor a transferir deve ser maior que zero.');
  const origem = acharOrcamento(state, mes, opts.deId, opts.deCategoria);
  if (!origem) erros.push('Não há orçamento de origem neste mês.');
  let destino = acharOrcamento(state, mes, opts.paraId, opts.paraCategoria);
  const novaCategoria = String(opts.novaCategoria || '').trim();
  const mesmo = origem && destino && String(origem.ID) === String(destino.ID);
  if (!destino && !novaCategoria) erros.push('Informe o orçamento de destino.');
  if (mesmo && tipo === paraTipo) erros.push('Origem e destino precisam ser diferentes (ou troque débito ↔ crédito no mesmo orçamento).');
  if (erros.length) return { ok: false, erros };
  const resumo = Object.fromEntries(budgetSummary(state, mes).map(b => [String(b.ID), b]));
  const resOrigem = resumo[String(origem.ID)] || { Limite: money(origem.Limite), Disponivel: money(origem.Limite), Fontes: [] };
  const fontesOrigem = fontesDoTipo(state, origem.ID, tipo);
  const fonteDisp = money((resOrigem.Fontes || [])
    .filter(f => f.TipoFonte === TIPO_FONTE[tipo])
    .reduce((s, f) => s + Math.max(0, amount(f.Disponivel)), 0));
  const fonteLimite = money(fontesOrigem.reduce((s, a) => s + Math.max(0, amount(a.Limite)), 0));
  if (!fontesOrigem.length) erros.push('O orçamento de origem não tem fonte de ' + rotuloTipoLimite(tipo) + ' ativa.');
  else if (valor > fonteDisp + 0.009) erros.push('Valor maior que o disponível de ' + rotuloTipoLimite(tipo) +
    ' na origem (R$ ' + fonteDisp.toLocaleString('pt-BR', { minimumFractionDigits: 2 }) + ').');
  if (!mesmo && valor > amount(resOrigem.Disponivel) + 0.009)
    erros.push('Valor maior que o disponível total da origem (R$ ' +
      money(resOrigem.Disponivel).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) + ').');
  let fontesDestino = [], fonteDestinoLimite = 0, resDestino = null;
  if (destino) {
    fontesDestino = fontesDoTipo(state, destino.ID, paraTipo);
    fonteDestinoLimite = money(fontesDestino.reduce((s, a) => s + Math.max(0, amount(a.Limite)), 0));
    resDestino = resumo[String(destino.ID)] || { Limite: money(destino.Limite) };
    if (!fontesDestino.length) erros.push('O destino não tem fonte de ' + rotuloTipoLimite(paraTipo) +
      ' ativa. Edite o orçamento de destino e adicione a fonte antes de transferir.');
  }
  if (erros.length) return { ok: false, erros };
  return {
    ok: true, erros: [], mes, tipo, paraTipo, valor, mesmoOrcamento: !!mesmo,
    origem: { ID: String(origem.ID), Categoria: origem.Categoria, limiteAntes: money(origem.Limite),
      limiteDepois: mesmo ? money(origem.Limite) : money(amount(origem.Limite) - valor),
      fonteAntes: fonteLimite, fonteDepois: money(fonteLimite - valor) },
    destino: destino
      ? { ID: String(destino.ID), Categoria: destino.Categoria, limiteAntes: money(destino.Limite),
          limiteDepois: mesmo ? money(destino.Limite) : money(amount(destino.Limite) + valor),
          fonteAntes: fonteDestinoLimite, fonteDepois: money(fonteDestinoLimite + valor), novo: false }
      : { ID: null, Categoria: novaCategoria, limiteAntes: 0, limiteDepois: valor,
          fonteAntes: 0, fonteDepois: valor, novo: true }
  };
}
export function transferBudgetLimit(state, opts = {}) {
  const prev = previewTransferBudgetLimit(state, opts);
  if (!prev.ok) return prev;
  const idGen = typeof opts.idGen === 'function' ? opts.idGen
    : () => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const agora = opts.dataAlteracao || new Date().toISOString();
  const alteracoes = [], historico = [];
  const origem = state.Orcamentos.find(b => String(b.ID) === prev.origem.ID);
  let restante = prev.valor;
  fontesDoTipo(state, origem.ID, prev.tipo)
    .slice().sort((a, b) => amount(b.Limite) - amount(a.Limite))
    .forEach(f => {
      if (restante <= 0) return;
      const tira = Math.min(restante, Math.max(0, amount(f.Limite)));
      if (tira > 0) { f.Limite = money(amount(f.Limite) - tira); restante = money(restante - tira);
        alteracoes.push({ colecao: 'OrcamentoFontes', op: 'update', item: f }); }
    });
  let destino;
  if (prev.destino.novo) {
    destino = { ID: idGen(), Mes: prev.mes, Categoria: prev.destino.Categoria,
      Limite: prev.valor, Responsavel: origem.Responsavel || 'Familiar', CriadoEm: agora };
    state.Orcamentos.push(destino);
    alteracoes.push({ colecao: 'Orcamentos', op: 'insert', item: destino });
    const cat = { ID: idGen(), OrcamentoID: destino.ID, Categoria: destino.Categoria, CriadoEm: agora };
    (state.OrcamentoCategorias = state.OrcamentoCategorias || []).push(cat);
    alteracoes.push({ colecao: 'OrcamentoCategorias', op: 'insert', item: cat });
    const fonteOrigem = fontesDoTipo(state, origem.ID, prev.tipo)[0] || {};
    const fonte = { ID: idGen(), OrcamentoID: destino.ID, TipoFonte: TIPO_FONTE[prev.paraTipo],
      FonteID: fonteOrigem.FonteID || '', NomeFonte: fonteOrigem.NomeFonte || '',
      Limite: prev.valor, Ativo: true, CriadoEm: agora };
    state.OrcamentoFontes.push(fonte);
    alteracoes.push({ colecao: 'OrcamentoFontes', op: 'insert', item: fonte });
  } else {
    destino = state.Orcamentos.find(b => String(b.ID) === prev.destino.ID);
    const fonte = fontesDoTipo(state, destino.ID, prev.paraTipo)[0];
    fonte.Limite = money(amount(fonte.Limite) + prev.valor);
    alteracoes.push({ colecao: 'OrcamentoFontes', op: 'update', item: fonte });
    if (!prev.mesmoOrcamento) {
      destino.Limite = money(amount(destino.Limite) + prev.valor);
      alteracoes.push({ colecao: 'Orcamentos', op: 'update', item: destino });
    }
  }
  if (!prev.mesmoOrcamento) {
    origem.Limite = money(amount(origem.Limite) - prev.valor);
    alteracoes.push({ colecao: 'Orcamentos', op: 'update', item: origem });
  }
  const dist = { movimento: 'transferir limite', tipo: prev.tipo, paraTipo: prev.paraTipo,
    de: prev.origem.Categoria, para: prev.destino.Categoria, valor: prev.valor,
    motivo: String(opts.motivo || '').trim() };
  [[prev.origem, origem], [prev.destino, destino]].forEach(([lado, orc]) => {
    const h = { ID: idGen(), OrcamentoID: String(orc.ID), DataAlteracao: agora,
      Usuario: String(opts.usuario || ''), ValorTotalAnterior: lado.limiteAntes,
      ValorTotalNovo: lado.limiteDepois,
      DistribuicaoAnteriorJson: { tipo: prev.tipo, fonteLimite: lado.fonteAntes },
      DistribuicaoNovaJson: { ...dist, fonteLimite: lado.fonteDepois } };
    (state.OrcamentoHistorico = state.OrcamentoHistorico || []).push(h);
    historico.push(h);
    alteracoes.push({ colecao: 'OrcamentoHistorico', op: 'insert', item: h });
  });
  return { ...prev, ok: true, alteracoes, historico };
}

// ---------- paridade v2.10: demais operações ----------
export function addTransfer(state, { contaOrigem, contaDestino, valor, data, descricao, responsavel, idGen } = {}) {
  const v = money(Math.abs(amount(valor) || 0));
  const erros = [];
  if (!contaOrigem || !contaDestino) erros.push('Informe as contas de origem e destino.');
  if (contaOrigem && contaOrigem === contaDestino) erros.push('As contas precisam ser diferentes.');
  if (!(v > 0)) erros.push('Valor deve ser maior que zero.');
  if (!isValidDateStr(String(data || '').slice(0, 10))) erros.push('Data inválida.');
  if (erros.length) return { ok: false, erros };
  const gen = idGen || (() => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  const tr = { ID: gen(), Data: data, ContaOrigem: contaOrigem, ContaDestino: contaDestino,
    Valor: v, Descricao: descricao || ('Transferência ' + contaOrigem + ' → ' + contaDestino),
    Responsavel: responsavel || 'Familiar' };
  const perna = (conta, tipo) => ({ ID: gen(), Data: data, Tipo: tipo, Descricao: tr.Descricao,
    Categoria: 'Transferência entre contas', Conta: conta, FormaPagamento: 'Transferência',
    Valor: v, Status: 'Pago', DataEfetivacao: data, TransferenciaID: tr.ID,
    Responsavel: tr.Responsavel });
  const saida = perna(contaOrigem, 'Saída'), entrada = perna(contaDestino, 'Entrada');
  tr.LancamentoOrigemID = saida.ID; tr.LancamentoDestinoID = entrada.ID;
  (state.Transferencias = state.Transferencias || []).push(tr);
  state.Lancamentos.push(saida, entrada);
  return { ok: true, erros: [], transferencia: tr, alteracoes: [
    { colecao: 'Transferencias', op: 'insert', item: tr },
    { colecao: 'Lancamentos', op: 'insert', item: saida },
    { colecao: 'Lancamentos', op: 'insert', item: entrada }] };
}
export function settleLancamento(state, id, dataISO) {
  const l = (state.Lancamentos || []).find(x => String(x.ID) === String(id));
  if (!l) return { ok: false, erros: ['Lançamento não encontrado.'] };
  l.Status = String(l.Tipo) === 'Entrada' ? 'Recebido' : 'Pago';
  l.DataEfetivacao = dataISO || l.Data;
  return { ok: true, erros: [], alteracoes: [{ colecao: 'Lancamentos', op: 'update', item: l }] };
}
export function unsettleLancamento(state, id) {
  const l = (state.Lancamentos || []).find(x => String(x.ID) === String(id));
  if (!l) return { ok: false, erros: ['Lançamento não encontrado.'] };
  l.Status = 'Pendente'; delete l.DataEfetivacao;
  return { ok: true, erros: [], alteracoes: [{ colecao: 'Lancamentos', op: 'update', item: l }] };
}
export function payInvoice(state, { faturaId, valor, data, conta, responsavel, idGen } = {}) {
  const f = (state.Faturas || []).find(x => String(x.ID) === String(faturaId));
  if (!f) return { ok: false, erros: ['Fatura não encontrada.'] };
  if (String(f.Status) === 'Paga') return { ok: false, erros: ['Fatura já está paga.'] };
  const total = money(f.ValorTotal);
  const v = valor == null || valor === '' ? total : money(Math.abs(amount(valor) || 0));
  if (!(v > 0)) return { ok: false, erros: ['Informe um valor maior que zero.'] };
  const gen = idGen || (() => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  const card = (state.Cartoes || []).find(c => String(c.ID) === String(f.CartaoID));
  const lanc = { ID: gen(), Data: data, Tipo: 'Saída',
    Descricao: 'Pagamento fatura ' + (card ? card.Nome : 'cartão') + ' ' + f.Competencia +
      (v < total ? ' (parcial)' : ''),
    Categoria: 'Pagamento de fatura de cartão', Conta: conta || f.ContaPagamento || '',
    FormaPagamento: 'Débito', Valor: v, Status: 'Pago', DataEfetivacao: data,
    FaturaID: f.ID, Responsavel: responsavel || 'Familiar' };
  state.Lancamentos.push(lanc);
  const alteracoes = [{ colecao: 'Lancamentos', op: 'insert', item: lanc }];
  if (v >= total - 0.009) {
    f.Status = 'Paga'; f.DataPagamento = data; f.ContaPagamento = lanc.Conta;
    alteracoes.push({ colecao: 'Faturas', op: 'update', item: f });
  } else {
    f.ValorTotal = money(total - v);
    alteracoes.push({ colecao: 'Faturas', op: 'update', item: f });
  }
  return { ok: true, erros: [], parcial: v < total, alteracoes };
}
export function reverseInvoicePayment(state, faturaId) {
  const f = (state.Faturas || []).find(x => String(x.ID) === String(faturaId));
  if (!f) return { ok: false, erros: ['Fatura não encontrada.'] };
  const pagos = (state.Lancamentos || []).filter(l => String(l.FaturaID || '') === String(f.ID) &&
    isSettled(l.Status) && !isCancelled(l.Status));
  const soma = money(pagos.reduce((s, l) => s + Math.abs(amount(l.Valor) || 0), 0));
  const alteracoes = [];
  pagos.forEach(l => { l.Status = 'Cancelado';
    alteracoes.push({ colecao: 'Lancamentos', op: 'update', item: l }); });
  if (String(f.Status) === 'Paga') f.ValorTotal = soma || money(f.ValorTotal);
  else f.ValorTotal = money(amount(f.ValorTotal) + soma);
  f.Status = 'Aberta'; delete f.DataPagamento;
  alteracoes.push({ colecao: 'Faturas', op: 'update', item: f });
  return { ok: true, erros: [], estornado: soma, alteracoes };
}
export function buildCardPurchase(state, { cartaoId, descricao, categoria, dataCompra, valorTotal,
    totalParcelas, responsavel, idGen } = {}) {
  const card = (state.Cartoes || []).find(c => String(c.ID) === String(cartaoId));
  if (!card) return { ok: false, erros: ['Selecione o cartão.'] };
  const total = money(Math.abs(amount(valorTotal) || 0));
  if (!(total > 0)) return { ok: false, erros: ['Valor deve ser maior que zero.'] };
  if (!isValidDateStr(String(dataCompra || '').slice(0, 10))) return { ok: false, erros: ['Data da compra inválida.'] };
  const gen = idGen || (() => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  const chave = gen();
  const rows = installmentSchedule({ dataCompra, valorTotal: total, totalParcelas,
    diaFechamento: card.DiaFechamento, diaVencimento: card.DiaVencimento }).map(p => ({
    ID: gen(), CartaoID: card.ID, Data: dataCompra, DataCompra: dataCompra,
    Descricao: descricao || 'Compra no cartão', Categoria: categoria || '',
    Valor: p.valorParcela, ValorTotal: total, ValorParcela: p.valorParcela,
    ParcelaAtual: p.parcelaAtual, TotalParcelas: p.totalParcelas,
    CompetenciaFatura: p.competenciaFatura, Status: 'Aberta',
    ChaveImportacao: chave, Responsavel: responsavel || 'Familiar' }));
  rows.forEach(r => state.ComprasCartao.push(r));
  // garante fatura de cada competência
  const alteracoes = rows.map(r => ({ colecao: 'ComprasCartao', op: 'insert', item: r }));
  [...new Set(rows.map(r => r.CompetenciaFatura))].forEach(comp => {
    let f = (state.Faturas || []).find(x => String(x.CartaoID) === String(card.ID) &&
      String(x.Competencia).slice(0, 7) === comp);
    const somaComp = money(state.ComprasCartao
      .filter(x => String(x.CartaoID) === String(card.ID) && String(x.CompetenciaFatura).slice(0, 7) === comp)
      .reduce((s, x) => s + Math.abs(amount(x.ValorParcela) || 0), 0));
    if (!f) {
      const vencDia = Math.min(Number(card.DiaVencimento) || 10, daysInMonth(comp));
      f = { ID: gen(), CartaoID: card.ID, Competencia: comp, ValorTotal: somaComp,
        Vencimento: comp + '-' + String(vencDia).padStart(2, '0'), Status: 'Aberta',
        ContaPagamento: card.ContaPagamento || '' };
      state.Faturas.push(f);
      alteracoes.push({ colecao: 'Faturas', op: 'insert', item: f });
    } else if (String(f.Status) !== 'Paga') {
      f.ValorTotal = somaComp;
      alteracoes.push({ colecao: 'Faturas', op: 'update', item: f });
    }
  });
  return { ok: true, erros: [], compras: rows, alteracoes };
}
export function statement(state, contaNome) {
  const conta = (state.Contas || []).find(c => String(c.Nome) === String(contaNome));
  const transfers = state.Transferencias || [];
  // Igual à v2: a data do extrato é a da efetivação (baixa), com a data do
  // lançamento como reserva; transferência conta pela direção na conta
  // (destino entra, origem sai) e espelho de cartão fica fora.
  const dataExtrato = x => String(x.DataEfetivacao || x.Data || '').slice(0, 10);
  let saldo = money(conta ? conta.SaldoInicial : 0);
  const movs = (state.Lancamentos || [])
    .filter(x => String(x.Conta || '') === String(contaNome) && isSettled(x.Status) &&
      !isCancelled(x.Status) && !isCardMirror(x))
    .slice().sort((a, b) => dataExtrato(a).localeCompare(dataExtrato(b)));
  const linhas = movs.map(x => {
    const v = Math.abs(amount(x.Valor) || 0), tipo = String(x.Tipo || '');
    let sinal, direcao = '';
    if (tipo.toLowerCase().includes('transfer')) {
      const tr = transfers.find(t => String(t.ID) === String(x.TransferenciaID));
      direcao = tr && String(tr.ContaDestino || '') === String(contaNome) ? 'in' : 'out';
      sinal = direcao === 'in' ? v : -v;
    } else sinal = tipo === 'Entrada' ? v : (tipo === 'Saída' ? -v : 0);
    saldo = money(saldo + sinal);
    return { ID: x.ID, Data: dataExtrato(x), DataLancamento: x.Data,
      Descricao: x.Descricao, Categoria: x.Categoria, Tipo: x.Tipo,
      FormaPagamento: x.FormaPagamento, Status: x.Status,
      TransferenciaID: x.TransferenciaID || '', FaturaID: x.FaturaID || '',
      DirecaoTransferencia: direcao,
      Valor: money(sinal), SaldoApos: saldo };
  });
  return { conta: contaNome, saldoInicial: money(conta ? conta.SaldoInicial : 0),
    saldoAtual: saldo, linhas };
}
export function generateRecurring(state, { deISO, ateISO, idGen } = {}) {
  const gen = idGen || (() => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  const existe = new Set((state.Lancamentos || []).map(l =>
    normalize(l.Descricao) + '|' + String(l.Vencimento || l.Data || '').slice(0, 7)));
  const criados = [];
  (state.Recorrentes || []).forEach(r => {
    recurringOccurrences(r, deISO, ateISO).forEach(oc => {
      const chave = normalize(r.Descricao) + '|' + oc.chave;
      if (existe.has(chave)) return;
      existe.add(chave);
      const l = { ID: gen(), Data: oc.data, Tipo: r.Tipo || 'Saída', Descricao: r.Descricao,
        Categoria: r.Categoria || '', Conta: r.Conta || '', FormaPagamento: r.FormaPagamento || '',
        Valor: money(Math.abs(amount(r.Valor) || 0)), Status: 'Pendente', Vencimento: oc.data,
        Responsavel: r.Responsavel || 'Familiar' };
      state.Lancamentos.push(l); criados.push(l);
    });
  });
  return { ok: true, criados, alteracoes: criados.map(l =>
    ({ colecao: 'Lancamentos', op: 'insert', item: l })) };
}
export function detectRecurring(state) {
  const grupos = {};
  (state.Lancamentos || []).filter(l => isSettled(l.Status) && !isCancelled(l.Status) &&
      String(l.Tipo) === 'Saída' && !isExcludedLancamento(l))
    .forEach(l => {
      const k = normalize(l.Descricao);
      if (!k) return;
      (grupos[k] = grupos[k] || []).push(l);
    });
  const jaRecorrente = new Set((state.Recorrentes || []).map(r => normalize(r.Descricao)));
  return Object.entries(grupos)
    .map(([k, ls]) => ({ descricao: ls[0].Descricao, categoria: ls[0].Categoria,
      conta: ls[0].Conta, ocorrencias: ls.length,
      meses: new Set(ls.map(l => String(l.Data).slice(0, 7))).size,
      valorMedio: money(ls.reduce((s, l) => s + Math.abs(amount(l.Valor) || 0), 0) / ls.length),
      dia: Number(String(ls[ls.length - 1].Data).slice(8, 10)) || 1, chave: k }))
    .filter(g => g.meses >= 3 && !jaRecorrente.has(g.chave))
    .sort((a, b) => b.ocorrencias - a.ocorrencias);
}
export function aporteMeta(state, { metaId, valor, data, conta, responsavel, idGen } = {}) {
  const meta = (state.Metas || []).find(m => String(m.ID) === String(metaId));
  if (!meta) return { ok: false, erros: ['Meta não encontrada.'] };
  const v = money(Math.abs(amount(valor) || 0));
  if (!(v > 0)) return { ok: false, erros: ['Informe um valor de aporte maior que zero.'] };
  const gen = idGen || (() => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  const lanc = { ID: gen(), Data: data, Tipo: 'Saída', Descricao: 'Aporte à meta ' + (meta.Nome || ''),
    Categoria: 'Aporte a meta', Conta: conta || meta.Conta || '', FormaPagamento: 'Transferência',
    Valor: v, Status: 'Pago', DataEfetivacao: data, Observacoes: 'META:' + meta.ID,
    Responsavel: responsavel || 'Familiar' };
  state.Lancamentos.push(lanc);
  meta.ValorAtual = money(amount(meta.ValorAtual) + v);
  return { ok: true, erros: [], alteracoes: [
    { colecao: 'Lancamentos', op: 'insert', item: lanc },
    { colecao: 'Metas', op: 'update', item: meta }] };
}
export function suggestBudgets(state, ym) {
  const meses = [addMonths(ym, -1), addMonths(ym, -2), addMonths(ym, -3)];
  const porCat = {};
  meses.forEach(m => Object.entries(gastoPorCategoriaMes(state, m)).forEach(([c, v]) => {
    porCat[c] = porCat[c] || { soma: 0 };
    porCat[c].soma += v;
  }));
  const ultimo = gastoPorCategoriaMes(state, addMonths(ym, -1));
  return Object.entries(porCat)
    .map(([categoria, g]) => ({ categoria, media3Meses: money(g.soma / 3),
      ultimoMes: money(ultimo[categoria] || 0) }))
    .filter(s => s.media3Meses > 0)
    .sort((a, b) => b.media3Meses - a.media3Meses);
}
export function insights(state, ym, hojeISO) {
  const out = [];
  const ms = monthlySummary(state, ym);
  out.push(ms.texto);
  budgetAlerts(state, ym, hojeISO).forEach(a => out.push(a.titulo + ' — ' + a.detalhe));
  detectRecurring(state).slice(0, 3).forEach(g =>
    out.push('Parece recorrente: ' + g.descricao + ' (' + g.meses + ' meses, média R$ ' +
      g.valorMedio.toLocaleString('pt-BR', { minimumFractionDigits: 2 }) + ').'));
  return out;
}
export function diagnostico(state, ym) {
  const problemas = [];
  budgetSummary(state, ym).forEach(b => {
    if (b.FontesDivergemDoTotal) problemas.push('Orçamento ' + b.Categoria +
      ': fontes somam R$ ' + b.SomaFontes + ' ≠ total R$ ' + b.Limite + '.');
    if (!b.Fontes.length) problemas.push('Orçamento ' + b.Categoria + ' sem fontes (débito/crédito).');
  });
  const vistos = new Map();
  (state.Lancamentos || []).forEach(l => {
    const k = String(l.Data).slice(0, 10) + '|' + normalize(l.Descricao) + '|' + money(l.Valor);
    if (vistos.has(k) && !isCancelled(l.Status)) problemas.push('Possível lançamento duplicado: ' +
      l.Descricao + ' em ' + String(l.Data).slice(0, 10) + ' (R$ ' + money(l.Valor) + ').');
    vistos.set(k, true);
  });
  accountBalances(state).filter(c => c.Ativa && c.SaldoAtual < 0)
    .forEach(c => problemas.push('Conta ' + c.Nome + ' com saldo negativo (R$ ' + c.SaldoAtual + ').'));
  (state.Faturas || []).filter(f => String(f.Status) !== 'Paga' &&
      String(f.Vencimento || '') < new Date().toISOString().slice(0, 10))
    .forEach(f => problemas.push('Fatura vencida e não paga: ' + f.Competencia +
      ' (R$ ' + money(f.ValorTotal) + ').'));
  return problemas;
}
export function patrimonioSnapshot(state, ym, idGen) {
  const saldoTotal = money(accountBalances(state).filter(c => c.Ativa)
    .reduce((s, c) => s + amount(c.SaldoAtual), 0));
  const gen = idGen || (() => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  const existente = (state.PatrimonioHistorico || []).find(p => String(p.Mes) === ym);
  if (existente) {
    existente.SaldoTotal = saldoTotal;
    return { ok: true, item: existente, alteracoes: [
      { colecao: 'PatrimonioHistorico', op: 'update', item: existente }] };
  }
  const item = { ID: gen(), Mes: ym, SaldoTotal: saldoTotal, CriadoEm: new Date().toISOString() };
  (state.PatrimonioHistorico = state.PatrimonioHistorico || []).push(item);
  return { ok: true, item, alteracoes: [{ colecao: 'PatrimonioHistorico', op: 'insert', item }] };
}
export function reportData(state, ym) {
  const s = summary(state, ym);
  return { mes: ym, entradas: s.entradas, saidas: s.saidas, resultado: s.resultado,
    aPagar: s.aPagar, aReceber: s.aReceber,
    gastosPorCategoria: gastoPorCategoriaMes(state, ym),
    orcamentos: s.orcamentos, contas: accountBalances(state) };
}
export function lancamentosCsv(state, ym) {
  const esc = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const linhas = [['Data', 'Tipo', 'Descricao', 'Categoria', 'Conta', 'FormaPagamento',
    'Valor', 'Status', 'Vencimento', 'Responsavel'].join(';')];
  (state.Lancamentos || []).filter(l => String(l.Data || '').slice(0, 7) === ym)
    .slice().sort((a, b) => String(a.Data).localeCompare(String(b.Data)))
    .forEach(l => linhas.push([String(l.Data).slice(0, 10), l.Tipo, l.Descricao, l.Categoria,
      l.Conta, l.FormaPagamento, money(l.Valor).toFixed(2).replace('.', ','),
      l.Status, String(l.Vencimento || '').slice(0, 10), l.Responsavel].map(esc).join(';')));
  return linhas.join('\n');
}
// Importação CSV genérico / PicPay / texto colado, com prévia e dedup (paridade v2).
function parseCsvRows(text) {
  const linhas = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n').filter(l => l.trim());
  if (!linhas.length) return [];
  const delim = (linhas[0].match(/;/g) || []).length >= (linhas[0].match(/,/g) || []).length ? ';' : ',';
  return linhas.map(linha => {
    const cols = []; let atual = '', aspas = false;
    for (let i = 0; i < linha.length; i++) {
      const ch = linha[i];
      if (aspas) {
        if (ch === '"' && linha[i + 1] === '"') { atual += '"'; i++; }
        else if (ch === '"') aspas = false;
        else atual += ch;
      } else if (ch === '"') aspas = true;
      else if (ch === delim) { cols.push(atual.trim()); atual = ''; }
      else atual += ch;
    }
    cols.push(atual.trim());
    return cols;
  });
}
function parseDataFlex(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
  if (m) return '20' + m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
  return '';
}
export function previewImportText(state, text, { contaPadrao = '' } = {}) {
  const rows = parseCsvRows(text);
  const itens = [], erros = [];
  const header = rows.length ? rows[0].map(h => normalize(h)) : [];
  const idx = (...nomes) => header.findIndex(h => nomes.some(n => h.includes(n)));
  const iData = idx('data'), iDesc = idx('descricao', 'origem / destino', 'origem', 'destino',
      'historico', 'titulo', 'favorecido', 'estabelecimento', 'detalhe', 'nome'),
    iValor = idx('valor', 'quantia', 'amount'), iCat = idx('categoria'),
    iConta = idx('conta'), iTipo = idx('tipo'), iForma = idx('forma'), iHora = idx('hora');
  const temCabecalho = iData >= 0 && iValor >= 0;
  const corpo = temCabecalho ? rows.slice(1) : rows;
  corpo.forEach((cols, i) => {
    let data, desc, valorRaw, categoria = '', conta = contaPadrao, tipo = '', forma = '', hora = '';
    if (temCabecalho) {
      data = parseDataFlex(cols[iData]); desc = cols[iDesc >= 0 ? iDesc : 1] || '';
      valorRaw = cols[iValor]; categoria = iCat >= 0 ? cols[iCat] : '';
      conta = (iConta >= 0 && cols[iConta]) || contaPadrao;
      tipo = iTipo >= 0 ? cols[iTipo] : '';
      forma = iForma >= 0 ? cols[iForma] : '';
      hora = iHora >= 0 ? cols[iHora] : '';
    } else if (cols.length >= 5 && parseDataFlex(cols[0]) && /^\d{1,2}:\d{2}/.test(String(cols[1] || '').trim())) {
      // PicPay sem cabeçalho (arquivo ou colado):
      // 2026-12-13,15:47,"Compra realizada","Loja X","-R$ 41,90","Com saldo"
      data = parseDataFlex(cols[0]); hora = String(cols[1] || '').trim();
      tipo = cols[2] || ''; desc = cols[3] || ''; valorRaw = cols[4]; forma = cols[5] || '';
    } else {
      // texto colado: dd/mm/aaaa descrição valor
      const m = cols.join(' ').match(/(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(.+?)\s+(-?R?\$?\s*[\d.,]+)\s*$/);
      if (!m) { erros.push('Linha ' + (i + 1) + ' não reconhecida: ' + cols.join(' ').slice(0, 60)); return; }
      data = parseDataFlex(m[1]); desc = m[2]; valorRaw = m[3];
    }
    const v = amount(valorRaw);
    if (!data || !desc || !isFinite(v) || v === 0) {
      erros.push('Linha ' + (i + 1) + ' inválida (data/descrição/valor).'); return;
    }
    const nt = normalize(tipo), nf = normalize(forma), nd = normalize(desc);
    const negativo = /[-−–]/.test(String(valorRaw)) || v < 0 ||
      /saida|debito|compra|pagamento|pix enviado|transferencia enviada|saque/.test(nt);
    const entrada = !negativo && (/pix recebido|recebido|deposito|credito|salario/.test(nt) || v > 0);
    // Igual à v2: cartão/cofrinho/fatura não entram direto (evita duplicar).
    let motivoRevisao = '';
    if (nf.includes('com cartao')) motivoRevisao = 'Pagamento com cartão: revisar para não debitar o saldo da conta.';
    else if (/dinheiro guardado|cofrinho/.test(nt + ' ' + nd)) motivoRevisao = 'Movimentação de cofrinho: classifique como transferência para a conta Cofre.';
    else if (/fatura picpay card/.test(nd)) motivoRevisao = 'Pagamento de fatura: não lançar como despesa se as compras já estiverem registradas.';
    itens.push({ Data: data, Descricao: desc.trim(),
      Tipo: entrada ? 'Entrada' : 'Saída',
      Valor: money(Math.abs(v)),
      Categoria: categoria || (suggestCategory(desc, state) || {}).categoria || '',
      Conta: conta, Status: 'Pago', DataEfetivacao: data,
      FormaPagamento: forma || 'Importação',
      Observacoes: [tipo, hora].filter(Boolean).join(' - '),
      revisar: !!motivoRevisao, motivoRevisao });
  });
  const existentes = new Set((state.Lancamentos || []).map(l =>
    String(l.Data).slice(0, 10) + '|' + normalize(l.Descricao) + '|' + money(l.Valor)));
  itens.forEach(it => {
    it.duplicado = existentes.has(it.Data + '|' + normalize(it.Descricao) + '|' + it.Valor);
  });
  return { itens, erros,
    novos: itens.filter(i => !i.duplicado && !i.revisar).length,
    duplicados: itens.filter(i => i.duplicado).length,
    revisar: itens.filter(i => i.revisar && !i.duplicado).length };
}
export function applyImport(state, preview, { responsavel, idGen } = {}) {
  const gen = idGen || (() => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  const criados = (preview.itens || []).filter(i => !i.duplicado && !i.revisar).map(i => {
    const l = { ID: gen(), Data: i.Data, Tipo: i.Tipo, Descricao: i.Descricao,
      Categoria: i.Categoria || '', Conta: i.Conta || '',
      FormaPagamento: i.FormaPagamento || 'Importação',
      Valor: money(i.Valor), Status: 'Pago', DataEfetivacao: i.Data,
      Observacoes: i.Observacoes || '',
      Responsavel: responsavel || 'Familiar' };
    state.Lancamentos.push(l);
    return l;
  });
  return { ok: true, criados, alteracoes: criados.map(l =>
    ({ colecao: 'Lancamentos', op: 'insert', item: l })) };
}
export function applyCategoryRules(state) {
  const regras = (state.RegrasCategoria || []).filter(r => isActive(r.Ativo) || r.Ativo === undefined);
  let alterados = 0; const alteracoes = [];
  (state.Lancamentos || []).forEach(l => {
    const regra = regras.find(r => r.Padrao &&
      normalize(l.Descricao).includes(normalize(r.Padrao)));
    if (regra && normalize(l.Categoria) !== normalize(regra.Categoria)) {
      l.Categoria = regra.Categoria; alterados++;
      alteracoes.push({ colecao: 'Lancamentos', op: 'update', item: l });
    }
  });
  return { ok: true, alterados, alteracoes };
}
