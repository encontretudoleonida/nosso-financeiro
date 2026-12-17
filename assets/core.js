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
 *   movem o saldo de cada conta (pernas). Idem a movimentação interna
 *   detectada (par saída/entrada do mesmo valor entre contas próprias,
 *   ex.: salário que cai no Bradesco e vai pro PicPay): fora de todos os
 *   totais do mês, mas move o saldo e aparece com selo "entre contas".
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
  if (typeof v === 'number') return isFinite(v) ? v : NaN;
  if (v instanceof Date) return NaN;
  let s = String(v).trim().replace(/\s/g, '').replace(/R\$/gi, '');
  if (!s) return 0;
  let neg = /^[-−–]/.test(s) || /[-−–]$/.test(s) || /^\(.*\)$/.test(s);
  s = s.replace(/^\((.*)\)$/, '$1').replace(/^[+\-−–]/, '').replace(/[-−–]$/, '');
  if (s.indexOf(',') >= 0) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, ''); // milhar pt-BR
  const n = Number(s);
  if (!isFinite(n)) return NaN;
  return neg ? -Math.abs(n) : Math.abs(n);
}

export function money(v) {
  const n = amount(v);
  return Math.round(((typeof n === 'number' && isFinite(n)) ? n : 0) * 100) / 100;
}

export function isSettled(status) {
  return ['pago', 'recebido', 'efetuado', 'efetuada'].includes(normalize(status));
}
export function isPending(status) {
  return ['pendente', 'a pagar', 'a receber'].includes(normalize(status));
}
export function localTodayISO() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}
const tipoNorm = x => normalize(x && x.Tipo);
const isEntrada = x => tipoNorm(x) === 'entrada';
const isSaida = x => tipoNorm(x) === 'saida';
export function isCancelled(status) {
  return normalize(status).startsWith('cancelad');
}
export function isActive(v) {
  return v === true || ['true', 'sim', '1', 'ativo'].includes(String(v || '').trim().toLowerCase());
}

/** Lançamentos que nunca entram em resumo/orçamento (transferência e pagamento de fatura). */
export function isExcludedLancamento(x) {
  return !!x.TransferenciaID || !!x.FaturaID ||
    String(x.Tipo || '').toLowerCase().includes('transfer') ||
    ['pagamento de fatura de cartao', 'transferencia entre contas'].includes(normalize(x.Categoria));
}

/** Espelho de compra no cartão: não sai do saldo da conta (sai no pagamento da fatura). */
export function isCardMirror(x) {
  // 'Crédito', 'Crédito à vista' e 'Crédito parcelado' com cartão são espelho:
  // quem conta é a compra no cartão (orçamento) e o pagamento da fatura (saldo).
  return normalize(x.FormaPagamento).startsWith('credito') && !!x.CartaoID;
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
  const total = parseInt(p.TotalParcelas || 1, 10) || 1;
  // à vista sem chave: cada linha é uma compra (2 iFood iguais não fundem)
  if (total <= 1 && p.ID) return 'id|' + String(p.ID);
  return 'f|' + String(p.CartaoID || '') + '|' + String(p.DataCompra || p.Data || '').slice(0, 10) + '|' + desc +
    '|' + String(Math.round((amount(p.ValorTotal) || 0) * 100) / 100) +
    '|' + String(total);
}

export function agruparComprasCartao(purchases) {
  const map = new Map();
  (purchases || []).filter(p => !isCancelled(p.Status)).forEach(p => {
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
      dataCompra: String(rep.DataCompra || rep.Data || ''),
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

// Distribui o gasto entre fontes do mesmo tipo/conta: enche a 1ª até o
// limite, depois a próxima (antes ia tudo p/ 1ª, que estourava sozinha).
function atribuirFontes(fontes, valor, pago) {
  let restante = valor;
  for (const f of fontes) {
    if (restante <= 0) break;
    const campo = pago ? 'Utilizado' : 'Pendente';
    const espaco = Math.max(0, f.Limite - f.Utilizado - f.Pendente);
    const parte = Math.min(restante, espaco > 0 ? espaco : (f === fontes[fontes.length - 1] ? restante : 0));
    f[campo] += parte; restante -= parte;
  }
  if (restante > 0 && fontes.length) fontes[fontes.length - 1][pago ? 'Utilizado' : 'Pendente'] += restante;
}
/** Orçamentos do mês com consumo por fonte — regra v2.8/v2.6/v2.7 idêntica. */
export function budgetSummary(state, ym) {
  const budgets = (state.Orcamentos || []).filter(b => String(b.Mes || '').slice(0, 7) === ym);
  const tx = state.Lancamentos || [], purchases = state.ComprasCartao || [];
  const cards = state.Cartoes || [], accounts = state.Contas || [];
  // Fonte ativa DUPLICADA idêntica (mesmo orçamento/tipo/fonte/limite, bug
  // da edição 2026-12-16) conta uma vez só — senão o limite dobra na tela.
  const allocations = [];
  const fontesVistas = new Set();
  (state.OrcamentoFontes || []).filter(a => isActive(a.Ativo)).forEach(a => {
    const k = [a.OrcamentoID, a.TipoFonte, a.FonteID, money(a.Limite), normalize(a.NomeFonte)].join('|');
    if (!fontesVistas.has(k)) { fontesVistas.add(k); allocations.push(a); }
  });
  const linked = linkedLaunchIds(purchases);
  const internos = detectarMovimentosInternos(state);
  const amt = x => Math.abs(amount(x.Valor) || 0);

  return budgets.map(b => {
    const categories = budgetCategories(state, b);
    const catSet = new Set(categories.map(c => normalize(c)));
    const sources = allocations.filter(a => String(a.OrcamentoID) === String(b.ID)).map(a => {
      const current = a.TipoFonte === 'Conta'
        ? accounts.find(x => String(x.ID) === String(a.FonteID))
        : cards.find(x => String(x.ID) === String(a.FonteID));
      return {
        TipoFonte: String(a.TipoFonte || ''), FonteID: String(a.FonteID || ''),
        NomeFonte: String((current && current.Nome) || a.NomeFonte || ''),
        Limite: Math.max(0, amount(a.Limite) || 0), Utilizado: 0, Pendente: 0
      };
    });
    let used = 0, reserved = 0, unassignedUsed = 0, unassignedPending = 0, comprometidoFuturo = 0;

    tx.forEach(x => {
      if (!isSaida(x) || isCancelled(x.Status) || isCardMirror(x) ||
          isExcludedLancamento(x) || internos.linhas.has(x) ||
          linked.has(String(x.ID || ''))) return;
      if (!catSet.has(normalize(x.Categoria))) return;
      const isPaid = isSettled(x.Status) && String(x.Data || x.DataEfetivacao || '').slice(0, 7) === ym;
      const isPend = ['pendente', 'a pagar'].includes(String(x.Status || '').trim().toLowerCase()) &&
        String(x.Vencimento || x.Data || '').slice(0, 7) === ym;
      if (!isPaid && !isPend) return;
      const value = amt(x);
      if (isPaid) used += value; else reserved += value;
      const candidatas = sources.filter(a => a.TipoFonte === 'Conta' && normalize(x.Conta) === normalize(a.NomeFonte));
      if (candidatas.length) atribuirFontes(candidatas, value, isPaid);
      else if (isPaid) unassignedUsed += value; else unassignedPending += value;
    });

    agruparComprasCartao(purchases).forEach(g => {
      if (g.totalParcelas !== 1) return; // parcelada: zero no orçamento
      if (!catSet.has(normalize(g.categoria))) return;
      const mesCompra = String(g.dataCompra || '').slice(0, 7) || String(g.competenciaFatura || '').slice(0, 7);
      if (mesCompra === ym) {
        used += g.valorTotal;
        const candidatas = sources.filter(a => a.TipoFonte === 'Cartao' && String(a.FonteID) === String(g.cartaoId));
        if (candidatas.length) atribuirFontes(candidatas, g.valorTotal, true);
        else unassignedUsed += g.valorTotal;
      }
    });

    purchases.forEach(p => {
      if (isCancelled(p.Status) || !catSet.has(normalize(p.Categoria))) return;
      const comp = String(p.CompetenciaFatura || '').slice(0, 7);
      if (!comp || comp <= ym) return;
      // Compra à vista já contou no Utilizado do mês da compra (regra do
      // Bryan): a parcela na fatura do mês seguinte NÃO é compromisso
      // futuro de novo — senão o mesmo gasto aparece 2x na tela
      // (usado + comprometido futuro). Só parcelada (zero no orçamento)
      // e à vista de mês futuro entram aqui.
      const totalParcelas = parseInt(p.TotalParcelas || 1, 10) || 1;
      const mesCompra = String(p.DataCompra || p.Data || '').slice(0, 7) || comp;
      if (totalParcelas === 1 && mesCompra <= ym) return;
      comprometidoFuturo += Math.abs(amount(p.ValorParcela) || 0);
    });

    sources.forEach(a => {
      a.Disponivel = money(a.Limite - a.Utilizado - a.Pendente);
      a.Percentual = a.Limite > 0 ? Math.round((a.Utilizado + a.Pendente) / a.Limite * 10000) / 100 : 0;
      a.Excedido = Math.max(0, money(-a.Disponivel));
      a.Utilizado = money(a.Utilizado); a.Pendente = money(a.Pendente);
      a.SomaFontesConfere = true;
    });
    const limit = Math.max(0, amount(b.Limite) || 0), available = limit - used - reserved;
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
    // perna de entrada do aporte (dinheiro só mudou de conta p/ a meta)
    (isEntrada(x) && normalize(x.Categoria) === 'aporte a meta') ||
    isCardMirror(x);
}

// ---------- movimentação interna (dinheiro que só muda de conta própria) ----------
// Caso real (dez/2026): o salário da Naty cai no Bradesco e ela manda pro
// PicPay. Sem detecção, o mesmo dinheiro conta 2x nas entradas (extrato do
// Bradesco + lançamento no PicPay) e 1x a mais nas saídas (PIX ENVIADO).
// A regra só exclui dos TOTAIS quando os DOIS lados casam: saída de uma
// conta própria + entrada em OUTRA conta própria, mesmo valor, datas a
// ±1 dia e indício de trânsito. Valor sem par continua contando como
// receita/despesa real. Os pares CONTINUAM movendo o saldo de cada conta
// (accountBalances/statement não usam esta lista) e visíveis na lista.

/** Nomes/apelidos de titulares a partir das contas e responsáveis do estado. */
function nomesTitulares(state) {
  const nomes = new Set();
  const add = s => normalize(s).split(/\s+/)
    .forEach(t => { if (t.length >= 4) nomes.add(t); });
  (state.Contas || []).forEach(c => { add(c.Nome); add(c.Responsavel); });
  (state.Lancamentos || []).forEach(x => add(x.Responsavel));
  // palavras genéricas que aparecem em qualquer descrição não são nome
  ['familiar', 'saldo', 'conta', 'contas', 'dinheiro', 'para', 'pela', 'pelo',
   'regularizar', 'lancamentos'].forEach(t => nomes.delete(t));
  if (nomes.has('naty')) { nomes.add('natalya'); nomes.add('natalia'); }
  return nomes;
}

/** Indício de trânsito: termo de extrato (PIX ENVIADO/RECEBIDO), "entre
 * contas", marcador nas observações ou nome do titular na descrição. */
function indicioTransito(x, nomes) {
  const texto = normalize([x.Descricao, x.Observacoes].join(' '));
  if (!texto) return false;
  if (/pix (enviado|recebido|transfer)/.test(texto) ||
      texto.includes('entre contas') || texto.includes('transito interno')) return true;
  return texto.split(/\s+/).some(t => nomes.has(t.replace(/[^a-z]/g, '')));
}

/** Detecta os pares de movimentação interna.
 * Retorna { ids:Set<string>, linhas:Set<row>, pares:[{saidaId, entradaId,
 * valor, dataSaida, dataEntrada, contaSaida, contaEntrada}], total }. */
export function detectarMovimentosInternos(state) {
  // caminho rápido: sem entrada/saída em 2+ contas, nenhum par é possível
  const contasMov = new Set();
  for (const x of state.Lancamentos || []) {
    if (isCancelled(x.Status) || !(isEntrada(x) || isSaida(x))) continue;
    const cn = normalize(x.Conta);
    if (cn) contasMov.add(cn);
    if (contasMov.size >= 2) break;
  }
  if (contasMov.size < 2) return { ids: new Set(), linhas: new Set(), pares: [], total: 0 };
  const contas = new Set((state.Contas || []).map(c => normalize(c.Nome)).filter(Boolean));
  const nomes = nomesTitulares(state);
  const dataDe = x => String(x.Data || x.DataEfetivacao || '').slice(0, 10);
  const elegivel = x => !isCancelled(x.Status) && !isCardMirror(x) &&
    !isExcludedLancamento(x) && (isEntrada(x) || isSaida(x)) &&
    contas.has(normalize(x.Conta)) && Math.abs(amount(x.Valor) || 0) > 0 &&
    isValidDateStr(dataDe(x));
  const diaNum = d => Math.round(Date.parse(d + 'T12:00:00Z') / 86400000);
  const saidas = [], entradas = [];
  (state.Lancamentos || []).filter(elegivel).forEach(x => {
    const item = { x, valor: money(Math.abs(amount(x.Valor))), data: dataDe(x),
      dia: diaNum(dataDe(x)), contaN: normalize(x.Conta),
      settled: isSettled(x.Status), hint: indicioTransito(x, nomes) };
    (isSaida(x) ? saidas : entradas).push(item);
  });
  // baldes por valor+status: só compara entrada/saída de mesmo valor
  const baldes = new Map();
  entradas.forEach(e => {
    const k = e.valor + '|' + (e.settled ? '1' : '0');
    if (!baldes.has(k)) baldes.set(k, []);
    baldes.get(k).push(e);
  });
  const usados = new Set(), ids = new Set(), linhas = new Set(), pares = [];
  saidas.sort((a, b) => a.data.localeCompare(b.data) || b.valor - a.valor);
  for (const s of saidas) {
    let melhor = null, melhorDist = 99;
    for (const e of baldes.get(s.valor + '|' + (s.settled ? '1' : '0')) || []) {
      if (usados.has(e) || e.contaN === s.contaN) continue; // outra conta
      if (!s.hint && !e.hint) continue; // precisa indício de trânsito
      const dist = Math.abs(s.dia - e.dia);
      if (dist > 1) continue;
      if (dist < melhorDist) { melhor = e; melhorDist = dist; if (dist === 0) break; }
    }
    if (melhor) {
      usados.add(melhor); linhas.add(s.x); linhas.add(melhor.x);
      if (s.x.ID) ids.add(String(s.x.ID));
      if (melhor.x.ID) ids.add(String(melhor.x.ID));
      pares.push({ saidaId: String(s.x.ID || ''), entradaId: String(melhor.x.ID || ''),
        valor: s.valor, dataSaida: s.data, dataEntrada: melhor.data,
        contaSaida: String(s.x.Conta || ''), contaEntrada: String(melhor.x.Conta || '') });
    }
  }
  return { ids, linhas, pares, total: money(pares.reduce((a, p) => a + p.valor, 0)) };
}

export function summary(state, ym) {
  const tx = state.Lancamentos || [];
  const amt = x => Math.abs(amount(x.Valor) || 0);
  // dinheiro que só mudou de conta própria fica fora dos totais do mês
  const internos = detectarMovimentosInternos(state);
  const realizedMonth = tx.filter(x =>
    isSettled(x.Status) && !isCancelled(x.Status) &&
    String(x.Data || x.DataEfetivacao || '').slice(0, 7) === ym &&
    !isTransferOrExcludedSummary(x) && !internos.linhas.has(x));
  const pendingMonth = tx.filter(x => {
    // pagamento de fatura pendente já entra como fatura no plano/previsão
    if (!isPending(x.Status) || isCancelled(x.Status) || isTransferOrExcludedSummary(x) || x.FaturaID) return false;
    if (internos.linhas.has(x)) return false;
    return String(x.Vencimento || x.Data || x.Competencia || '').slice(0, 7) === ym;
  });
  const sum = (arr, type) => arr.filter(x => tipoNorm(x) === normalize(type))
    .reduce((t, x) => t + amt(x), 0);
  const entradas = sum(realizedMonth, 'Entrada'), saidas = sum(realizedMonth, 'Saída');
  const disponibilidade = accountBalances(state).filter(c => c.Ativa)
    .reduce((a, c) => a + amount(c.SaldoAtual), 0);
  const paresDoMes = internos.pares.filter(p =>
    p.dataSaida.slice(0, 7) === ym || p.dataEntrada.slice(0, 7) === ym);
  return {
    mes: ym, entradas: money(entradas), saidas: money(saidas),
    resultado: money(entradas - saidas),
    disponibilidade: money(disponibilidade),
    aPagar: money(sum(pendingMonth, 'Saída')),
    aReceber: money(sum(pendingMonth, 'Entrada')),
    quantidade: realizedMonth.length,
    quantidadePendentePagar: pendingMonth.filter(x => isSaida(x)).length,
    quantidadePendenteReceber: pendingMonth.filter(x => isEntrada(x)).length,
    // transparência: quanto só trocou de conta no mês (fora dos totais)
    entreContasProprias: money(paresDoMes.reduce((a, p) => a + p.valor, 0)),
    quantidadeEntreContas: paresDoMes.length,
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
    if (normalize(type).includes('transfer')) {
      const tr = transfers.find(t => String(t.ID) === String(x.TransferenciaID));
      if (tr) return normalize(tr.ContaDestino) === normalize(contaNome) ? v
        : normalize(tr.ContaOrigem) === normalize(contaNome) ? -v : 0;
      return 0; // perna legada sem registro: não inventa direção
    }
    return isEntrada(x) ? v : (isSaida(x) ? -v : 0);
  };
  return (state.Contas || []).map(c => {
    const mov = settled.filter(x => normalize(x.Conta) === normalize(c.Nome))
      .reduce((s, x) => s + signed(x, c.Nome), 0);
    return {
      ID: String(c.ID || ''), Nome: String(c.Nome || ''), Tipo: String(c.Tipo || ''),
      SaldoInicial: money(c.SaldoInicial), SaldoAtual: money((amount(c.SaldoInicial) || 0) + mov),
      Ativa: c.Ativa !== false && String(c.Ativa).toLowerCase() !== 'false',
      Responsavel: String(c.Responsavel || '')
    };
  });
}

/** Limite do cartão: DisponivelInicial − Σ ValorParcela + Σ faturas pagas (sem clamp). */
export function cardStates(state, hojeISO) {
  const hoje = hojeISO || localTodayISO();
  return (state.Cartoes || []).map(c => {
    const novas = (state.ComprasCartao || [])
      .filter(x => String(x.CartaoID) === String(c.ID) && !isCancelled(x.Status))
      .reduce((a, x) => a + (amount(x.ValorParcela) || 0), 0);
    // todo pagamento de fatura (total ou parcial) devolve limite
    const pagas = (state.Faturas || [])
      .filter(x => String(x.CartaoID) === String(c.ID) && !isCancelled(x.Status))
      .reduce((a, f) => a + Math.max(faturaPagaValor(state, f),
        normalize(f.Status) === 'paga' ? Math.max(0, amount(f.ValorTotal) || 0) : 0), 0);
    const disponivel = money((amount(c.DisponivelInicial) || 0) - novas + pagas);
    const faturas = (state.Faturas || []).filter(f => String(f.CartaoID) === String(c.ID))
      .slice().sort((a, b) => String(a.Competencia).localeCompare(String(b.Competencia)));
    const proxima = faturas.find(f => normalize(f.Status) !== 'paga' && !isCancelled(f.Status) && faturaRestante(state, f) > 0) || null;
    return {
      ...c, ID: String(c.ID || ''), Nome: String(c.Nome || ''),
      LimiteTotal: money(c.LimiteTotal), DisponivelAtual: disponivel,
      Utilizado: money((amount(c.LimiteTotal) || 0) - disponivel),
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
/** Vencimento da fatura da competência: se o dia de vencimento é <= dia de
 * fechamento, vence no mês SEGUINTE (ex.: fecha 25, vence dia 5 do mês que vem).
 * PicPay (fecha 3, vence 10) continua vencendo no mesmo mês da competência. */
export function vencimentoFatura(competencia, diaFechamento, diaVencimento) {
  const comp = String(competencia || '').slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(comp)) return '';
  const fech = Math.min(31, Math.max(1, parseInt(diaFechamento, 10) || 31));
  const venc = Math.min(31, Math.max(1, parseInt(diaVencimento, 10) || 10));
  const mesVenc = venc <= fech ? addMonths(comp, 1) : comp;
  return mesVenc + '-' + String(Math.min(venc, daysInMonth(mesVenc))).padStart(2, '0');
}
export function competenciaFatura(dataCompraISO, diaFechamento) {
  const d = String(dataCompraISO || '').slice(0, 10);
  if (!isValidDateStr(d)) return '';
  const dia = Number(d.slice(8, 10));
  const fech = Math.min(31, Math.max(1, parseInt(diaFechamento, 10) || 31));
  return dia > fech ? addMonths(d.slice(0, 7), 1) : d.slice(0, 7);
}

export function gastoPorCategoriaMes(state, ym) {
  const map = {};
  const linked = linkedLaunchIds(state.ComprasCartao || []);
  const internos = detectarMovimentosInternos(state);
  const add = (cat, v) => {
    const k = String(cat || 'Outros').trim() || 'Outros';
    map[k] = money((map[k] || 0) + v);
  };
  (state.Lancamentos || []).forEach(x => {
    if (!isSaida(x) || isCancelled(x.Status) || isExcludedLancamento(x) || isCardMirror(x)) return;
    if (internos.linhas.has(x)) return; // só trocou de conta: não é gasto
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

/** Ocorrências de um recorrente entre duas datas.
 * Mensal/anual: dia limitado ao fim do mês. Semanal/quinzenal: ancoradas na
 * DataInicio (mesmo dia da semana / a cada 15 dias), não no dia da consulta.
 * ParcelasRestantes conta a partir da DataInicio (ocorrências passadas já
 * consomem o restante), não a partir da janela consultada. */
export function recurringOccurrences(rec, deISO, ateISO) {
  if (!rec || !isActive(rec.Ativo)) return [];
  const de = String(deISO || '').slice(0, 10), ate = String(ateISO || '').slice(0, 10);
  if (!isValidDateStr(de) || !isValidDateStr(ate) || de > ate) return [];
  const dia = Math.min(31, Math.max(1, parseInt(rec.DiaVencimento || 1, 10) || 1));
  const inicio = String(rec.DataInicio || '').slice(0, 10);
  const fim = String(rec.DataFim || '').slice(0, 10);
  const freq = normalize(rec.Frequencia || 'mensal');
  const restantes = rec.ParcelasRestantes == null || rec.ParcelasRestantes === ''
    ? null : Math.max(0, parseInt(rec.ParcelasRestantes, 10) || 0);
  if (restantes === 0) return [];
  const temInicio = isValidDateStr(inicio), temFim = isValidDateStr(fim);
  const dentro = data => data >= de && data <= ate &&
    (!temInicio || data >= inicio) && (!temFim || data <= fim);
  let todas = []; // desde o início, p/ ParcelasRestantes contar certo
  if (freq.includes('semanal') || freq.includes('quinzenal')) {
    const passo = freq.includes('quinzenal') ? 15 : 7;
    const ancora = temInicio ? inicio : de;
    let data = ancora;
    if (data < de) { // pula direto p/ perto da janela, mantendo a âncora
      const saltos = Math.floor(daysBetween(data, de) / passo);
      data = addDays(data, saltos * passo);
      // ocorrências já passadas consomem ParcelasRestantes
      if (restantes != null) {
        const passadas = Math.max(0, Math.floor(daysBetween(ancora, de) / passo) +
          (addDays(ancora, Math.floor(daysBetween(ancora, de) / passo) * passo) < de ? 1 : 0));
        if (passadas >= restantes) return [];
        todas = Array.from({ length: passadas }, () => null);
      }
      while (data < de) data = addDays(data, passo); // já contada em passadas
    }
    while (data <= ate && todas.length < 400) {
      if ((!temInicio || data >= inicio) && (!temFim || data <= fim)) todas.push(data);
      data = addDays(data, passo);
    }
  } else {
    const passo = freq.includes('anual') ? 12 : 1;
    let ym = temInicio && inicio.slice(0, 7) < de.slice(0, 7) ? inicio.slice(0, 7) : de.slice(0, 7);
    if (passo === 12 && temInicio) ym = inicio.slice(0, 7);
    const ymFim = ate.slice(0, 7);
    let guarda = 0;
    while (ym <= ymFim && guarda++ < 600) {
      const data = ym + '-' + String(Math.min(dia, daysInMonth(ym))).padStart(2, '0');
      if ((!temInicio || data >= inicio) && (!temFim || data <= fim)) todas.push(data);
      ym = addMonths(ym, passo);
    }
  }
  const limitadas = restantes == null ? todas : todas.slice(0, restantes);
  return limitadas.filter(d => d && dentro(d))
    .map(data => ({ data, chave: (freq.includes('semanal') || freq.includes('quinzenal')) ? data : data.slice(0, 7) }));
}

export function faturaPagaValor(state, f) {
  return money((state.Lancamentos || [])
    .filter(x => String(x.FaturaID || '') === String(f.ID) &&
      isSettled(x.Status) && !isCancelled(x.Status))
    .reduce((s, x) => s + Math.abs(amount(x.Valor) || 0), 0));
}
export function faturaRestante(state, f) {
  return money(Math.max(0, amount(f.ValorTotal) - faturaPagaValor(state, f)));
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
  const internosPrev = detectarMovimentosInternos(state);
  (state.Lancamentos || []).forEach(x => {
    if (!isPending(x.Status) || isCancelled(x.Status) || isExcludedLancamento(x) || isCardMirror(x)) return;
    if (internosPrev.linhas.has(x)) return; // pendente entre contas não é conta a pagar/receber
    let venc = String(x.Vencimento || '').slice(0, 10);
    if (!isValidDateStr(venc)) venc = String(x.Data || '').slice(0, 10);
    if (!isValidDateStr(venc)) return;
    // vencidos entram no mês atual (precisam ser pagos), futuros no seu mês
    const data = venc < hoje ? hoje : venc;
    if (data > fim) return;
    eventos.push({ data, vencimentoOriginal: venc, descricao: String(x.Descricao || 'Lançamento'),
      valor: money(Math.abs(amount(x.Valor) || 0)), tipo: String(x.Tipo || 'Saída'), origem: 'registrado' });
  });
  (state.Faturas || []).forEach(f => {
    if (normalize(f.Status) === 'paga' || isCancelled(f.Status)) return;
    const restante = faturaRestante(state, f);
    if (!(restante > 0)) return;
    const venc = String(f.Vencimento || '').slice(0, 10);
    if (!isValidDateStr(venc)) return;
    const data = venc < hoje ? hoje : venc;
    if (data > fim) return;
    const card = (state.Cartoes || []).find(c => String(c.ID) === String(f.CartaoID));
    eventos.push({ data, vencimentoOriginal: venc,
      descricao: 'Fatura ' + (card ? String(card.Nome) : 'Cartão') + ' ' + String(f.Competencia || ''),
      valor: restante, tipo: 'Saída', origem: 'fatura' });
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
    const entradas = money(evs.filter(e => normalize(e.tipo) === 'entrada').reduce((s, e) => s + e.valor, 0));
    const saidas = money(evs.filter(e => normalize(e.tipo) !== 'entrada').reduce((s, e) => s + e.valor, 0));
    const faturas = money(evs.filter(e => e.origem === 'fatura').reduce((s, e) => s + e.valor, 0));
    saldo = money(saldo + entradas - saidas);
    out.push({ mes: ym, entradasPrevistas: entradas, saidasPrevistas: saidas,
      faturas, saldoProjetado: saldo, eventos: evs });
  }
  return out;
}

/** Alertas: orçamento estourado/perto/preditivo, fontes divergentes, vencidos, fatura próxima. */
export function budgetAlerts(state, ym, hojeISO) {
  const hoje = String(hojeISO || localTodayISO()).slice(0, 10);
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
      if (f.Limite > 0 && f.Percentual >= 90) {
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
export function regrasOrdenadas(state) {
  return ((state && state.RegrasCategoria) || [])
    .filter(r => (r.Ativo === undefined || isActive(r.Ativo)) && normalize(r.Padrao || r.Valor))
    .slice().sort((a, b) => {
      const pa = a.Prioridade == null || a.Prioridade === '' ? 9999 : amount(a.Prioridade);
      const pb = b.Prioridade == null || b.Prioridade === '' ? 9999 : amount(b.Prioridade);
      return pa - pb;
    });
}
export function regraCasa(r, descricao, conta) {
  if (r.Conta && conta && normalize(r.Conta) !== normalize(conta)) return false;
  if (r.Conta && !conta) return false; // regra de conta específica não vale p/ qualquer conta
  const desc = normalize(descricao), valor = normalize(r.Padrao || r.Valor);
  if (!valor) return false;
  const op = normalize(r.Operador || 'contem').replace(/\s/g, '');
  return op.includes('naocontem') ? !desc.includes(valor)
    : op.includes('igual') ? desc === valor
    : op.includes('comeca') ? desc.startsWith(valor)
    : desc.includes(valor);
}
export function suggestCategory(descricao, state, conta) {
  const desc = normalize(descricao);
  if (!desc) return null;
  for (const r of regrasOrdenadas(state)) {
    if (regraCasa(r, descricao, conta))
      return { categoria: String(r.Categoria || ''), confianca: 0.95, motivo: 'regra cadastrada' };
  }
  const historico = new Map();
  ((state && state.Lancamentos) || []).forEach(x => {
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
      const existente = ((state && state.Categorias) || []).find(c => normalize(c.Nome) === normalize(cat));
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
  const internosPlano = detectarMovimentosInternos(state);
  (state.Lancamentos || []).forEach(x => {
    if (!isPending(x.Status) || isCancelled(x.Status) || isExcludedLancamento(x) || isCardMirror(x)) return;
    if (internosPlano.linhas.has(x)) return; // saída pra outra conta própria não é conta a pagar
    if (!isSaida(x)) return;
    let venc = String(x.Vencimento || '').slice(0, 10);
    if (!isValidDateStr(venc)) venc = String(x.Data || '').slice(0, 10);
    if (!isValidDateStr(venc) || venc > limite) return;
    itens.push({ descricao: String(x.Descricao || 'Lançamento'), vencimento: venc,
      valor: money(Math.abs(amount(x.Valor) || 0)), origem: 'lancamento',
      conta: String(x.Conta || ''), categoria: String(x.Categoria || ''), id: String(x.ID || '') });
  });
  (state.Faturas || []).forEach(f => {
    if (normalize(f.Status) === 'paga' || isCancelled(f.Status)) return;
    const restante = faturaRestante(state, f);
    if (!(restante > 0)) return;
    const venc = String(f.Vencimento || '').slice(0, 10);
    if (!isValidDateStr(venc) || venc > limite) return;
    const card = (state.Cartoes || []).find(c => String(c.ID) === String(f.CartaoID));
    itens.push({ descricao: 'Fatura ' + (card ? String(card.Nome) : 'Cartão') + ' ' + String(f.Competencia || ''),
      vencimento: venc, valor: restante, origem: 'fatura',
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
  // Aportes lançados (META:<id>, só a perna de saída) são a verdade histórica;
  // ValorAtual pode ser saldo inicial manual. Vale o MAIOR dos dois: assim o
  // 1º aporte na v3 não apaga aportes antigos da v2 (ValorAtual começava 0).
  const somaAportes = state ? money((state.Lancamentos || [])
    .filter(x => isSettled(x.Status) && !isCancelled(x.Status) && isSaida(x) &&
      (String(x.Observacoes || '').includes('META:' + meta.ID) ||
       normalize(x.Categoria) === normalize('Meta: ' + (meta.Nome || ''))))
    .reduce((s, x) => s + Math.abs(amount(x.Valor) || 0), 0)) : 0;
  const atual = Math.max(money(meta.ValorAtual || 0), somaAportes);
  const falta = Math.max(0, money(alvo - atual));
  const dataAlvo = String(meta.DataAlvo || '').slice(0, 10);
  let mesesRestantes = null, aporte = null;
  if (isValidDateStr(dataAlvo)) {
    mesesRestantes = Math.max(0, Math.round(daysBetween(hoje, dataAlvo) / 30.44 * 10) / 10);
    aporte = mesesRestantes > 0 ? money(falta / mesesRestantes) : falta;
  }
  return { atual, alvo, percentual: alvo > 0 ? Math.min(100, Math.round(atual / alvo * 10000) / 100) : 0,
    falta, mesesRestantes, aporteMensalNecessario: aporte };
}

export function validateLancamento(x) {
  x = x || {}; const erros = [];
  if (!isValidDateStr(String(x.Data || '').slice(0, 10))) erros.push('Data inválida.');
  if (!['entrada', 'saida', 'transferencia'].includes(normalize(x.Tipo))) erros.push('Tipo inválido.');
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
  const comp1 = competenciaFatura(dataCompra, diaFechamento) || localTodayISO().slice(0, 7);
  return Array.from({ length: n }, (_, i) => {
    const comp = addMonths(comp1, i);
    return {
      parcelaAtual: i + 1, totalParcelas: n,
      valorParcela: money(base + (i === n - 1 ? resto : 0)),
      competenciaFatura: comp,
      vencimento: vencimentoFatura(comp, diaFechamento, diaVencimento)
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
  const vistas = new Set();
  return (state.OrcamentoFontes || []).filter(a =>
    String(a.OrcamentoID) === String(orcamentoId) &&
    String(a.TipoFonte) === TIPO_FONTE[tipo] && isActive(a.Ativo))
    .filter(a => { // duplicada idêntica conta 1x (ver budgetSummary)
      const k = [a.FonteID, money(a.Limite), normalize(a.NomeFonte)].join('|');
      if (vistas.has(k)) return false;
      vistas.add(k); return true;
    });
}

/** Fonte que o formulário de orçamento edita: a ATIVA (nunca a inativa
 * antiga — era ela que vinha preenchida e gerava a duplicação), com o
 * limite mais recente se houver duplicadas da mesma conta/cartão. */
export function fonteEditavel(state, orcamentoId, tipoFonte) {
  const ativas = (state.OrcamentoFontes || []).filter(a =>
    String(a.OrcamentoID) === String(orcamentoId) &&
    String(a.TipoFonte) === tipoFonte && isActive(a.Ativo));
  if (!ativas.length) return null;
  const fonteId = String(ativas[0].FonteID || '');
  const daMesma = ativas.filter(a => String(a.FonteID || '') === fonteId);
  return daMesma[daMesma.length - 1]; // carga é por created_at: última = mais nova
}

/**
 * Substitui as fontes débito/crédito de um orçamento SEM duplicar
 * (bug 2026-12-16: editar criava fonte nova e preservava a ativa antiga,
 * dobrando o limite a cada edição). Para a conta/cartão escolhidos:
 * atualiza a fonte existente (ou insere se não houver), apaga duplicadas
 * e inativas; fontes ativas de OUTRAS contas/cartões são preservadas.
 * debito/credito: { fonteId, nome, limite } — limite 0 remove a fonte.
 */
export function substituirFontesOrcamento(state, { orcamentoId, debito, credito, idGen } = {}) {
  const gen = idGen || genIdPadrao;
  state.OrcamentoFontes = state.OrcamentoFontes || [];
  const gravacoes = [], remocoes = [];
  for (const [tipoFonte, spec] of [['Conta', debito], ['Cartao', credito]]) {
    if (!spec) continue;
    const limite = money(Math.max(0, amount(spec.limite) || 0));
    if (limite > 0 && !spec.fonteId)
      return { ok: false, erros: ['Selecione a ' + (tipoFonte === 'Conta' ? 'conta' : 'cartão') + ' da fonte.'] };
    const existentes = state.OrcamentoFontes.filter(a =>
      String(a.OrcamentoID) === String(orcamentoId) && String(a.TipoFonte) === tipoFonte);
    const alvo = existentes.filter(a => String(a.FonteID || '') === String(spec.fonteId || ''));
    const manter = limite > 0
      ? (alvo.filter(a => isActive(a.Ativo)).pop() || alvo[alvo.length - 1] || null) : null;
    if (limite > 0) {
      if (manter) {
        manter.Limite = limite; manter.Ativo = true;
        if (spec.nome) manter.NomeFonte = spec.nome;
        gravacoes.push({ colecao: 'OrcamentoFontes', op: 'update', item: manter });
      } else {
        const nova = { ID: gen(), OrcamentoID: orcamentoId, TipoFonte: tipoFonte,
          FonteID: spec.fonteId, NomeFonte: spec.nome || '', Limite: limite, Ativo: true };
        state.OrcamentoFontes.push(nova);
        gravacoes.push({ colecao: 'OrcamentoFontes', op: 'insert', item: nova });
      }
    }
    existentes.forEach(a => {
      if (a === manter) return;
      // apaga duplicadas da fonte escolhida e qualquer inativa do tipo;
      // preserva ativa de outra conta/cartão
      if (alvo.includes(a) || !isActive(a.Ativo)) remocoes.push(a);
    });
  }
  if (remocoes.length) {
    const ids = new Set(remocoes.map(a => String(a.ID)));
    state.OrcamentoFontes = state.OrcamentoFontes.filter(a => !ids.has(String(a.ID)));
  }
  // gravações antes das remoções: se algo falhar no meio, sobra duplicada
  // (visível e corrigível), nunca orçamento sem fonte.
  return { ok: true, erros: [], alteracoes: [...gravacoes,
    ...remocoes.map(a => ({ colecao: 'OrcamentoFontes', op: 'delete', item: a }))] };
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
  const valorBruto = amount(opts.valor);
  const valor = money(Math.abs(valorBruto) || 0);
  if (isFinite(valorBruto) && valorBruto < 0) erros.push('O valor a transferir não pode ser negativo.');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) erros.push('Selecione um mês válido.');
  if (!(valor > 0)) erros.push('O valor a transferir deve ser maior que zero.');
  const origem = acharOrcamento(state, mes, opts.deId, opts.deCategoria);
  if (!origem) erros.push('Não há orçamento de origem neste mês.');
  let destino = acharOrcamento(state, mes, opts.paraId, opts.paraCategoria);
  const novaCategoria = String(opts.novaCategoria || '').trim();
  if (!destino && novaCategoria && acharOrcamento(state, mes, null, novaCategoria))
    erros.push('Já existe orçamento de ' + novaCategoria + ' neste mês: escolha ele como destino.');
  const mesmo = origem && destino && String(origem.ID) === String(destino.ID);
  if (!destino && !novaCategoria) erros.push('Informe o orçamento de destino.');
  if (!destino && novaCategoria && tipo !== paraTipo)
    erros.push('Para categoria nova, transfira no mesmo tipo (débito→débito ou crédito→crédito).');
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
  // Tira primeiro das fontes com DISPONÍVEL (não da maior): tirar da maior
  // já usada deixava aquela fonte estourada mesmo com sobra na outra.
  const resumoOrigem = budgetSummary(state, prev.mes).find(b => String(b.ID) === String(origem.ID));
  const fontesOrigem = fontesDoTipo(state, origem.ID, prev.tipo);
  const dispPorFonte = new Map();
  if (resumoOrigem) {
    const resumoTipo = resumoOrigem.Fontes.filter(f => f.TipoFonte === TIPO_FONTE[prev.tipo]);
    fontesOrigem.forEach((f, i) => dispPorFonte.set(f, Math.max(0, amount(resumoTipo[i]?.Disponivel))));
  }
  fontesOrigem.slice()
    .sort((a, b) => (dispPorFonte.get(b) || 0) - (dispPorFonte.get(a) || 0))
    .forEach(f => {
      if (restante <= 0) return;
      const teto = dispPorFonte.has(f) ? dispPorFonte.get(f) : Math.max(0, amount(f.Limite));
      const tira = Math.min(restante, teto, Math.max(0, amount(f.Limite)));
      if (tira > 0) { f.Limite = money(amount(f.Limite) - tira); restante = money(restante - tira);
        alteracoes.push({ colecao: 'OrcamentoFontes', op: 'update', item: f }); }
    });
  if (restante > 0.009) return { ok: false, erros: ['Não consegui distribuir a transferência entre as fontes da origem.'] };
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
  state = state || {};
  const v = money(Math.abs(amount(valor) || 0));
  const erros = [];
  if (amount(valor) < 0) erros.push('Valor não pode ser negativo.');
  if (!contaOrigem || !contaDestino) erros.push('Informe as contas de origem e destino.');
  if (contaOrigem && contaDestino && normalize(contaOrigem) === normalize(contaDestino)) erros.push('As contas precisam ser diferentes.');
  if ((state.Contas || []).length) {
    const existe = nome => state.Contas.some(c => normalize(c.Nome) === normalize(nome));
    if (contaOrigem && !existe(contaOrigem)) erros.push('Conta de origem não encontrada.');
    if (contaDestino && !existe(contaDestino)) erros.push('Conta de destino não encontrada.');
  }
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
    Responsavel: tr.Responsavel, ParcelaAtual: 1, TotalParcelas: 1 });
  const saida = perna(contaOrigem, 'Saída'), entrada = perna(contaDestino, 'Entrada');
  tr.LancamentoOrigemID = saida.ID; tr.LancamentoDestinoID = entrada.ID;
  (state.Transferencias = state.Transferencias || []).push(tr);
  (state.Lancamentos = state.Lancamentos || []).push(saida, entrada);
  return { ok: true, erros: [], transferencia: tr, alteracoes: [
    { colecao: 'Transferencias', op: 'insert', item: tr },
    { colecao: 'Lancamentos', op: 'insert', item: saida },
    { colecao: 'Lancamentos', op: 'insert', item: entrada }] };
}
export function settleLancamento(state, id, dataISO) {
  const l = ((state && state.Lancamentos) || []).find(x => String(x.ID) === String(id));
  if (!l) return { ok: false, erros: ['Lançamento não encontrado.'] };
  if (l.TransferenciaID) return { ok: false, erros: ['Este lançamento é perna de uma transferência: ela já nasce baixada.'] };
  if (l.FaturaID) return { ok: false, erros: ['Este é pagamento de fatura: use Pagar/Estornar na tela Cartões.'] };
  if (isCancelled(l.Status)) return { ok: false, erros: ['Lançamento cancelado não pode ser baixado.'] };
  if (isSettled(l.Status)) return { ok: false, erros: ['Este lançamento já está baixado.'] };
  const data = String(dataISO || l.Data || '').slice(0, 10);
  if (!isValidDateStr(data)) return { ok: false, erros: ['Data da baixa inválida.'] };
  l.Status = isEntrada(l) ? 'Recebido' : 'Pago';
  l.DataEfetivacao = data;
  return { ok: true, erros: [], alteracoes: [{ colecao: 'Lancamentos', op: 'update', item: l }] };
}
export function unsettleLancamento(state, id) {
  const l = ((state && state.Lancamentos) || []).find(x => String(x.ID) === String(id));
  if (!l) return { ok: false, erros: ['Lançamento não encontrado.'] };
  if (l.FaturaID) return { ok: false, erros: ['Este é pagamento de fatura: use Estornar na tela Cartões.'] };
  if (l.TransferenciaID) return { ok: false, erros: ['Este lançamento é perna de uma transferência: desfazer uma perna só quebraria os saldos. Exclua a transferência inteira se precisar.'] };
  if (!isSettled(l.Status)) return { ok: false, erros: ['Este lançamento não está baixado.'] };
  l.Status = 'Pendente'; l.DataEfetivacao = null;
  return { ok: true, erros: [], alteracoes: [{ colecao: 'Lancamentos', op: 'update', item: l }] };
}
export function payInvoice(state, { faturaId, valor, data, conta, responsavel, idGen } = {}) {
  const f = (state.Faturas || []).find(x => String(x.ID) === String(faturaId));
  if (!f) return { ok: false, erros: ['Fatura não encontrada.'] };
  if (normalize(f.Status) === 'paga') return { ok: false, erros: ['Fatura já está paga.'] };
  if (isCancelled(f.Status)) return { ok: false, erros: ['Fatura cancelada não pode ser paga.'] };
  const total = money(f.ValorTotal);
  const restante = faturaRestante(state, f);
  if (!(restante > 0)) return { ok: false, erros: ['Fatura sem valor restante a pagar.'] };
  if (amount(valor) < 0) return { ok: false, erros: ['Valor não pode ser negativo.'] };
  const v = valor == null || valor === '' ? restante : money(Math.abs(amount(valor) || 0));
  if (!(v > 0)) return { ok: false, erros: ['Informe um valor maior que zero.'] };
  if (v > restante + 0.009) return { ok: false, erros: ['Valor maior que o restante da fatura (' +
    restante.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) + ').'] };
  if (!isValidDateStr(String(data || '').slice(0, 10))) return { ok: false, erros: ['Data do pagamento inválida.'] };
  const contaPag = conta || f.ContaPagamento || '';
  if (!contaPag) return { ok: false, erros: ['Selecione a conta de onde sai o pagamento da fatura.'] };
  if ((state.Contas || []).length && !state.Contas.some(c => normalize(c.Nome) === normalize(contaPag)))
    return { ok: false, erros: ['Conta de pagamento não encontrada.'] };
  const gen = idGen || (() => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  const card = (state.Cartoes || []).find(c => String(c.ID) === String(f.CartaoID));
  const lanc = { ID: gen(), Data: data, Tipo: 'Saída',
    Descricao: 'Pagamento fatura ' + (card ? card.Nome : 'cartão') + ' ' + f.Competencia +
      (v < restante ? ' (parcial)' : ''),
    Categoria: 'Pagamento de fatura de cartão', Conta: contaPag,
    FormaPagamento: 'Débito', Valor: v, Status: 'Pago', DataEfetivacao: data,
    FaturaID: f.ID, Responsavel: responsavel || 'Familiar', ParcelaAtual: 1, TotalParcelas: 1 };
  (state.Lancamentos = state.Lancamentos || []).push(lanc);
  const alteracoes = [{ colecao: 'Lancamentos', op: 'insert', item: lanc }];
  // ValorTotal NÃO diminui no parcial: o restante é total − pagamentos
  // (faturaRestante). Assim o limite do cartão volta a cada pagamento.
  if (v >= restante - 0.009) {
    f.Status = 'Paga'; f.DataPagamento = data; f.ContaPagamento = lanc.Conta;
  } else {
    f.Status = 'Parcial'; f.ContaPagamento = lanc.Conta;
  }
  alteracoes.push({ colecao: 'Faturas', op: 'update', item: f });
  return { ok: true, erros: [], parcial: v < restante, alteracoes };
}
export function reverseInvoicePayment(state, faturaId) {
  const f = (state.Faturas || []).find(x => String(x.ID) === String(faturaId));
  if (!f) return { ok: false, erros: ['Fatura não encontrada.'] };
  const pagos = (state.Lancamentos || []).filter(l => String(l.FaturaID || '') === String(f.ID) &&
    isSettled(l.Status) && !isCancelled(l.Status));
  if (!pagos.length && normalize(f.Status) !== 'paga')
    return { ok: false, erros: ['Esta fatura não tem pagamento para estornar.'] };
  const soma = money(pagos.reduce((s, l) => s + Math.abs(amount(l.Valor) || 0), 0));
  const alteracoes = [];
  pagos.forEach(l => { l.Status = 'Cancelado';
    alteracoes.push({ colecao: 'Lancamentos', op: 'update', item: l }); });
  f.Status = 'Aberta'; f.DataPagamento = null;
  alteracoes.push({ colecao: 'Faturas', op: 'update', item: f });
  return { ok: true, erros: [], estornado: soma, alteracoes };
}
const genIdPadrao = () => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/** Soma das parcelas (não canceladas) de um cartão numa competência. */
export function somaParcelasCompetencia(state, cartaoId, competencia) {
  const comp = String(competencia || '').slice(0, 7);
  return money((state.ComprasCartao || [])
    .filter(x => String(x.CartaoID) === String(cartaoId) &&
      String(x.CompetenciaFatura || '').slice(0, 7) === comp && !isCancelled(x.Status))
    .reduce((sum, x) => sum + Math.abs(amount(x.ValorParcela) || 0), 0));
}

/**
 * Reconstrói as faturas das competências afetadas a partir das compras
 * (paridade rebuildInvoices_ da v2): ValorTotal = soma das parcelas +
 * AjusteManual. Fatura Paga: com preservarPaga (edição/exclusão de compra)
 * o total pago NÃO muda e o AjusteManual absorve a diferença (avisa via
 * faturaPagaAfetada); sem preservar (compra nova) ela reabre como Parcial.
 * Fatura sem compras e sem pagamento é removida; paga/parcial é preservada.
 * Fatura Cancelada com compras novas reabre (não some com a compra dentro).
 */
export function ajustarFaturas(state, cartaoId, competencias, { idGen, preservarPaga = false } = {}) {
  const gen = idGen || genIdPadrao;
  const card = (state.Cartoes || []).find(c => String(c.ID) === String(cartaoId));
  const alteracoes = [];
  let faturaPagaAfetada = false;
  state.Faturas = state.Faturas || [];
  [...new Set((competencias || []).map(c => String(c || '').slice(0, 7)).filter(Boolean))].forEach(comp => {
    const soma = somaParcelasCompetencia(state, cartaoId, comp);
    let f = state.Faturas.find(x => String(x.CartaoID) === String(cartaoId) &&
      String(x.Competencia || '').slice(0, 7) === comp);
    if (!f) {
      if (!(soma > 0)) return;
      f = { ID: gen(), CartaoID: String(cartaoId), Competencia: comp, ValorTotal: soma,
        Vencimento: vencimentoFatura(comp, card?.DiaFechamento, card?.DiaVencimento),
        Status: 'Aberta', ContaPagamento: card?.ContaPagamento || '', AjusteManual: 0 };
      state.Faturas.push(f);
      alteracoes.push({ colecao: 'Faturas', op: 'insert', item: f });
      return;
    }
    const pago = faturaPagaValor(state, f);
    const eraPaga = normalize(f.Status) === 'paga';
    if (eraPaga) faturaPagaAfetada = true;
    if (!(soma > 0) && !eraPaga && !(pago > 0) && !amount(f.AjusteManual)) {
      state.Faturas = state.Faturas.filter(x => x !== f);
      alteracoes.push({ colecao: 'Faturas', op: 'delete', item: f });
      return;
    }
    if (eraPaga && preservarPaga) {
      f.AjusteManual = money(amount(f.ValorTotal) - soma); // total pago preservado
    } else {
      f.ValorTotal = money(soma + (amount(f.AjusteManual) || 0));
      if (isCancelled(f.Status)) f.Status = 'Aberta';
      if (eraPaga && faturaRestante(state, f) > 0) { f.Status = 'Parcial'; f.DataPagamento = null; }
      else if (!eraPaga && pago > 0 && faturaRestante(state, f) <= 0 && f.ValorTotal > 0) f.Status = 'Paga';
      else if (normalize(f.Status) === 'parcial' && !(pago > 0)) f.Status = 'Aberta';
    }
    if (!f.Vencimento && card) f.Vencimento = vencimentoFatura(comp, card.DiaFechamento, card.DiaVencimento);
    alteracoes.push({ colecao: 'Faturas', op: 'update', item: f });
  });
  return { alteracoes, faturaPagaAfetada };
}

/** Reconstrói TODAS as faturas de um cartão (botão na tela Cartões). */
export function rebuildFaturasCartao(state, cartaoId, { idGen } = {}) {
  const comps = new Set([
    ...(state.ComprasCartao || []).filter(x => String(x.CartaoID) === String(cartaoId))
      .map(x => String(x.CompetenciaFatura || '').slice(0, 7)),
    ...(state.Faturas || []).filter(f => String(f.CartaoID) === String(cartaoId))
      .map(f => String(f.Competencia || '').slice(0, 7))]);
  const r = ajustarFaturas(state, cartaoId, [...comps], { idGen, preservarPaga: true });
  return { ok: true, erros: [], ...r };
}

export function buildCardPurchase(state, { cartaoId, descricao, categoria, dataCompra, valorTotal,
    totalParcelas, responsavel, estabelecimento, chaveBase, idGen } = {}) {
  const card = (state.Cartoes || []).find(c => String(c.ID) === String(cartaoId));
  if (!card) return { ok: false, erros: ['Selecione o cartão.'] };
  if (card.Ativo !== undefined && !isActive(card.Ativo))
    return { ok: false, erros: ['O cartão selecionado está inativo.'] };
  if (!String(descricao || '').trim()) return { ok: false, erros: ['Informe a descrição da compra.'] };
  if (amount(valorTotal) < 0) return { ok: false, erros: ['Valor não pode ser negativo.'] };
  const total = money(Math.abs(amount(valorTotal) || 0));
  if (!(total > 0)) return { ok: false, erros: ['Valor deve ser maior que zero.'] };
  const nParcelas = parseInt(totalParcelas || 1, 10) || 1;
  if (nParcelas < 1 || nParcelas > 48)
    return { ok: false, erros: ['O total de parcelas deve estar entre 1 e 48.'] };
  if (!isValidDateStr(String(dataCompra || '').slice(0, 10))) return { ok: false, erros: ['Data da compra inválida.'] };
  const gen = idGen || genIdPadrao;
  const chave = chaveBase || gen();
  const rows = installmentSchedule({ dataCompra, valorTotal: total, totalParcelas: nParcelas,
    diaFechamento: card.DiaFechamento, diaVencimento: card.DiaVencimento }).map(p => ({
    ID: gen(), CartaoID: card.ID, Data: dataCompra, DataCompra: dataCompra,
    Descricao: String(descricao).trim(), Estabelecimento: estabelecimento || '',
    Categoria: categoria || '',
    Valor: p.valorParcela, ValorTotal: total, ValorParcela: p.valorParcela,
    ParcelaAtual: p.parcelaAtual, TotalParcelas: p.totalParcelas,
    CompetenciaFatura: p.competenciaFatura, Status: 'Aberta',
    ChaveImportacao: chave + '|parcela-' + p.parcelaAtual,
    Responsavel: responsavel || 'Familiar' }));
  rows.forEach(r => (state.ComprasCartao = state.ComprasCartao || []).push(r));
  const alteracoes = rows.map(r => ({ colecao: 'ComprasCartao', op: 'insert', item: r }));
  const aj = ajustarFaturas(state, card.ID, rows.map(r => r.CompetenciaFatura), { idGen: gen });
  alteracoes.push(...aj.alteracoes);
  return { ok: true, erros: [], compras: rows, alteracoes };
}

/** Linhas da MESMA compra (cadeia de parcelas) de uma linha qualquer. */
export function cadeiaCompra(state, compraId) {
  const compra = (state.ComprasCartao || []).find(x => String(x.ID) === String(compraId));
  if (!compra) return [];
  const chave = compraChave(compra);
  return (state.ComprasCartao || [])
    .filter(x => String(x.CartaoID) === String(compra.CartaoID) && compraChave(x) === chave)
    .slice().sort((a, b) => (parseInt(a.ParcelaAtual || 1, 10) || 1) - (parseInt(b.ParcelaAtual || 1, 10) || 1));
}

/**
 * Edita a compra INTEIRA (paridade editarCompraCartao_ da v2): vale p/ todas
 * as parcelas, recalcula ValorParcela/competências, cria/remove parcelas se
 * o total de parcelas mudou e reconstrói as faturas afetadas. Antes a v3
 * editava uma linha só e a fatura ficava com o valor antigo.
 */
export function editarCompraCartao(state, compraId, dados = {}, { idGen } = {}) {
  const gen = idGen || genIdPadrao;
  const cadeia = cadeiaCompra(state, compraId);
  if (!cadeia.length) return { ok: false, erros: ['Compra não encontrada.'] };
  const rep = cadeia[0];
  const cartaoId = dados.cartaoId || rep.CartaoID;
  const card = (state.Cartoes || []).find(c => String(c.ID) === String(cartaoId));
  if (!card) return { ok: false, erros: ['Cartão da compra não encontrado.'] };
  const descricao = String(dados.descricao ?? rep.Descricao ?? '').trim()
    .replace(/\s*\(\d+\s*\/\s*\d+\)\s*$/, '');
  if (!descricao) return { ok: false, erros: ['Informe a descrição da compra.'] };
  const categoria = dados.categoria ?? rep.Categoria ?? '';
  const dataCompra = String(dados.dataCompra ?? rep.DataCompra ?? rep.Data ?? '').slice(0, 10);
  if (!isValidDateStr(dataCompra)) return { ok: false, erros: ['Data da compra inválida.'] };
  if (amount(dados.valorTotal ?? rep.ValorTotal) < 0)
    return { ok: false, erros: ['Valor não pode ser negativo.'] };
  const valorTotal = money(Math.abs(amount(dados.valorTotal ?? rep.ValorTotal) || 0));
  if (!(valorTotal > 0)) return { ok: false, erros: ['Informe um valor total maior que zero.'] };
  const totalParcelas = parseInt(dados.totalParcelas ?? rep.TotalParcelas ?? 1, 10) || 1;
  if (totalParcelas < 1 || totalParcelas > 48)
    return { ok: false, erros: ['O total de parcelas deve estar entre 1 e 48.'] };
  const status = dados.status ?? rep.Status ?? 'Aberta';
  const competenciasAntes = cadeia.map(x => String(x.CompetenciaFatura || '').slice(0, 7));
  const cartaoAntes = rep.CartaoID;
  const schedule = installmentSchedule({ dataCompra, valorTotal, totalParcelas,
    diaFechamento: card.DiaFechamento, diaVencimento: card.DiaVencimento });
  const baseChave = String(rep.ChaveImportacao || '').replace(/\|parcela-\d+$/i, '');
  const alteracoes = [];
  const porParcela = new Map(cadeia.map(x => [parseInt(x.ParcelaAtual || 1, 10) || 1, x]));
  schedule.forEach(p => {
    let row = porParcela.get(p.parcelaAtual);
    const campos = { CartaoID: card.ID, Data: dataCompra, DataCompra: dataCompra,
      Descricao: descricao, Estabelecimento: dados.estabelecimento ?? rep.Estabelecimento ?? '',
      Categoria: categoria, Valor: p.valorParcela, ValorTotal: valorTotal,
      ValorParcela: p.valorParcela, ParcelaAtual: p.parcelaAtual,
      TotalParcelas: totalParcelas, CompetenciaFatura: p.competenciaFatura,
      Status: status, Responsavel: dados.responsavel ?? rep.Responsavel ?? 'Familiar' };
    if (row) { Object.assign(row, campos);
      alteracoes.push({ colecao: 'ComprasCartao', op: 'update', item: row }); }
    else {
      row = { ID: gen(), ...campos,
        ChaveImportacao: (baseChave || gen()) + '|parcela-' + p.parcelaAtual };
      state.ComprasCartao.push(row);
      alteracoes.push({ colecao: 'ComprasCartao', op: 'insert', item: row });
    }
  });
  cadeia.filter(x => (parseInt(x.ParcelaAtual || 1, 10) || 1) > totalParcelas).forEach(x => {
    state.ComprasCartao = state.ComprasCartao.filter(y => y !== x);
    alteracoes.push({ colecao: 'ComprasCartao', op: 'delete', item: x });
  });
  const comps = [...competenciasAntes, ...schedule.map(p => p.competenciaFatura)];
  let faturaPagaAfetada = false;
  if (String(cartaoAntes) !== String(card.ID)) {
    const ajAntes = ajustarFaturas(state, cartaoAntes, competenciasAntes, { idGen: gen, preservarPaga: true });
    alteracoes.push(...ajAntes.alteracoes); faturaPagaAfetada ||= ajAntes.faturaPagaAfetada;
  }
  const aj = ajustarFaturas(state, card.ID, comps, { idGen: gen, preservarPaga: true });
  alteracoes.push(...aj.alteracoes); faturaPagaAfetada ||= aj.faturaPagaAfetada;
  return { ok: true, erros: [], alteracoes, faturaPagaAfetada,
    parcelas: totalParcelas };
}

/** Exclui a compra inteira (todas as parcelas) e reconstrói as faturas. */
export function excluirCompraCartao(state, compraId, { idGen } = {}) {
  const gen = idGen || genIdPadrao;
  const cadeia = cadeiaCompra(state, compraId);
  if (!cadeia.length) return { ok: false, erros: ['Compra não encontrada.'] };
  const cartaoId = cadeia[0].CartaoID;
  const comps = cadeia.map(x => String(x.CompetenciaFatura || '').slice(0, 7));
  const ids = new Set(cadeia.map(x => String(x.ID)));
  state.ComprasCartao = state.ComprasCartao.filter(x => !ids.has(String(x.ID)));
  const alteracoes = cadeia.map(x => ({ colecao: 'ComprasCartao', op: 'delete', item: x }));
  const aj = ajustarFaturas(state, cartaoId, comps, { idGen: gen, preservarPaga: true });
  alteracoes.push(...aj.alteracoes);
  return { ok: true, erros: [], alteracoes, faturaPagaAfetada: aj.faturaPagaAfetada,
    parcelas: cadeia.length };
}

/**
 * Lançamento de crédito <-> compra no cartão (paridade v2
 * handleCardPurchaseForLaunch_): lançamento Saída com forma crédito +
 * CartaoID gera/atualiza a cadeia vinculada (chave launch|<id>); tirar o
 * crédito/cartão apaga a cadeia. Sem isto o gasto sumia do orçamento
 * (espelho excluído, nenhuma compra) ou saía do saldo na hora.
 */
export function syncCompraDoLancamento(state, lanc, { idGen } = {}) {
  const gen = idGen || genIdPadrao;
  const vinculadas = (state.ComprasCartao || []).filter(p =>
    String(p.ChaveImportacao || '').toLowerCase().startsWith('launch|' + String(lanc.ID).toLowerCase()));
  const ehCredito = isSaida(lanc) && normalize(lanc.FormaPagamento).startsWith('credito') && !!lanc.CartaoID;
  const alteracoes = [];
  let faturaPagaAfetada = false;
  if (!ehCredito) {
    if (vinculadas.length) {
      const r = excluirCompraCartao(state, vinculadas[0].ID, { idGen: gen });
      alteracoes.push(...r.alteracoes); faturaPagaAfetada = r.faturaPagaAfetada;
    }
    return { ok: true, erros: [], alteracoes, faturaPagaAfetada };
  }
  const dados = { cartaoId: lanc.CartaoID, descricao: lanc.Descricao,
    categoria: lanc.Categoria, dataCompra: String(lanc.Data || '').slice(0, 10),
    valorTotal: lanc.Valor, totalParcelas: lanc.TotalParcelas || 1,
    responsavel: lanc.Responsavel };
  if (vinculadas.length) {
    const r = editarCompraCartao(state, vinculadas[0].ID, dados, { idGen: gen });
    if (!r.ok) return r;
    alteracoes.push(...r.alteracoes); faturaPagaAfetada = r.faturaPagaAfetada;
  } else {
    const r = buildCardPurchase(state, { ...dados, chaveBase: 'launch|' + lanc.ID, idGen: gen });
    if (!r.ok) return r;
    alteracoes.push(...r.alteracoes);
  }
  return { ok: true, erros: [], alteracoes, faturaPagaAfetada };
}
export function comprasDoLancamento(state, lancId) {
  return (state.ComprasCartao || []).filter(p =>
    String(p.ChaveImportacao || '').toLowerCase().startsWith('launch|' + String(lancId).toLowerCase()));
}

export function statement(state, contaNome) {
  const conta = (state.Contas || []).find(c => normalize(c.Nome) === normalize(contaNome));
  const transfers = state.Transferencias || [];
  // pares entre contas próprias ganham selo, mas MOVEM o saldo normalmente
  const internos = detectarMovimentosInternos(state);
  // Igual à v2: a data do extrato é a da efetivação (baixa), com a data do
  // lançamento como reserva; transferência conta pela direção na conta
  // (destino entra, origem sai) e espelho de cartão fica fora.
  const dataExtrato = x => String(x.DataEfetivacao || x.Data || '').slice(0, 10);
  let saldo = money(conta ? conta.SaldoInicial : 0);
  const movs = (state.Lancamentos || [])
    .filter(x => normalize(x.Conta) === normalize(contaNome) && isSettled(x.Status) &&
      !isCancelled(x.Status) && !isCardMirror(x))
    .slice().sort((a, b) => dataExtrato(a).localeCompare(dataExtrato(b)));
  const linhas = movs.map(x => {
    const v = Math.abs(amount(x.Valor) || 0), tipo = String(x.Tipo || '');
    let sinal, direcao = '';
    if (normalize(tipo).includes('transfer')) {
      const tr = transfers.find(t => String(t.ID) === String(x.TransferenciaID));
      if (tr) { direcao = normalize(tr.ContaDestino) === normalize(contaNome) ? 'in'
          : normalize(tr.ContaOrigem) === normalize(contaNome) ? 'out' : '';
        sinal = direcao === 'in' ? v : direcao === 'out' ? -v : 0; }
      else { direcao = ''; sinal = 0; }
    } else sinal = isEntrada(x) ? v : (isSaida(x) ? -v : 0);
    saldo = money(saldo + sinal);
    return { ID: x.ID, Data: dataExtrato(x), DataLancamento: x.Data,
      Descricao: x.Descricao, Categoria: x.Categoria, Tipo: x.Tipo,
      FormaPagamento: x.FormaPagamento, Status: x.Status,
      TransferenciaID: x.TransferenciaID || '', FaturaID: x.FaturaID || '',
      DirecaoTransferencia: direcao, Interno: internos.linhas.has(x),
      Valor: money(sinal), SaldoApos: saldo };
  });
  return { conta: contaNome, saldoInicial: money(conta ? conta.SaldoInicial : 0),
    saldoAtual: saldo, linhas };
}
export function generateRecurring(state, { deISO, ateISO, idGen } = {}) {
  const gen = idGen || (() => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  const existe = new Set();
  (state.Lancamentos || []).forEach(l => {
    const d = String(l.Vencimento || l.Data || '').slice(0, 10);
    existe.add(normalize(l.Descricao) + '|' + d.slice(0, 7));
    existe.add(normalize(l.Descricao) + '|' + d);
  });
  const marcadores = new Set((state.Lancamentos || []).map(l => {
    const m = String(l.Observacoes || '').match(/RECORRENTE:[^\s|]+/);
    return m ? m[0] : null;
  }).filter(Boolean));
  const criados = [];
  (state.Recorrentes || []).forEach(r => {
    recurringOccurrences(r, deISO, ateISO).forEach(oc => {
      const chave = normalize(r.Descricao) + '|' + oc.chave;
      const marcador = 'RECORRENTE:' + r.ID + ':' + oc.chave;
      if (existe.has(chave) || marcadores.has(marcador)) return;
      existe.add(chave); marcadores.add(marcador);
      const l = { ID: gen(), Data: oc.data, Tipo: r.Tipo || 'Saída', Descricao: r.Descricao,
        Categoria: r.Categoria || '', Conta: r.Conta || '', FormaPagamento: r.FormaPagamento || '',
        Valor: money(Math.abs(amount(r.Valor) || 0)), Status: 'Pendente', Vencimento: oc.data,
        Observacoes: marcador,
        Responsavel: r.Responsavel || 'Familiar', ParcelaAtual: 1, TotalParcelas: 1 };
      (state.Lancamentos = state.Lancamentos || []).push(l); criados.push(l);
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
  if (meta.Ativo !== undefined && !isActive(meta.Ativo))
    return { ok: false, erros: ['Esta meta está inativa.'] };
  if (meta.Pausada === true || normalize(meta.Pausada) === 'true')
    return { ok: false, erros: ['Esta meta está pausada. Retome-a antes de aportar.'] };
  if (amount(valor) < 0) return { ok: false, erros: ['Valor não pode ser negativo.'] };
  const v = money(Math.abs(amount(valor) || 0));
  if (!(v > 0)) return { ok: false, erros: ['Informe um valor de aporte maior que zero.'] };
  if (!isValidDateStr(String(data || '').slice(0, 10))) return { ok: false, erros: ['Data do aporte inválida.'] };
  const gen = idGen || (() => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  const atualAntes = goalProgress(meta, state).atual; // antes do lançamento novo
  const lanc = { ID: gen(), Data: data, Tipo: 'Saída', Descricao: 'Aporte à meta ' + (meta.Nome || ''),
    Categoria: 'Aporte a meta', Conta: conta || meta.Conta || '', FormaPagamento: 'Transferência',
    Valor: v, Status: 'Pago', DataEfetivacao: data, Observacoes: 'META:' + meta.ID,
    Responsavel: responsavel || 'Familiar', ParcelaAtual: 1, TotalParcelas: 1 };
  (state.Lancamentos = state.Lancamentos || []).push(lanc);
  const alteracoes = [{ colecao: 'Lancamentos', op: 'insert', item: lanc }];
  // perna de entrada na conta da meta: o dinheiro não some do patrimônio
  if (meta.Conta && normalize(meta.Conta) !== normalize(lanc.Conta)) {
    const entrada = { ...lanc, ID: gen(), Tipo: 'Entrada', Conta: meta.Conta,
      Descricao: 'Aporte recebido — meta ' + (meta.Nome || '') };
    state.Lancamentos.push(entrada);
    alteracoes.push({ colecao: 'Lancamentos', op: 'insert', item: entrada });
  }
  meta.ValorAtual = money(atualAntes + v); // inclui aportes legados
  alteracoes.push({ colecao: 'Metas', op: 'update', item: meta });
  return { ok: true, erros: [], alteracoes };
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
  const fontesVistas = new Map();
  (state.OrcamentoFontes || []).filter(a => isActive(a.Ativo)).forEach(a => {
    const k = [a.OrcamentoID, a.TipoFonte, a.FonteID].join('|');
    if (fontesVistas.has(k)) problemas.push('Fonte de orçamento duplicada: ' +
      (a.NomeFonte || a.TipoFonte) + ' aparece mais de uma vez ativa no mesmo orçamento. ' +
      'Edite o orçamento e salve para limpar, ou rode o SQL de limpeza.');
    fontesVistas.set(k, true);
  });
  const vistos = new Map();
  (state.Lancamentos || []).forEach(l => {
    if (l.TransferenciaID || normalize(l.Tipo).includes('transfer')) return;
    const k = String(l.Data).slice(0, 10) + '|' + normalize(l.Descricao) + '|' + money(l.Valor) +
      '|' + normalize(l.Tipo) + '|' + normalize(l.Conta);
    if (isCancelled(l.Status)) return;
    if (vistos.has(k)) problemas.push('Possível lançamento duplicado: ' +
      l.Descricao + ' em ' + String(l.Data).slice(0, 10) + ' (R$ ' + money(l.Valor) + ').');
    vistos.set(k, true);
  });
  accountBalances(state).filter(c => c.Ativa && c.SaldoAtual < 0)
    .forEach(c => problemas.push('Conta ' + c.Nome + ' com saldo negativo (R$ ' + c.SaldoAtual + ').'));
  (state.Faturas || []).filter(f => normalize(f.Status) !== 'paga' && !isCancelled(f.Status) &&
      isValidDateStr(String(f.Vencimento || '').slice(0, 10)) &&
      String(f.Vencimento).slice(0, 10) < localTodayISO() && faturaRestante(state, f) > 0)
    .forEach(f => problemas.push('Fatura vencida e não paga: ' + f.Competencia +
      ' (restam R$ ' + faturaRestante(state, f) + ').'));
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
  const esc = v => { let t = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; // anti fórmula em planilha
    return '"' + t.replace(/"/g, '""') + '"'; };
  const linhas = [['Data', 'Tipo', 'Descricao', 'Categoria', 'Conta', 'FormaPagamento',
    'Valor', 'Status', 'Vencimento', 'Responsavel'].join(';')];
  (state.Lancamentos || []).filter(l => String(l.Data || '').slice(0, 7) === ym)
    .slice().sort((a, b) => String(a.Data).localeCompare(String(b.Data)))
    .forEach(l => linhas.push([String(l.Data).slice(0, 10), l.Tipo, l.Descricao, l.Categoria,
      l.Conta, l.FormaPagamento, money(l.Valor).toFixed(2).replace('.', ','),
      l.Status, String(l.Vencimento || '').slice(0, 10), l.Responsavel].map(esc).join(';')));
  return '\uFEFF' + linhas.join('\n');
}
// Importação CSV genérico / PicPay / texto colado, com prévia e dedup (paridade v2).
function parseCsvRows(text, delimForcado) {
  const linhas = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n').filter(l => l.trim());
  if (!linhas.length) return [];
  const delim = delimForcado ||
    ((linhas[0].match(/;/g) || []).length >= (linhas[0].match(/,/g) || []).length ? ';' : ',');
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
  let out = '', m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) out = m[1] + '-' + m[2] + '-' + m[3];
  else if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/)))
    out = m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
  else if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/)))
    out = '20' + m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
  return isValidDateStr(out) ? out : '';
}
// ---------- Bradesco: parser PRÓPRIO do extrato CSV (não mexe no PicPay) ----------
// Formato real que o Bradesco gera: 1ª linha "Extrato de: Ag: ... | Conta: ..."
// (ignorada), cabeçalho "Data;Histórico;Docto.;Crédito (R$);Débito (R$);Saldo (R$)",
// delimitador ';', valores pt-BR com milhar (5.050,00). Crédito preenchido =
// Entrada, Débito preenchido = Saída; descrição = Histórico e o Docto. vai nas
// observações. Rodapé (linhas vazias, "Os dados acima tem como base...",
// seção "Lançamentos periódicos" e linha Total) é ignorado.
function cabecalhoBradesco(cols) {
  const h = (cols || []).map(c => normalize(c));
  const iData = h.indexOf('data');
  const iHist = h.findIndex(c => c.startsWith('historico'));
  const iDocto = h.findIndex(c => c.startsWith('docto'));
  const iCred = h.findIndex(c => c.startsWith('credito'));
  const iDeb = h.findIndex(c => c.startsWith('debito'));
  if (iData < 0 || iHist < 0 || iCred < 0 || iDeb < 0) return null;
  return { iData, iHist, iDocto, iCred, iDeb };
}
export function isBradescoCsv(text) {
  return parseCsvRows(text, ';').some(cols => !!cabecalhoBradesco(cols));
}
function marcarDuplicadosImportacao(state, itens) {
  const chaveDup = (data, desc, valor, tipo, conta) =>
    String(data).slice(0, 10) + '|' + normalize(desc) + '|' + money(valor) +
    '|' + normalize(tipo) + '|' + normalize(conta);
  const existentes = new Set(((state && state.Lancamentos) || [])
    .filter(l => !isCancelled(l.Status))
    .map(l => chaveDup(l.Data, l.Descricao, l.Valor, l.Tipo, l.Conta)));
  const vistosArquivo = new Set();
  itens.forEach(it => {
    const chaveArquivo = chaveDup(it.Data, it.Descricao, it.Valor, it.Tipo, it.Conta);
    const repetidoArquivo = vistosArquivo.has(chaveArquivo);
    vistosArquivo.add(chaveArquivo);
    it.duplicado = repetidoArquivo || existentes.has(chaveDup(it.Data, it.Descricao, it.Valor, it.Tipo, it.Conta)) ||
      (!it.Conta && [...existentes].some(k => k.startsWith(
        chaveDup(it.Data, it.Descricao, it.Valor, it.Tipo, '').slice(0, -1))));
  });
}
export function previewImportBradesco(state, text, { contaPadrao = '' } = {}) {
  const rows = parseCsvRows(text, ';');
  const itens = [], erros = [];
  let cab = null, inicio = 0;
  for (let i = 0; i < rows.length; i++) {
    const c = cabecalhoBradesco(rows[i]);
    if (c) { cab = c; inicio = i + 1; break; }
  }
  if (!cab) {
    return { itens, erros: ['Cabeçalho do extrato Bradesco não encontrado (Data;Histórico;Docto.;Crédito;Débito).'],
      novos: 0, duplicados: 0, revisar: 0, formato: 'bradesco' };
  }
  // Conta sugerida: "bradesco naty" quando existe; uma contaPadrao explícita
  // (escolhida pelo Bryan) sempre vence — a sugestão nunca força.
  const contaBrad = ((state && state.Contas) || [])
    .find(c => normalize(c.Nome) === 'bradesco naty');
  const conta = contaPadrao || (contaBrad ? contaBrad.Nome : '');
  for (let i = inicio; i < rows.length; i++) {
    const cols = rows[i];
    const junta = normalize(cols.join(' '));
    // Rodapé do extrato: para aqui e ignora tudo o que vem depois.
    if (junta.startsWith('os dados acima') || junta.includes('lancamentos periodicos') ||
        cabecalhoBradesco(cols)) break;
    const data = parseDataFlex(cols[cab.iData]);
    if (!data) {
      if (cols.some(c => normalize(c) === 'total')) break; // linha ";;Total;..."
      if (!cols.some(c => String(c || '').trim())) continue; // linha só de ';'
      erros.push('Linha ' + (i + 1) + ' do Bradesco sem data válida — ignorada.');
      continue;
    }
    const desc = String(cols[cab.iHist] || '').trim();
    const cred = amount(cols[cab.iCred]), deb = amount(cols[cab.iDeb]);
    const liquido = (isFinite(cred) ? cred : 0) - (isFinite(deb) ? deb : 0);
    if (!desc || liquido === 0) {
      erros.push('Linha ' + (i + 1) + ' do Bradesco inválida (histórico/crédito/débito).');
      continue;
    }
    const tipo = liquido > 0 ? 'Entrada' : 'Saída';
    const docto = cab.iDocto >= 0 ? String(cols[cab.iDocto] || '').trim() : '';
    itens.push({ Data: data, Descricao: desc, Tipo: tipo,
      Valor: money(Math.abs(liquido)),
      Categoria: (suggestCategory(desc, state, conta) || {}).categoria || '',
      Conta: conta, Status: 'Pago', DataEfetivacao: data,
      FormaPagamento: /pix/.test(normalize(desc)) ? 'Pix' : 'Importação',
      Observacoes: docto ? 'Docto. ' + docto : '',
      revisar: false, motivoRevisao: '' });
  }
  marcarDuplicadosImportacao(state, itens);
  return { itens, erros, formato: 'bradesco',
    novos: itens.filter(i => !i.duplicado && !i.revisar).length,
    duplicados: itens.filter(i => i.duplicado).length,
    revisar: itens.filter(i => i.revisar && !i.duplicado).length };
}
// ---------- C6 Bank: parser PRÓPRIO do extrato em PDF (não mexe no PicPay) ----------
// O C6 só exporta PDF (protegido por senha, que o app pede na hora e NÃO
// salva). O app extrai o texto com o PDF.js e este parser lê o texto.
// Formato real do PDF: cabeçalho "Extrato da conta", titular, "Agência: 1 •
// Conta: NNN", período "01/12/2026 a 16/12/2026", resumo do mês
// "Entradas: R$ X • Saídas: R$ Y" e a tabela com colunas Data da transação /
// Data de processamento / Tipo / Descrição / Valor. As datas da tabela são
// SÓ dia/mês — o ano vem do período do cabeçalho. Valor positivo = Entrada,
// "-R$" = Saída. Linhas "Saldo contábil do dia ..." são ignoradas.
// REGRA do Bryan: a descrição é capturada COMPLETA, sem truncar — se ela
// quebrar em várias linhas no PDF, junta tudo até aparecer o valor.
const C6_TIPOS = [
  'Transferência entre contas', 'Débito de Cartão', 'Crédito de Cartão',
  'Pagamento de Boleto', 'Pagamento de Fatura', 'Depósito por Boleto',
  'Débito Automático', 'Entrada PIX', 'Saída PIX', 'Entrada TED', 'Saída TED',
  'Entrada DOC', 'Saída DOC', 'Transferência Recebida', 'Transferência Enviada',
  'Depósito', 'Transferência', 'Saque', 'Tarifa', 'Rendimento', 'Estorno',
  'Aplicação', 'Resgate', 'Compra', 'Venda'
].sort((a, b) => b.length - a.length);
export function isC6Extrato(text) {
  const t = normalize(text);
  return t.includes('saldo contabil do dia') ||
    (t.includes('extrato da conta') && t.includes('c6 bank')) ||
    (t.includes('data da transacao') && t.includes('data de processamento') && t.includes('c6'));
}
/** Itens de texto do PDF.js ({str, x, y} ou {str, transform}) -> texto com
 * uma linha visual por linha, na ordem de leitura. Puro e testável. */
export function pdfItemsToText(paginas) {
  const saida = [];
  (paginas || []).forEach(itens => {
    const pts = (itens || []).map(it => ({
      str: String((it && it.str) || ''),
      x: it && it.transform ? Number(it.transform[4]) : Number(it && it.x) || 0,
      y: it && it.transform ? Number(it.transform[5]) : Number(it && it.y) || 0
    })).filter(p => p.str.trim());
    pts.sort((a, b) => (b.y - a.y) || (a.x - b.x));
    let linha = [], yLinha = null;
    const fecha = () => {
      if (linha.length) saida.push(linha.sort((a, b) => a.x - b.x)
        .map(p => p.str.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' '));
      linha = [];
    };
    pts.forEach(p => {
      if (yLinha === null || Math.abs(p.y - yLinha) <= 3) { linha.push(p); yLinha = p.y; }
      else { fecha(); linha = [p]; yLinha = p.y; }
    });
    fecha();
  });
  return saida.join('\n');
}
export function previewImportC6(state, text, { contaPadrao = '' } = {}) {
  const bruto = String(text || '');
  const itens = [], erros = [];
  // Período do cabeçalho: "01/12/2026 a 16/12/2026" ou "( 01/12/2026 - 16/12/2026 )"
  let ini = '', fim = '';
  const mPer = bruto.match(/(\d{2}\/\d{2}\/\d{4})\s*a\s*(\d{2}\/\d{2}\/\d{4})/) ||
    bruto.match(/\(\s*(\d{2}\/\d{2}\/\d{4})\s*-\s*(\d{2}\/\d{2}\/\d{4})\s*\)/);
  if (mPer) { ini = parseDataFlex(mPer[1]); fim = parseDataFlex(mPer[2]); }
  if (!ini) { // reserva: ano da linha "Exportado em 16/12/26"
    const mExp = bruto.match(/Exportado em\s*\d{2}\/\d{2}\/(\d{2,4})/);
    if (mExp) { const a = mExp[1].length === 2 ? '20' + mExp[1] : mExp[1]; ini = a + '-01-01'; fim = a + '-12-31'; }
  }
  const anoDa = mes => {
    if (!ini || !fim) return new Date().getFullYear();
    const yi = Number(ini.slice(0, 4)), yf = Number(fim.slice(0, 4));
    if (yi === yf) return yi;
    return mes >= Number(ini.slice(5, 7)) ? yi : yf;
  };
  // Totais do cabeçalho do mês (pra conferência contra a soma dos itens)
  const mEnt = bruto.match(/Entradas:\s*R\$\s*([\d.]+,\d{2})/);
  const mSai = bruto.match(/Saídas:\s*R\$\s*([\d.]+,\d{2})/);
  const totaisExtrato = (mEnt || mSai) ? {
    entradas: mEnt ? amount(mEnt[1]) : 0, saidas: mSai ? amount(mSai[1]) : 0 } : null;
  // Conta sugerida: "c6 naty" (titular do extrato) ou a primeira conta C6;
  // contaPadrao explícita (escolhida pelo Bryan) sempre vence.
  const contasC6 = ((state && state.Contas) || []);
  const contaSugerida = (contasC6.find(c => normalize(c.Nome) === 'c6 naty') ||
    contasC6.find(c => normalize(c.Nome).includes('c6')) || {}).Nome || '';
  const conta = contaPadrao || contaSugerida;
  const reInicio = /^(\d{2})\/(\d{2})\s+(\d{2})\/(\d{2})\s+(.+)$/;
  const reValor = /(-)?\s*R\$\s*([\d.]+,\d{2})\s*$/;
  let pend = null; // lançamento em montagem (descrição pode quebrar em linhas)
  const fechaPend = () => {
    if (!pend) return;
    const corpo = pend.partes.join(' ').replace(/\s+/g, ' ').trim();
    const mv = corpo.match(reValor);
    if (!mv) {
      erros.push('Lançamento C6 de ' + pend.dataTxt + ' sem valor reconhecido — ignorado: ' +
        corpo.slice(0, 60));
      pend = null; return;
    }
    const valor = amount(mv[2]) * (mv[1] ? -1 : 1);
    let resto = corpo.replace(reValor, '').trim();
    // Separa o Tipo C6 da descrição; a descrição fica COMPLETA, sem corte.
    let tipoC6 = '';
    const nResto = normalize(resto);
    for (const t of C6_TIPOS) {
      const nt = normalize(t);
      if (nResto === nt || nResto.startsWith(nt + ' ')) {
        tipoC6 = t;
        resto = resto.slice(t.length).trim() || resto;
        break;
      }
    }
    const desc = resto;
    const data = anoDa(pend.mes) + '-' + String(pend.mes).padStart(2, '0') + '-' +
      String(pend.dia).padStart(2, '0');
    if (!isValidDateStr(data) || !desc || !isFinite(valor) || valor === 0) {
      erros.push('Lançamento C6 inválido em ' + pend.dataTxt + ' — ignorado.');
      pend = null; return;
    }
    const dataProc = anoDa(pend.mesProc) + '-' + String(pend.mesProc).padStart(2, '0') +
      '-' + String(pend.diaProc).padStart(2, '0');
    const forma = /pix/.test(normalize(tipoC6)) ? 'Pix'
      : tipoC6 === 'Débito de Cartão' ? 'Débito'
      : /boleto/.test(normalize(tipoC6)) ? 'Boleto'
      : /ted|doc|transferencia/.test(normalize(tipoC6)) ? 'Transferência' : 'Importação';
    itens.push({ Data: data, Descricao: desc, Tipo: valor > 0 ? 'Entrada' : 'Saída',
      Valor: money(Math.abs(valor)),
      Categoria: (suggestCategory(desc, state, conta) || {}).categoria || '',
      Conta: conta, Status: 'Pago', DataEfetivacao: data, FormaPagamento: forma,
      Observacoes: [tipoC6 ? 'Tipo C6: ' + tipoC6 : '',
        dataProc !== data ? 'Processamento: ' + dataProc : ''].filter(Boolean).join(' · '),
      revisar: false, motivoRevisao: '' });
    pend = null;
  };
  bruto.replace(/\r\n?/g, '\n').split('\n').forEach(raw => {
    const l = String(raw || '').trim();
    if (!l) return;
    const nl = normalize(l);
    if (nl.startsWith('saldo contabil do dia')) { fechaPend(); return; }
    const mi = l.match(reInicio);
    if (mi) {
      fechaPend();
      pend = { dia: mi[1], mes: mi[2], diaProc: mi[3], mesProc: mi[4],
        dataTxt: mi[1] + '/' + mi[2], partes: [mi[5]] };
      if (reValor.test(mi[5])) fechaPend();
      return;
    }
    // Linha de continuação: é o resto de uma descrição quebrada — junta
    // inteira no lançamento pendente até aparecer o valor no fim.
    if (pend) {
      pend.partes.push(l);
      if (reValor.test(l)) fechaPend();
    }
    // Fora de lançamento, é cabeçalho/rodapé do PDF: ignora.
  });
  fechaPend();
  if (!itens.length && !erros.length)
    erros.push('Nenhum lançamento reconhecido no extrato C6 (confira se o PDF é do C6 Bank).');
  marcarDuplicadosImportacao(state, itens);
  return { itens, erros, formato: 'c6',
    periodo: ini && fim ? { ini, fim } : null, totaisExtrato, contaSugerida,
    novos: itens.filter(i => !i.duplicado && !i.revisar).length,
    duplicados: itens.filter(i => i.duplicado).length,
    revisar: itens.filter(i => i.revisar && !i.duplicado).length };
}
export function previewImportText(state, text, { contaPadrao = '' } = {}) {
  // Bradesco tem parser próprio (Crédito/Débito em colunas separadas);
  // C6 tem parser próprio (texto do PDF); PicPay e o genérico intocados.
  if (isBradescoCsv(text)) return previewImportBradesco(state, text, { contaPadrao });
  if (isC6Extrato(text)) return previewImportC6(state, text, { contaPadrao });
  const rows = parseCsvRows(text);
  const itens = [], erros = [];
  const header = rows.length ? rows[0].map(h => normalize(h)) : [];
  const idx = (...nomes) => header.findIndex(h => nomes.some(n => h.includes(n)));
  const iData = idx('data'), iDesc = idx('descricao', 'origem / destino', 'origem', 'destino',
      'historico', 'titulo', 'favorecido', 'estabelecimento', 'detalhe', 'nome'),
    iValor = idx('valor', 'quantia', 'amount'), iCat = idx('categoria'),
    iConta = idx('conta'), iTipo = idx('tipo'), iForma = idx('forma'), iHora = idx('hora');
  const temCabecalho = iData >= 0 && iValor >= 0;
  // texto colado "dd/mm/aaaa descrição 35,90": a vírgula do valor NÃO é
  // delimitador — se as linhas casam esse formato, trata como texto puro.
  const linhasTexto = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
  const ehTextoColado = !temCabecalho && linhasTexto.length > 0 && linhasTexto.every(l =>
    /^\s*\d{1,2}\/\d{1,2}\/\d{2,4}\s+.+?\s+[+-]?R?\$?\s*[\d.,]+\s*$/.test(l));
  const corpo = temCabecalho ? rows.slice(1)
    : ehTextoColado ? linhasTexto.map(l => [l]) : rows;
  corpo.forEach((cols, i) => {
    let data, desc, valorRaw, categoria = '', conta = contaPadrao, tipo = '', forma = '', hora = '', textoPuro = false;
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
      const m = cols.join(' ').match(/(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(.+?)\s+([+-]?R?\$?\s*[\d.,]+)\s*$/);
      if (!m) { erros.push('Linha ' + (i + 1) + ' não reconhecida: ' + cols.join(' ').slice(0, 60)); return; }
      data = parseDataFlex(m[1]); desc = m[2]; valorRaw = m[3]; textoPuro = true;
    }
    const v = amount(valorRaw);
    if (!data || !desc || !isFinite(v) || v === 0) {
      erros.push('Linha ' + (i + 1) + ' inválida (data/descrição/valor).'); return;
    }
    const nt = normalize(tipo), nf = normalize(forma), nd = normalize(desc);
    const recebido = /recebid|deposito|salario/.test(nt);
    const negativo = /[-−–]/.test(String(valorRaw)) || v < 0 ||
      (!recebido && /saida|debito|compra|pagamento|pix enviado|transferencia enviada|saque/.test(nt));
    const entrada = !negativo && (/pix recebido|recebido|deposito|credito|salario/.test(nt) ||
      (v > 0 && !textoPuro) || (textoPuro && /^\+/.test(String(valorRaw).trim())));
    // Igual à v2: cartão/cofrinho/fatura não entram direto (evita duplicar).
    let motivoRevisao = '';
    if (nf.includes('cartao') || nf.includes('credito') || nt.includes('transferencia'))
      motivoRevisao = 'Cartão/transferência: revisar para não debitar o saldo da conta nem duplicar.';
    else if (/dinheiro guardado|cofrinho/.test(nt + ' ' + nd)) motivoRevisao = 'Movimentação de cofrinho: classifique como transferência para a conta Cofre.';
    else if (/fatura picpay card|pagamento de fatura|pagamento fatura/.test(nd)) motivoRevisao = 'Pagamento de fatura: não lançar como despesa se as compras já estiverem registradas.';
    else if (/dinheiro retirado|retirada.*cofrinho|resgate.*cofrinho/.test(nt + ' ' + nd)) motivoRevisao = 'Retirada de cofrinho: classifique como transferência da conta Cofre.';
    itens.push({ Data: data, Descricao: desc.trim(),
      Tipo: entrada ? 'Entrada' : 'Saída',
      Valor: money(Math.abs(v)),
      Categoria: categoria || (suggestCategory(desc, state, conta) || {}).categoria || '',
      Conta: conta, Status: 'Pago', DataEfetivacao: data,
      FormaPagamento: forma || 'Importação',
      Observacoes: [tipo, hora].filter(Boolean).join(' - '),
      revisar: !!motivoRevisao, motivoRevisao });
  });
  marcarDuplicadosImportacao(state, itens);
  return { itens, erros,
    novos: itens.filter(i => !i.duplicado && !i.revisar).length,
    duplicados: itens.filter(i => i.duplicado).length,
    revisar: itens.filter(i => i.revisar && !i.duplicado).length };
}
export function applyImport(state, preview, { responsavel, idGen, importacaoId } = {}) {
  state = state || {}; state.Lancamentos = state.Lancamentos || [];
  const gen = idGen || (() => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  // recheca duplicado contra o estado atual (aplicar 2x não duplica)
  const chaveDup = (data, desc, valor, tipo, conta) =>
    String(data).slice(0, 10) + '|' + normalize(desc) + '|' + money(valor) +
    '|' + normalize(tipo) + '|' + normalize(conta);
  const existentes = new Set(state.Lancamentos.filter(l => !isCancelled(l.Status))
    .map(l => chaveDup(l.Data, l.Descricao, l.Valor, l.Tipo, l.Conta)));
  const criados = ((preview && preview.itens) || [])
    .filter(i => !i.revisar && isValidDateStr(i.Data) &&
      !existentes.has(chaveDup(i.Data, i.Descricao, i.Valor, i.Tipo, i.Conta)) &&
      (i.Conta || ![...existentes].some(k => k.startsWith(
        chaveDup(i.Data, i.Descricao, i.Valor, i.Tipo, '').slice(0, -1)))))
    .map(i => {
    const l = { ID: gen(), Data: i.Data, Tipo: i.Tipo, Descricao: i.Descricao,
      Categoria: i.Categoria || '', Conta: i.Conta || '',
      FormaPagamento: i.FormaPagamento || 'Importação',
      Valor: money(i.Valor), Status: i.Status || 'Pago',
      DataEfetivacao: ['Pago','Recebido'].includes(i.Status || 'Pago') ? i.Data : null,
      Observacoes: i.Observacoes || '', ImportacaoID: importacaoId || i.ImportacaoID || '',
      Responsavel: i.Responsavel || responsavel || 'Familiar', ParcelaAtual: 1, TotalParcelas: 1 };
    existentes.add(chaveDup(l.Data, l.Descricao, l.Valor, l.Tipo, l.Conta));
    state.Lancamentos.push(l);
    return l;
  });
  return { ok: true, criados, alteracoes: criados.map(l =>
    ({ colecao: 'Lancamentos', op: 'insert', item: l })) };
}
export function applyCategoryRules(state) {
  const regras = regrasOrdenadas(state);
  let alterados = 0; const alteracoes = [];
  ((state && state.Lancamentos) || []).forEach(l => {
    if (isCancelled(l.Status) || l.TransferenciaID || l.FaturaID) return;
    const regra = regras.find(r => regraCasa(r, l.Descricao, l.Conta));
    if (regra && normalize(l.Categoria) !== normalize(regra.Categoria)) {
      l.Categoria = regra.Categoria; alterados++;
      alteracoes.push({ colecao: 'Lancamentos', op: 'update', item: l });
    }
  });
  return { ok: true, alterados, alteracoes };
}

// ---------- saneamento p/ check constraints do schema (Supabase) ----------
// Bug 2026-12-15: lançamento com total_parcelas null/0 virava 0 no envio e o
// Postgres rejeitava (lancamentos_total_parcelas_check). Toda gravação (manual,
// importação CSV e JSON da planilha) passa por aqui antes do REST.
const DB_COLUMNS = {
  contas: ['legacy_id','nome','tipo','saldo_inicial','ativa','responsavel'],
  categorias: ['legacy_id','nome','tipo','categoria_pai','ativa'],
  lancamentos: ['legacy_id','criado_em','data','tipo','descricao','categoria','conta','forma_pagamento','valor','status','vencimento','competencia','responsavel','observacoes','parcela_atual','total_parcelas','anexo','cartao_id','data_efetivacao','transferencia_id','fatura_id','importacao_id'],
  cartoes: ['legacy_id','nome','emissor','titular','final_cartao','limite_total','disponivel_inicial','data_cadastro','dia_fechamento','dia_vencimento','conta_pagamento','ativo','responsavel'],
  compras_cartao: ['legacy_id','cartao_id','data_compra','descricao','estabelecimento','categoria','valor_total','parcela_atual','total_parcelas','valor_parcela','competencia_fatura','origem','chave_importacao','criado_em','responsavel','status'],
  faturas: ['legacy_id','cartao_id','competencia','vencimento','valor_total','status','data_pagamento','conta_pagamento','importacao_id','ajuste_manual'],
  orcamentos: ['legacy_id','mes','categoria','limite','responsavel','criado_em'],
  orcamento_fontes: ['legacy_id','orcamento_id','tipo_fonte','fonte_id','nome_fonte','limite','ativo','data_inicio','data_fim','criado_em'],
  orcamento_categorias: ['legacy_id','orcamento_id','categoria','criado_em'],
  orcamento_historico: ['legacy_id','orcamento_id','data_alteracao','usuario','valor_total_anterior','valor_total_novo','distribuicao_anterior_json','distribuicao_nova_json'],
  transferencias: ['legacy_id','data','conta_origem','conta_destino','valor','descricao','responsavel','lancamento_origem_id','lancamento_destino_id','origem'],
  recorrentes: ['legacy_id','descricao','tipo','categoria','conta','cartao_id','forma_pagamento','valor','dia_vencimento','frequencia','data_inicio','data_fim','total_parcelas','parcelas_restantes','prioridade','ativo','responsavel','criado_em'],
  metas: ['legacy_id','nome','tipo','valor_alvo','valor_atual','data_alvo','ativo','pausada','responsavel','criado_em','conta'],
  regras_categoria: ['legacy_id','nome','campo','operador','valor','categoria','conta','prioridade','ativo','criado_em'],
  patrimonio_historico: ['legacy_id','mes','saldo_total','criado_em'],
  configuracoes: ['legacy_id','chave','valor'],
  importacoes: ['legacy_id','arquivo','origem','quantidade','valor_total','data_importacao','responsavel','criado_em']
};
const DB_DATES = new Set(['data','vencimento','data_efetivacao','data_cadastro','data_compra','data_pagamento','data_inicio','data_fim','data_alvo']);
const DB_TIMESTAMPS = new Set(['criado_em','data_alteracao','data_importacao']);
const DB_MONEY = new Set(['saldo_inicial','valor','limite_total','disponivel_inicial','valor_total','valor_parcela','limite','ajuste_manual','valor_total_anterior','valor_total_novo','valor_alvo','valor_atual','saldo_total']);
const DB_BOOLS = new Set(['ativa','ativo','pausada']);
const DB_JSON = new Set(['distribuicao_anterior_json','distribuicao_nova_json']);
export function sanitizeRowForDb(table, row) {
  const cols = DB_COLUMNS[table];
  const r = {};
  for (const [k, v] of Object.entries(row || {})) {
    if (k === 'household_id') { r[k] = v; continue; }
    if (cols && !cols.includes(k)) continue; // coluna inexistente: fora
    if (v === undefined) continue;
    r[k] = v;
  }
  const inteiro = v => { const n = parseInt(v, 10); return isFinite(n) ? n : null; };
  for (const k of Object.keys(r)) {
    let v = r[k];
    if (v === '') v = null;
    if (typeof v === 'number' && !isFinite(v)) v = null;
    if (DB_DATES.has(k)) v = v && isValidDateStr(String(v).slice(0, 10)) ? String(v).slice(0, 10) : null;
    else if (DB_TIMESTAMPS.has(k)) {
      const d = v ? new Date(v) : null;
      v = d && isFinite(d.getTime()) ? d.toISOString() : null;
    } else if (DB_BOOLS.has(k)) {
      // pausada vazia = NÃO pausada (antes virava true e pausava a meta sozinha)
      v = v == null ? k !== 'pausada'
        : (v === true || ['true','sim','1','ativo'].includes(normalize(v)));
    } else if (DB_JSON.has(k) && typeof v === 'string') {
      try { v = JSON.parse(v); } catch { v = null; }
    } else if (DB_MONEY.has(k) && !(['regras_categoria','configuracoes'].includes(table) && k === 'valor')) {
      if (v == null) { /* mantém null p/ limpar campo */ }
      else { const n = amount(v); v = isFinite(n) ? money(Math.max(-999999999999.99, Math.min(999999999999.99, n))) : null; }
    }
    r[k] = v;
  }
  const naoNegativo = campo => {
    if (campo in r && r[campo] != null) r[campo] = money(Math.abs(amount(r[campo]) || 0));
  };
  if (!['configuracoes', 'regras_categoria'].includes(table)) naoNegativo('valor');
  ['limite', 'limite_total', 'valor_alvo', 'valor_atual'].forEach(c => {
    if (c in r && r[c] != null) r[c] = money(Math.max(0, amount(r[c]) || 0));
  });
  if (table === 'compras_cartao') { naoNegativo('valor_total'); naoNegativo('valor_parcela'); }
  if (['lancamentos', 'compras_cartao', 'recorrentes'].includes(table)) {
    const total = inteiro(r.total_parcelas);
    r.total_parcelas = total && total >= 1 ? Math.min(999, total) : 1;
  }
  if (['lancamentos', 'compras_cartao'].includes(table)) {
    const atual = inteiro(r.parcela_atual);
    r.parcela_atual = Math.min(Math.max(atual && atual >= 1 ? atual : 1, 1), r.total_parcelas);
  }
  if (table === 'recorrentes' && 'parcelas_restantes' in r) {
    const n = inteiro(r.parcelas_restantes);
    r.parcelas_restantes = n == null ? null : Math.min(9999, Math.max(0, n));
  }
  for (const campo of ['dia_fechamento', 'dia_vencimento']) {
    if (!(campo in r)) continue;
    const n = inteiro(r[campo]);
    r[campo] = !n || n < 1 ? null : Math.min(31, n);
  }
  if (table === 'orcamentos' && 'mes' in r &&
      !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(String(r.mes || ''))) r.mes = null;
  if (table === 'regras_categoria' && 'prioridade' in r) {
    const n = inteiro(r.prioridade); r.prioridade = n == null ? null : Math.max(-9999, Math.min(9999, n));
  }
  if (table === 'importacoes' && 'quantidade' in r) {
    const n = inteiro(r.quantidade); r.quantidade = n == null ? 0 : Math.max(0, n);
  }
  // legado: compra com Data/Valor já caiu na whitelist; garante data_compra
  return r;
}

// ---------- mapeamento banco (snake_case) <-> app (planilha) ----------
// ATENÇÃO à colisão: a coluna `valor` é o Valor do lançamento/recorrente/
// transferência, mas nas RegrasCategoria ela guarda o Padrão (texto).
// Inverter TO_DB de forma ingênua faz `valor` virar Padrao e TODO lançamento
// recarregado do banco perde o Valor (dashboard zerado, bug 2026-12-15).
export const TO_DB = { ID:'legacy_id', Nome:'nome', Tipo:'tipo', SaldoInicial:'saldo_inicial', Responsavel:'responsavel', Ativa:'ativa', Ativo:'ativo',
  CategoriaPai:'categoria_pai', CriadoEm:'criado_em', Anexo:'anexo',
  Data:'data', Descricao:'descricao', Categoria:'categoria', Conta:'conta', FormaPagamento:'forma_pagamento', Valor:'valor', Status:'status', Vencimento:'vencimento',
  Observacoes:'observacoes', CartaoID:'cartao_id', TransferenciaID:'transferencia_id', FaturaID:'fatura_id', OrcamentoID:'orcamento_id', ParcelaAtual:'parcela_atual',
  TotalParcelas:'total_parcelas', DataEfetivacao:'data_efetivacao', Competencia:'competencia', Limite:'limite', DiaFechamento:'dia_fechamento',
  DiaVencimento:'dia_vencimento', ContaPagamento:'conta_pagamento', ValorTotal:'valor_total', DataPagamento:'data_pagamento', Mes:'mes', TipoFonte:'tipo_fonte',
  NomeFonte:'nome_fonte', ContaOrigem:'conta_origem', ContaDestino:'conta_destino',
  LancamentoOrigemID:'lancamento_origem_id', LancamentoDestinoID:'lancamento_destino_id', Origem:'origem',
  Emissor:'emissor', Titular:'titular', FinalCartao:'final_cartao', DataCadastro:'data_cadastro',
  DataCompra:'data_compra', Estabelecimento:'estabelecimento', ChaveImportacao:'chave_importacao',
  ImportacaoID:'importacao_id', AjusteManual:'ajuste_manual', Arquivo:'arquivo', Quantidade:'quantidade', DataImportacao:'data_importacao', Padrao:'valor',
  Frequencia:'frequencia', DataInicio:'data_inicio', DataFim:'data_fim',
  ParcelasRestantes:'parcelas_restantes', Prioridade:'prioridade', Pausada:'pausada',
  Campo:'campo', Operador:'operador',
  DataAlteracao:'data_alteracao', Usuario:'usuario', ValorTotalAnterior:'valor_total_anterior', ValorTotalNovo:'valor_total_novo', DistribuicaoAnteriorJson:'distribuicao_anterior_json', DistribuicaoNovaJson:'distribuicao_nova_json', SaldoTotal:'saldo_total', ValorAlvo:'valor_alvo', LimiteTotal:'limite_total', DisponivelInicial:'disponivel_inicial', ValorParcela:'valor_parcela', CompetenciaFatura:'competencia_fatura', FonteID:'fonte_id', ValorAtual:'valor_atual', DataAlvo:'data_alvo' };
// reverso SEM Padrao: `valor` volta como Valor; RegrasCategoria trata à parte
export const FROM_DB = Object.fromEntries(
  Object.entries(TO_DB).filter(([k]) => k !== 'Padrao').map(([k, v]) => [v, k]));
export const NUM_FIELDS = new Set(['Valor','ValorTotal','ValorParcela','Limite','LimiteTotal','DisponivelInicial','SaldoInicial','ValorAlvo','ValorAtual','ParcelaAtual','TotalParcelas','DiaFechamento','DiaVencimento','ValorTotalAnterior','ValorTotalNovo','SaldoTotal']);

export function rowToItem(row, col = '') {
  const item = { _uuid: row.id, _household: row.household_id, _updated: row.updated_at || null };
  for (const [k, v] of Object.entries(row)) {
    if (['id', 'household_id', 'created_at', 'updated_at'].includes(k)) continue;
    if (k === 'valor' && col === 'RegrasCategoria') { item.Padrao = v; item.Valor = v; continue; }
    const field = FROM_DB[k];
    if (field) item[field] = NUM_FIELDS.has(field) && v != null ? amount(v) : v;
  }
  item.ID = row.legacy_id || row.id;
  if (row.data_compra && !item.Data) item.Data = row.data_compra;
  if (col === 'ComprasCartao') {
    if (item.Valor == null && item.ValorParcela != null) item.Valor = item.ValorParcela;
    if (!item.Status) item.Status = 'Aberta'; // linhas antigas sem status
  }
  return item;
}

// ---------- filtros de listas (lançamentos e compras no cartão) ----------
// Funções puras: recebem a lista e os filtros da tela, devolvem lista nova
// filtrada e ordenada. Valor vazio/inválido = filtro desligado.
const filtroTexto = v => normalize(v || '');
const igualFiltro = (valor, filtro) => !filtroTexto(filtro) || normalize(valor || '') === filtroTexto(filtro);
function faixaValor(valor, min, max) {
  let lo = min === '' || min == null ? null : amount(min);
  let hi = max === '' || max == null ? null : amount(max);
  if (lo != null && !isFinite(lo)) lo = null;
  if (hi != null && !isFinite(hi)) hi = null;
  if (lo != null && hi != null && lo > hi) [lo, hi] = [hi, lo];
  const v = amount(valor);
  return (lo == null || v >= lo) && (hi == null || v <= hi);
}
function ordenarLista(list, ordem, dataDe, valorDe) {
  const porData = (a, b) => String(dataDe(a) || '').localeCompare(String(dataDe(b) || ''));
  const porValor = (a, b) => amount(valorDe(a)) - amount(valorDe(b));
  const porDesc = (a, b) => String(a.Descricao || '').localeCompare(String(b.Descricao || ''), 'pt-BR');
  const cmp = {
    'data-asc': porData, 'valor-desc': (a, b) => porValor(b, a) || porData(b, a),
    'valor-asc': (a, b) => porValor(a, b) || porData(b, a), 'descricao-az': porDesc,
  }[ordem] || ((a, b) => porData(b, a));
  return list.sort(cmp);
}

/** f: {busca,tipo,status,categoria,conta,responsavel,forma,valorMin,valorMax,de,ate,mes,ordem}
 *  Período (de/ate) tem prioridade sobre o mês global. */
export function filterLancamentos(list, f = {}) {
  const q = filtroTexto(f.busca);
  const temPeriodo = !!(f.de || f.ate);
  const out = (list || []).filter(l => {
    const data = String(l.Data || '').slice(0, 10);
    if (temPeriodo) {
      if (f.de && data < f.de) return false;
      if (f.ate && data > f.ate) return false;
    } else if (f.mes && data.slice(0, 7) !== f.mes) return false;
    return igualFiltro(l.Tipo, f.tipo) && igualFiltro(l.Status, f.status) &&
      igualFiltro(l.Categoria, f.categoria) && igualFiltro(l.Conta, f.conta) &&
      igualFiltro(l.Responsavel, f.responsavel) && igualFiltro(l.FormaPagamento, f.forma) &&
      faixaValor(l.Valor, f.valorMin, f.valorMax) &&
      (!q || normalize([l.Descricao, l.Categoria, l.Conta, l.Responsavel, l.FormaPagamento, l.Observacoes].join(' ')).includes(q));
  });
  return ordenarLista(out, f.ordem, l => l.Data, l => l.Valor);
}

/** Valor de referência da compra p/ faixa/ordenação: total (fallback parcela/valor). */
export function compraValorTotal(x) {
  const t = amount(x && x.ValorTotal);
  return t > 0 ? t : amount(x && (x.ValorParcela ?? x.Valor));
}

/** f: {busca,categoria,cartaoId,responsavel,status,tipo:'avista'|'parcelada',
 *  competencia,valorMin,valorMax,ordem}; cartoes p/ buscar pelo nome do cartão. */
export function filterComprasCartao(list, f = {}, cartoes = []) {
  const q = filtroTexto(f.busca);
  const nomeCartao = id => (cartoes.find(c => String(c.ID) === String(id)) || {}).Nome || '';
  const out = (list || []).filter(x => {
    const parcelada = amount(x.TotalParcelas) > 1;
    if (f.tipo === 'parcelada' && !parcelada) return false;
    if (f.tipo === 'avista' && parcelada) return false;
    if (f.cartaoId && String(x.CartaoID) !== String(f.cartaoId)) return false;
    if (f.competencia && String(x.CompetenciaFatura || '').slice(0, 7) !== f.competencia) return false;
    return igualFiltro(x.Categoria, f.categoria) && igualFiltro(x.Responsavel, f.responsavel) &&
      igualFiltro(x.Status || 'Aberta', f.status) && faixaValor(compraValorTotal(x), f.valorMin, f.valorMax) &&
      (!q || normalize([x.Descricao, x.Estabelecimento, x.Categoria, x.Responsavel, nomeCartao(x.CartaoID)].join(' ')).includes(q));
  });
  return ordenarLista(out, f.ordem, x => x.DataCompra || x.Data, compraValorTotal);
}
