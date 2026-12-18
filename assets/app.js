import { amount, money, normalize, budgetSummary, summary, accountBalances, cardStates, gastoPorCategoriaMes, forecastMonths, budgetAlerts, suggestCategory, paymentPlan, monthlySummary, goalProgress, validateLancamento, previewTransferBudgetLimit, transferBudgetLimit, rotuloTipoLimite, addTransfer, settleLancamento, unsettleLancamento, payInvoice, reverseInvoicePayment, buildCardPurchase, statement, generateRecurring, detectRecurring, aporteMeta, suggestBudgets, insights, diagnostico, patrimonioSnapshot, reportData, lancamentosCsv, previewImportText, applyImport, applyCategoryRules, isBradescoCsv, isC6Extrato, pdfItemsToText, isValidDateStr, sanitizeRowForDb, budgetCategories, TO_DB, NUM_FIELDS, rowToItem, faturaRestante, faturaPagaValor, filterLancamentos, filterComprasCartao, compraValorTotal, editarCompraCartao, excluirCompraCartao, rebuildFaturasCartao, syncCompraDoLancamento, comprasDoLancamento, cadeiaCompra, somaParcelasCompetencia, vencimentoFatura, fonteEditavel, substituirFontesOrcamento, detectarMovimentosInternos } from './core.js';

// ---------- constantes / mapeamento ----------
const COLLECTIONS = ['Contas','Categorias','Lancamentos','Cartoes','ComprasCartao','Faturas','Orcamentos','OrcamentoFontes','OrcamentoCategorias','Transferencias','Recorrentes','Metas','RegrasCategoria','OrcamentoHistorico','PatrimonioHistorico','Importacoes'];
const TABLES = { Contas:'contas', Categorias:'categorias', Lancamentos:'lancamentos', Cartoes:'cartoes', ComprasCartao:'compras_cartao', Faturas:'faturas', Orcamentos:'orcamentos', OrcamentoFontes:'orcamento_fontes', OrcamentoCategorias:'orcamento_categorias', Transferencias:'transferencias', Recorrentes:'recorrentes', Metas:'metas', RegrasCategoria:'regras_categoria', OrcamentoHistorico:'orcamento_historico', PatrimonioHistorico:'patrimonio_historico', Importacoes:'importacoes' };
// mapeamento banco<->app mora no core.js (TO_DB/NUM_FIELDS/rowToItem):
// a coluna `valor` colide Valor x Padrao de regra — ver core.js.
const LS = { config:'nf3_config', session:'nf3_session', demo:'nf3_demo', cache:'nf3_cache', mode:'nf3_mode' };

const $app = document.getElementById('app');
const lsGet=k=>{try{return localStorage.getItem(k)}catch(e){return null}};
const lsSet=(k,v)=>{try{localStorage.setItem(k,v)}catch(e){ if(!lsQuotaAvisado){lsQuotaAvisado=true; setTimeout(()=>toast('Armazenamento do aparelho cheio: cache local não foi salvo.',true),0);} }};
const lsDel=k=>{try{localStorage.removeItem(k)}catch(e){}};
let mode = lsGet(LS.mode) || ''; // 'demo' | 'supabase'
let state = emptyState();
let view = 'dashboard';
let sidebarOpen = false; let extratoConta = '';
let extratoDiaAberto = ''; let extratoDiaChave = ''; let extratoDiaTodos = '';
let month = ymOf(new Date());
// filtros das listas (lançamentos / compras no cartão); '' = desligado
const LF_VAZIO = { busca:'', tipo:'', status:'', categoria:'', conta:'', responsavel:'', forma:'', valorMin:'', valorMax:'', de:'', ate:'', ordem:'data-desc' };
const CF_VAZIO = { busca:'', categoria:'', cartaoId:'', responsavel:'', status:'', tipo:'', competencia:'', valorMin:'', valorMax:'', ordem:'data-desc' };
let lf = { ...LF_VAZIO }; let cf = { ...CF_VAZIO };
const filtroAtivo = (f, vazio) => Object.keys(vazio).some(k => String(f[k] ?? '') !== String(vazio[k]));
let billsDays = 30; let repTipo = 'relatorioMensal'; let repCategoria = ''; let repConta = ''; let repCartao = '';
let cacheAt = null; let userEmail = '';
let importPreview = null; let planilhaDados = null; let planilhaBusy = false;
let import2Out = ''; let import2Preview = null; let recOut = '';
let importTexto = ''; let importArquivoNome = ''; let importacoesIndisponivel = false;
let syncStatus = null; let carregandoDados = false; let importContaPadrao = ''; let importContaManual = false; let refreshPromise = null; let lsQuotaAvisado = false; // última sincronização banco -> planilha (tabela sync_status)

function emptyState(){ return Object.fromEntries(COLLECTIONS.map(c => [c, []])); }
function esc(s){ return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function uid(){ return 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2,8); }
function ymOf(d){ return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0'); }
function todayISO(){ const d = new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
function fmtDate(iso){ if(!iso) return '—'; const m = String(iso).slice(0,10).match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? `${m[3]}/${m[2]}/${m[1]}` : esc(iso); }
function fmtMonth(ym){ const m = String(ym||'').match(/^(\d{4})-(0[1-9]|1[0-2])$/); if(!m) return esc(ym||'—'); const nomes=['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez']; return nomes[+m[2]-1] + '/' + m[1]; }
const BRL = new Intl.NumberFormat('pt-BR', { style:'currency', currency:'BRL' });
function fmt(v){ return BRL.format(money(amount(v))); }
function safe(fn, fb){ try { const r = fn(); return r ?? fb; } catch(e){ console.warn(e); return fb; } }
function toast(msg, err=false){ const t=document.createElement('div'); t.className='toast'+(err?' err':''); t.textContent=msg; t.setAttribute('role','status'); document.body.appendChild(t); setTimeout(()=>t.remove(), err?6000:3200); }
function shiftMonth(ym, n){ const [y,m]=ym.split('-').map(Number); return ymOf(new Date(y, m-1+n, 1)); }

// ---------- config / sessão ----------
function chaveEhServiceRole(chave){
  const k = String(chave || '').trim();
  if (/service_role|sb_secret_/.test(k)) return true;
  const partes = k.split('.');
  if (partes.length === 3) {
    try {
      const payload = JSON.parse(atob(partes[1].replace(/-/g,'+').replace(/_/g,'/')));
      return payload.role === 'service_role';
    } catch {}
  }
  return false;
}
function getConfig(){
  const publicada = window.NF3_CONFIG?.url && !String(window.NF3_CONFIG.url).includes('SEU-PROJETO')
    ? window.NF3_CONFIG : null;
  try {
    const c = JSON.parse(lsGet(LS.config) || 'null');
    // config local antiga (sem marca manual) não prende o aparelho:
    // a publicada no GitHub Pages vence. Config manual explícita vence.
    if (c?.url && c?.anonKey && (c.manual || !publicada)) return c;
    if (c?.householdId && publicada) return { ...publicada, householdId:c.householdId };
  } catch {}
  return publicada;
}
async function fetchComTimeout(url, opts = {}, ms = 20000){
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
  try { return await fetch(url, ctrl ? { ...opts, signal:ctrl.signal } : opts); }
  catch(e) {
    if (e && e.name === 'AbortError') throw new Error('O banco demorou demais para responder. Confira a internet e tente de novo.');
    throw e;
  } finally { if (timer) clearTimeout(timer); }
}
async function lerArquivoTexto(file){
  const buf = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal:true }).decode(buf); }
  catch { return new TextDecoder('windows-1252').decode(buf); }
}
// Extrato em PDF (C6): extrai o texto com o PDF.js embutido no app.
// Se o PDF tiver senha, ela é pedida NA HORA, usada só nesta abertura e
// NÃO é salva em nenhum lugar (nem no aparelho, nem no banco).
async function extrairTextoDoPdf(file, senha){
  const lib = window.pdfjsLib;
  if (!lib) throw new Error('O leitor de PDF do app não carregou. Recarregue a página e tente de novo.');
  lib.GlobalWorkerOptions.workerSrc = './assets/pdf.worker.min.js';
  const data = await file.arrayBuffer(); // relê a cada tentativa (o PDF.js consome o buffer)
  const pdf = await lib.getDocument({ data, password: senha || undefined }).promise;
  const paginas = [];
  for (let p = 1; p <= pdf.numPages; p++){
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    paginas.push(tc.items.map(it => ({ str: it.str, x: it.transform[4], y: it.transform[5] })));
  }
  return pdfItemsToText(paginas);
}
function pedirSenhaPdf(incorreta){
  return new Promise(resolve => {
    let resolvido = false;
    const fim = v => { if (!resolvido){ resolvido = true; resolve(v); } };
    openModal('Senha do extrato PDF',
      `<p class="muted">Este PDF é protegido por senha. Digite a senha do extrato:
       ela é usada <strong>só agora</strong>, neste aparelho, e <strong>não fica salva</strong>
       em lugar nenhum.</p>
       ${incorreta ? '<p class="warn">⚠ A senha anterior não abriu o PDF — tente de novo.</p>' : ''}
       <label>Senha do PDF<input name="senha" type="password" autocomplete="off"></label>`,
      async data => { fim(String(data.senha || '')); });
    const vigia = setInterval(() => { // cancelou o modal -> resolve null
      if (resolvido){ clearInterval(vigia); return; }
      if (!document.getElementById('modal-bg')){ clearInterval(vigia); fim(null); }
    }, 300);
  });
}
async function lerExtratoPdf(file){
  let senha = undefined;
  for (let tentativa = 0; tentativa <= 3; tentativa++){
    try { return await extrairTextoDoPdf(file, senha); }
    catch (err) {
      if (err && err.name === 'PasswordException'){
        if (tentativa === 3)
          throw new Error('Não consegui abrir o PDF: a senha não conferiu nas tentativas. Confira a senha do extrato e tente de novo.');
        senha = await pedirSenhaPdf(tentativa > 0);
        if (senha === null) throw new Error('Abertura do PDF cancelada — nenhum dado foi importado.');
        continue;
      }
      throw err;
    }
  }
  throw new Error('Não consegui abrir o PDF.');
}
function getSession(){ try { return JSON.parse(lsGet(LS.session) || 'null'); } catch { return null; } }
function assertConfigSegura(cfg){
  if (!cfg) throw new Error('Supabase não configurado neste aparelho.');
  if (chaveEhServiceRole(cfg.anonKey))
    throw new Error('Configuração recusada: nunca use a service_role/secret no app. Use a anon/publishable key.');
  const url = String(cfg.url || '');
  if (!/^https:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)([:/]|$)/i.test(url))
    throw new Error('Configuração recusada: a URL do Supabase precisa ser https.');
}

// ---------- demo (dados FICTÍCIOS) ----------
function demoData(){
  const ym = ymOf(new Date()); const d = (day) => `${ym}-${String(day).padStart(2,'0')}`;
  const next = shiftMonth(ym,1);
  return {
    Contas:[{ID:'demo-c1',Nome:'Conta Exemplo',Tipo:'Corrente',SaldoInicial:1200,Responsavel:'Família',Ativa:true},
            {ID:'demo-c2',Nome:'Poupança Exemplo',Tipo:'Poupança',SaldoInicial:3000,Responsavel:'Família',Ativa:true}],
    Categorias:['Salário','Mercado','Moradia','Transporte','Lazer','Saúde'].map((n,i)=>({ID:'demo-cat'+i,Nome:n,Tipo:n==='Salário'?'Entrada':'Saída',Ativa:true})),
    Lancamentos:[
      {ID:'demo-l1',Data:d(5),Tipo:'Entrada',Descricao:'Salário fictício',Categoria:'Salário',Conta:'Conta Exemplo',FormaPagamento:'Transferência',Valor:5000,Status:'Pago',Responsavel:'Família'},
      {ID:'demo-l2',Data:d(7),Tipo:'Saída',Descricao:'Mercado fictício',Categoria:'Mercado',Conta:'Conta Exemplo',FormaPagamento:'Débito',Valor:640.50,Status:'Pago',Responsavel:'Família'},
      {ID:'demo-l3',Data:d(10),Tipo:'Saída',Descricao:'Aluguel fictício',Categoria:'Moradia',Conta:'Conta Exemplo',FormaPagamento:'Pix',Valor:1500,Status:'Pago',Responsavel:'Família'},
      {ID:'demo-l4',Data:d(12),Tipo:'Saída',Descricao:'Combustível fictício',Categoria:'Transporte',Conta:'Conta Exemplo',FormaPagamento:'Crédito à vista',Valor:220,Status:'Pendente',Vencimento:d(20),Responsavel:'Família'},
      {ID:'demo-l5',Data:d(15),Tipo:'Saída',Descricao:'Cinema fictício',Categoria:'Lazer',Conta:'Conta Exemplo',FormaPagamento:'Pix',Valor:90,Status:'Pendente',Vencimento:d(18),Responsavel:'Família'}],
    Cartoes:[{ID:'demo-card1',Nome:'Cartão Exemplo',Emissor:'Banco Fictício',LimiteTotal:4000,DisponivelInicial:4000,DiaFechamento:3,DiaVencimento:10,Responsavel:'Família',Ativo:true}],
    ComprasCartao:[
      {ID:'demo-cc1',Data:d(8),DataCompra:d(8),Descricao:'Compra à vista fictícia',Categoria:'Mercado',CartaoID:'demo-card1',Valor:180,ValorTotal:180,ValorParcela:180,ParcelaAtual:1,TotalParcelas:1,Status:'Aberta',CompetenciaFatura:next,Responsavel:'Família'},
      {ID:'demo-cc2',Data:d(9),DataCompra:d(9),Descricao:'Eletro fictício parcelado',Categoria:'Moradia',CartaoID:'demo-card1',Valor:150,ValorTotal:900,ValorParcela:150,ParcelaAtual:2,TotalParcelas:6,Status:'Aberta',CompetenciaFatura:next,Responsavel:'Família'}],
    Faturas:[{ID:'demo-f1',CartaoID:'demo-card1',Competencia:next,ValorTotal:330,Vencimento:`${next}-10`,Status:'Aberta'}],
    Orcamentos:[{ID:'demo-o1',Categoria:'Mercado',Nome:'Mercado',Mes:ym,Limite:900},{ID:'demo-o2',Categoria:'Lazer',Nome:'Lazer',Mes:ym,Limite:300}],
    OrcamentoFontes:[{ID:'demo-of1',OrcamentoID:'demo-o1',TipoFonte:'Conta',FonteID:'demo-c1',NomeFonte:'Conta Exemplo',Limite:600,Ativo:true},
                     {ID:'demo-of2',OrcamentoID:'demo-o1',TipoFonte:'Cartao',FonteID:'demo-card1',NomeFonte:'Cartão Exemplo',Limite:300,Ativo:true},
                     {ID:'demo-of3',OrcamentoID:'demo-o2',TipoFonte:'Conta',FonteID:'demo-c1',NomeFonte:'Conta Exemplo',Limite:200,Ativo:true},
                     {ID:'demo-of4',OrcamentoID:'demo-o2',TipoFonte:'Cartao',FonteID:'demo-card1',NomeFonte:'Cartão Exemplo',Limite:100,Ativo:true}],
    OrcamentoCategorias:[{ID:'demo-oc1',OrcamentoID:'demo-o1',Categoria:'Mercado'},{ID:'demo-oc2',OrcamentoID:'demo-o2',Categoria:'Lazer'}],
    Transferencias:[], Importacoes:[], Recorrentes:[{ID:'demo-r1',Descricao:'Internet fictícia',Tipo:'Saída',Categoria:'Moradia',Conta:'Conta Exemplo',FormaPagamento:'Débito',Valor:119.90,DiaVencimento:15,Frequencia:'Mensal',Ativo:true,Responsavel:'Família'}],
    Metas:[{ID:'demo-m1',Nome:'Viagem fictícia',ValorAlvo:6000,ValorAtual:1800,DataAlvo:shiftMonth(ym,8)+'-01',Conta:'Poupança Exemplo'}],
    RegrasCategoria:[{ID:'demo-rg1',Padrao:'mercado',Valor:'mercado',Categoria:'Mercado',Ativo:true},{ID:'demo-rg2',Padrao:'cinema',Valor:'cinema',Categoria:'Lazer',Ativo:true}], OrcamentoHistorico:[], PatrimonioHistorico:[]
  };
}
function loadDemo(){
  try { const raw = JSON.parse(lsGet(LS.demo) || 'null'); if (raw) { state = {...emptyState(), ...raw}; return; } } catch {}
  state = demoData(); saveDemo();
}
function saveDemo(){ lsSet(LS.demo, JSON.stringify(state)); }

// ---------- Supabase REST ----------
async function sbFetch(path, opts={}, tentouRefresh=false){
  const cfg = getConfig(); const ses = getSession();
  assertConfigSegura(cfg);
  let res;
  try {
    res = await fetchComTimeout(cfg.url.replace(/\/$/,'') + path, { ...opts, headers:{ apikey:cfg.anonKey, Authorization:'Bearer '+(ses?.access_token||cfg.anonKey), 'Content-Type':'application/json', ...(opts.headers||{}) } });
  } catch (e) { throw new Error('Sem conexão com o banco. Confira a internet e tente de novo.'); }
  if (res.status === 401 && ses?.refresh_token && !tentouRefresh){
    lsSet(LS.session, JSON.stringify({ ...ses, expires_at: 0 }));
    await sbRefreshIfNeeded();
    return sbFetch(path, opts, true);
  }
  if (!res.ok){ let msg = res.status + ''; try { const j = await res.json(); msg = j.message || j.msg || j.hint || msg; } catch {}
    if (/importacao_id|importacoes/.test(msg) && /column|relation|schema cache/.test(msg))
      msg += ' — falta rodar supabase/importacoes.sql no SQL Editor do Supabase.';
    throw new Error(msg); }
  if (res.status === 204) return null;
  const txt = await res.text(); return txt ? JSON.parse(txt) : null;
}
async function sbLogin(email, password){
  const cfg = getConfig(); assertConfigSegura(cfg);
  const res = await fetchComTimeout(cfg.url.replace(/\/$/,'') + '/auth/v1/token?grant_type=password', {
    method:'POST', headers:{ apikey:cfg.anonKey, 'Content-Type':'application/json' },
    body: JSON.stringify({ email, password }) });
  const j = await res.json().catch(()=>({}));
  if (!res.ok) throw new Error(j.error_description || j.msg || 'Falha no login ('+res.status+')');
  lsSet(LS.session, JSON.stringify({ access_token:j.access_token, refresh_token:j.refresh_token, expires_at:Date.now()+(j.expires_in||3600)*1000, email:j.user?.email||email }));
  userEmail = j.user?.email || email;
}
async function sbRefreshIfNeeded(){
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
  const ses = getSession(); const cfg = getConfig();
  if (!ses?.refresh_token || !cfg || Date.now() < (ses.expires_at||0) - 60000) return;
  assertConfigSegura(cfg);
  const res = await fetchComTimeout(cfg.url.replace(/\/$/,'') + '/auth/v1/token?grant_type=refresh_token', {
    method:'POST', headers:{ apikey:cfg.anonKey, 'Content-Type':'application/json' }, body: JSON.stringify({ refresh_token: ses.refresh_token }) });
  const j = await res.json().catch(()=>({}));
  if (!res.ok) throw new Error('Sessão expirada. Faça login novamente.');
  lsSet(LS.session, JSON.stringify({ access_token:j.access_token, refresh_token:j.refresh_token, expires_at:Date.now()+(j.expires_in||3600)*1000, email:ses.email }));
  })().finally(() => { refreshPromise = null; });
  return refreshPromise;
}
function itemToRow(item, col){
  const row = {};
  for (const [k,v] of Object.entries(item)){
    if (k.startsWith('_') || v === undefined) continue;
    let campo = k;
    if (col === 'ComprasCartao' && k === 'Data') campo = 'DataCompra';
    if (col === 'RegrasCategoria' && k === 'Padrao') campo = 'Valor';
    const coluna = TO_DB[campo]; if (!coluna) continue;
    row[coluna] = v == null || v === '' ? null
      : NUM_FIELDS.has(campo) ? amount(v) : v;
  }
  if (col === 'ComprasCartao' && item.Data && !row.data_compra) row.data_compra = item.Data;
  const cfg = getConfig();
  const hh = item._household || cfg?.householdId;
  if (hh) row.household_id = hh;
  return sanitizeRowForDb(TABLES[col] || '', row);
}
async function descobrirHousehold(){
  const cfg = getConfig();
  const membros = await sbFetch('/rest/v1/household_members?select=household_id');
  if (!membros?.length)
    throw new Error('Seu login ainda não está ligado à família. Rode o bloco de setup no Supabase.');
  const ids = membros.map(m => m.household_id);
  // Household salvo no aparelho só vale se ESTE login for membro dele
  // (trocar de login no mesmo celular não pode gravar na família antiga).
  const escolhido = cfg?.householdId && ids.includes(cfg.householdId) ? cfg.householdId
    : ids.length === 1 ? ids[0] : null;
  if (!escolhido)
    throw new Error('Seu login pertence a mais de uma família. Informe o Household ID em Administração > Configurar Supabase.');
  if (cfg && cfg.householdId !== escolhido) {
    cfg.householdId = escolhido; lsSet(LS.config, JSON.stringify(cfg));
  }
  return escolhido;
}
async function sbLoadAll(){
  if (carregandoDados) return;
  carregandoDados = true;
  try {
  await sbRefreshIfNeeded();
  // household obrigatório nas escritas (RLS): descobre pelo login se não configurado
  await descobrirHousehold();
  const next = emptyState();
  importacoesIndisponivel = false;
  for (const col of COLLECTIONS){
    // PostgREST limita 1000 linhas por resposta: paginar sempre
    const rows = [];
    try {
      for (let offset = 0; ; offset += 1000){
        const lote = await sbFetch(`/rest/v1/${TABLES[col]}?select=*&order=created_at.asc,id.asc&limit=1000&offset=${offset}`);
        rows.push(...(lote || []));
        if (!lote || lote.length < 1000) break;
      }
    } catch (e) {
      if (col !== 'Importacoes') throw e;
      importacoesIndisponivel = true; // SQL de lotes ainda não rodado
    }
    next[col] = rows.map(r => rowToItem(r, col));
  }
  state = next; cacheAt = new Date().toISOString();
  lsSet(LS.cache, JSON.stringify({ at: cacheAt, state }));
  // status do espelho diário banco -> planilha; falha aqui é visível, nunca silenciosa
  try {
    const rows = await sbFetch('/rest/v1/sync_status?select=*&order=executado_em.desc&limit=1');
    syncStatus = rows?.[0] || { status: 'nunca', detalhe: 'Nenhuma sincronização registrada ainda: a planilha está com os dados da migração e os alertas das 08h/18h não mostram os lançamentos novos do app.' };
  } catch (e) {
    // permission denied / tabela ausente = espelho ainda não configurado.
    // O aviso fica VISÍVEL na tela inicial (syncBanner) até a primeira
    // sincronização dar certo — falha/atraso do espelho nunca é silencioso.
    const naoConfigurado = /permission denied|does not exist|schema cache|404/i.test(e.message || '');
    syncStatus = naoConfigurado
      ? { status: 'nao_configurado', detalhe: 'Espelho diário para a planilha ainda não ativado: falta instalar o script de sincronização na planilha e ligar o gatilho diário (configuração única). Enquanto isso, a planilha e os alertas das 08h/18h não mostram os lançamentos novos do app.' }
      : { status: 'erro', detalhe: 'Não consegui ler o status da sincronização: ' + e.message };
  }
  } finally { carregandoDados = false; }
}
function syncCard(){
  if (mode === 'demo') return `<section class="card"><h2>Espelho na planilha Google</h2>
    <p class="muted">No modo demo não há sincronização. No modo real, todo dia no fim do dia o banco atualiza a planilha como segundo banco/backup — a fonte principal é o banco, a planilha é espelho de leitura.</p></section>`;
  const st = syncStatus || { status: 'desconhecido', detalhe: 'Status ainda não carregado.' };
  const quando = st.executado_em ? new Date(st.executado_em).toLocaleString('pt-BR') : '—';
  const atrasada = st.status === 'ok' && st.executado_em &&
    (Date.now() - Date.parse(st.executado_em)) > 36 * 3600 * 1000;
  const discreto = ['nunca', 'nao_configurado', 'desconhecido'].includes(st.status);
  const cls = st.status === 'ok' && !atrasada ? 'pos' : (discreto ? 'muted' : 'neg');
  const titulo = st.status === 'ok'
    ? (atrasada ? '⚠ Espelho da planilha atrasado' : '✓ Espelho da planilha em dia')
    : discreto ? 'Espelho da planilha ainda não configurado'
    : '⚠ Sincronização com a planilha falhou';
  return `<section class="card"><h2>Espelho na planilha Google</h2>
    <p class="${cls}"><strong>${titulo}</strong></p>
    <p class="muted">Última sincronização: ${esc(quando)}${st.registros != null ? ' · ' + esc(st.registros) + ' registros espelhados' : ''}</p>
    ${st.detalhe ? `<p class="muted">${esc(st.detalhe)}</p>` : ''}
    <p class="muted">Fonte principal: banco de dados. A planilha é espelho/backup atualizado todo dia no fim do dia — não edite os dados por ela.</p></section>`;
}
function syncBanner(){
  if (mode !== 'supabase' || !syncStatus) return '';
  const atrasada = syncStatus.status === 'ok' && syncStatus.executado_em &&
    (Date.now() - Date.parse(syncStatus.executado_em)) > 36 * 3600 * 1000;
  if (syncStatus.status === 'ok' && !atrasada) return '';
  // 'desconhecido' = status ainda não carregou: sem banner para não piscar
  // um aviso falso durante o carregamento. Todos os outros estados
  // (erro, atrasado, nunca rodou, não configurado) mostram o banner até
  // a primeira sincronização bem-sucedida — nunca silencioso.
  if (syncStatus.status === 'desconhecido') return '';
  const rotulo = syncStatus.status === 'nunca' ? 'nunca rodou'
    : syncStatus.status === 'nao_configurado' ? 'ainda não ativado'
    : atrasada ? 'atrasado' : 'com falha';
  return `<section class="card" role="alert"><p class="neg"><strong>⚠ Espelho da planilha ${rotulo}</strong></p>
    <p class="muted">${esc(syncStatus.detalhe || 'Confira em Mais > Espelho na planilha Google.')}</p></section>`;
}
function loadCache(){
  try { const c = JSON.parse(lsGet(LS.cache) || 'null'); if (c?.state){ state = {...emptyState(), ...c.state};
    // cache gravado antes da correção do mapeamento: Valor veio como Padrao
    for (const [col, itens] of Object.entries(state))
      if (col !== 'RegrasCategoria' && Array.isArray(itens))
        itens.forEach(it => { if (it && it.Valor == null && it.Padrao != null && isFinite(amount(it.Padrao))) it.Valor = amount(it.Padrao); });
    cacheAt = c.at; return true; } } catch {}
  return false;
}
// CRUD otimista com rollback
let avisouColunaNova = false;
async function sbWriteComFallback(path, opts){
  try { return await sbFetch(path, opts); }
  catch(e) {
    // Banco ainda sem compras_cartao.status / metas.conta (SQL da auditoria
    // 2026-12-16 não rodado): grava sem essas colunas e avisa, em vez de
    // travar a compra/meta. Depois do SQL, passa a persistir normalmente.
    if (!/status|conta/.test(e.message || '') ||
        !/column|schema cache/.test(e.message || '')) throw e;
    const corpo = JSON.parse(opts.body || '{}');
    if (!('status' in corpo) && !('conta' in corpo)) throw e;
    delete corpo.status; delete corpo.conta;
    const rows = await sbFetch(path, { ...opts, body: JSON.stringify(corpo) });
    if (!avisouColunaNova){ avisouColunaNova = true;
      toast('Gravado, mas o banco ainda não tem as colunas novas (status da compra/conta da meta). Rode supabase/correcao-auditoria-2026-12-16.sql no Supabase.', true); }
    return rows;
  }
}
async function persist(col, item, op){
  if (mode === 'demo'){ saveDemo(); return; }
  await sbRefreshIfNeeded();
  const table = TABLES[col];
  if (op === 'insert'){
    if (!item._household && !getConfig()?.householdId) item._household = await descobrirHousehold();
    const rows = await sbWriteComFallback(`/rest/v1/${table}`, { method:'POST', headers:{ Prefer:'return=representation' }, body: JSON.stringify(itemToRow(item, col)) });
    if (!rows?.length) throw new Error('O banco não confirmou a gravação. Atualize e confira antes de repetir.');
    item._uuid = rows[0].id; item._household = rows[0].household_id; item._updated = rows[0].updated_at || null;
  } else if (op === 'update'){
    if (!item._uuid) throw new Error('Registro sem id do servidor.');
    const filtroVersao = item._updated ? `&updated_at=eq.${encodeURIComponent(item._updated)}` : '';
    const rows = await sbWriteComFallback(`/rest/v1/${table}?id=eq.${encodeURIComponent(item._uuid)}${filtroVersao}`, { method:'PATCH', headers:{ Prefer:'return=representation' }, body: JSON.stringify(itemToRow(item, col)) });
    if (!rows?.length) throw new Error('Este registro mudou ou foi excluído em outro aparelho. Atualize a tela e tente de novo.');
    item._updated = rows[0].updated_at || item._updated;
  } else if (op === 'delete'){
    if (!item._uuid) throw new Error('Registro sem id do servidor.');
    const rows = await sbFetch(`/rest/v1/${table}?id=eq.${encodeURIComponent(item._uuid)}`, { method:'DELETE', headers:{ Prefer:'return=representation' } });
    if (!rows?.length) throw new Error('Este registro já não existia no banco. Atualize a tela.');
  }
  cacheAt = new Date().toISOString();
  lsSet(LS.cache, JSON.stringify({ at: cacheAt, state }));
}
async function mutate(col, op, item, apply){
  const snapshot = JSON.stringify(state[col]);
  apply(); render();
  try { await persist(col, item, op); toast(op==='delete' ? 'Excluído.' : 'Salvo.'); }
  catch(e){
    if (mode === 'supabase'){ try { await sbLoadAll(); } catch { state[col] = JSON.parse(snapshot); } }
    else state[col] = JSON.parse(snapshot);
    render();
    toast('Erro ao salvar (confira os dados recarregados): ' + e.message, true); throw e; }
}

async function mutateMany(alteracoes, msg){
  const snapshot = JSON.stringify(state);
  render();
  try {
    for (const a of alteracoes || []) await persist(a.colecao, a.item, a.op);
    toast(msg || 'Salvo.');
  } catch(e){
    // gravação parcial no servidor é possível: recarrega a verdade do banco
    if (mode === 'supabase'){ try { await sbLoadAll(); } catch {} }
    else state = JSON.parse(snapshot);
    render();
    toast('Erro ao salvar — confira os dados recarregados: ' + e.message, true); throw e; }
}
async function baixarArquivo(nome, texto){
  const blob = new Blob([texto], { type:'text/csv;charset=utf-8' });
  try {
    const arquivo = new File([blob], nome, { type:'text/csv' });
    if (navigator.canShare && navigator.canShare({ files:[arquivo] }) &&
        /iPhone|iPad/.test(navigator.userAgent || '')) {
      await navigator.share({ files:[arquivo], title:nome }); return;
    }
  } catch(e) { if (e && e.name === 'AbortError') return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = nome; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href), 2000);
}

// ---------- render ----------
// Menus e telas na mesma ordem/nomes da v2 (pedido do Bryan: layout antigo).
const NAV_GROUPS = [
  ['ANÁLISE', [['dashboard','▦ Dashboard'],['contasapagar','◷ Contas a pagar'],['relatorios','▤ Relatórios']]],
  ['FINANCEIRO', [['extratos','▤ Extratos'],['importacoes','⇧ Importações'],['lancamentos','⇄ Lançamentos'],
    ['orcamentos','◎ Orçamentos'],['transferencias','⇆ Transferências'],['cartoes','▣ Cartões de crédito'],
    ['recorrentes','↻ Recorrentes'],['metas','◎ Metas']]],
  ['ADMINISTRATIVO', [['contas','▣ Contas'],['categorias','▧ Categorias'],
    ['regras','⚙ Regras de categoria'],['admin','🛡 Administração']]]
];
const TITLES = { dashboard:'Dashboard financeiro', extratos:'Extratos por conta', importacoes:'Importações de extratos',
  lancamentos:'Lançamentos', contas:'Contas e saldos', categorias:'Categorias', orcamentos:'Orçamentos',
  transferencias:'Transferências', cartoes:'Cartões de crédito', contasapagar:'Contas a pagar',
  recorrentes:'Recorrentes', metas:'Metas', relatorios:'Relatórios', regras:'Regras de categoria', admin:'Administração' };
const SUBTITLES = { dashboard:'Acompanhe a saúde financeira da família.',
  extratos:'Consulte o saldo e as movimentações de cada conta, organizadas por dia.',
  importacoes:'Importe arquivos bancários e confira os dados antes de gravar.',
  lancamentos:'Entradas e saídas.', contas:'Contas bancárias e carteiras.', categorias:'Organize suas categorias.',
  orcamentos:'Limites mensais por categoria, divididos entre débito e crédito.',
  transferencias:'Movimentações entre contas.', cartoes:'Cartões, faturas e compras.',
  contasapagar:'O que pagar primeiro com o saldo disponível.', recorrentes:'Despesas e receitas que se repetem.',
  metas:'Objetivos de poupança e quitação de dívidas.', relatorios:'Consolidados, evolução e exportação.',
  regras:'Categorias automáticas na importação.', admin:'Diagnóstico, espelho na planilha e configuração.' };
function bar(pct, over){ const p = Math.min(100, Math.max(0, amount(pct))); return `<div class="bar ${over||pct>100?'over':pct>=80?'mid':''}" role="progressbar" aria-valuenow="${Math.round(p)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${p}%"></i></div>`; }
function monthBar(){
  return `<div class="toolbar" role="group" aria-label="Mês">
    <button class="btn small" data-act="prev-month" aria-label="Mês anterior">‹</button>
    <strong style="align-self:center">${fmtMonth(month)}</strong>
    <input type="month" id="global-month" value="${esc(month)}" aria-label="Escolher mês" style="width:auto">
    <button class="btn small" data-act="next-month" aria-label="Próximo mês">›</button>
    ${mode==='supabase' ? `<button class="btn small" data-act="refresh">↻ Atualizar</button><span class="muted">${cacheAt ? 'atualizado ' + new Date(cacheAt).toLocaleString('pt-BR') : ''}</span>` : ''}
  </div>`;
}
function render(){
  if (!mode) return renderGate();
  const views = { dashboard:vInicio, contasapagar:vContasPagar, relatorios:vRelatorios,
    extratos:vExtratos, importacoes:vImportacoes, lancamentos:vLancamentos, orcamentos:vOrcamentos,
    transferencias:vTransferencias, cartoes:vCartao, recorrentes:vRecorrentes, metas:vMetas,
    contas:vContas, categorias:vCategorias, regras:vRegras, admin:vAdmin };
  if (!views[view]) view = 'dashboard';
  $app.innerHTML = `
  <header class="topbar">
    <button class="hamburger" data-act="toggle-menu" aria-label="Abrir menu" aria-expanded="${sidebarOpen}">☰</button>
    <div class="brand">NOSSO FINANCEIRO<small>GESTÃO FINANCEIRA FAMILIAR</small></div>
    <div class="spacer"></div>
    <span class="top-note">${mode==='demo' ? 'MODO DEMO — dados fictícios' : esc(userEmail || 'conectado')}</span>
    ${mode==='supabase' ? '<button class="btn" data-act="refresh" aria-label="Atualizar">↻</button>' : ''}
    <button class="btn" data-act="logout">Sair</button>
  </header>
  <div class="layout">
    <aside class="sidebar ${sidebarOpen?'open':''}">
      <button class="sidebar-close" data-act="toggle-menu" aria-label="Fechar menu">✕</button>
      ${NAV_GROUPS.map(([cap,items]) => `<div class="nav-caption">${cap}</div>` +
        items.map(([id,label]) => `<button class="nav-btn ${view===id?'active':''}" data-nav="${id}">${label}</button>`).join('')).join('')}
    </aside>
    <div class="sidebar-overlay ${sidebarOpen?'show':''}" data-act="toggle-menu"></div>
    <main class="main">
      <div class="page-head">
        <div><h1 class="page-title">${TITLES[view]}</h1>
        <div class="page-subtitle">${SUBTITLES[view]}</div></div>
        <button class="btn btn-primary" data-act="new-lanc">＋ Novo lançamento</button>
      </div>
      ${monthBar()}${views[view]()}
    </main>
  </div>`;
}
function renderGate(){
  const cfg = getConfig(); const ses = getSession();
  $app.innerHTML = `
  <header class="topbar">
    <div class="brand">NOSSO FINANCEIRO<small>GESTÃO FINANCEIRA FAMILIAR</small></div>
  </header>
  <section id="login">
    <h1>Bem-vindo!</h1>
    <p>Entre com seu e-mail e senha para acessar o Nosso Financeiro.</p>
    ${cfg ? `<form id="login-form">
      <div class="auth-field"><label>E-mail</label>
        <input name="email" type="email" autocomplete="username" required value="${esc(ses?.email||'')}"></div>
      <div class="auth-field"><label>Senha</label>
        <input name="password" type="password" autocomplete="current-password" required placeholder="Sua senha"></div>
      <button class="btn btn-primary" style="width:100%;margin-top:17px">ENTRAR</button></form>`
      : '<p>Supabase ainda não configurado neste aparelho.</p>'}
    <div class="auth-actions">
      <button class="btn" data-act="enter-demo">Modo demo</button>
      <button class="btn" data-act="open-config">Configurar</button>
    </div>
    <div id="authStatus">Administrador: BRYAN</div>
  </section>`;
  document.getElementById('login-form')?.addEventListener('submit', async (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    const btn = e.target.querySelector('button'); if (btn) btn.disabled = true;
    try { await sbLogin(f.get('email'), f.get('password'));
      await sbLoadAll();
      mode='supabase'; lsSet(LS.mode, mode); render(); toast('Conectado.'); }
    catch(err){ lsDel(LS.session); lsDel(LS.mode); lsDel(LS.cache); mode=''; state=emptyState(); render(); toast(err.message, true); }
  });
}

// ---------- Início ----------
function vInicio(){
  const s = safe(()=>summary(state, month), {});
  const internosDash = safe(()=>detectarMovimentosInternos(state), { ids:new Set() });
  const balances = safe(()=>accountBalances(state), []);
  const saldo = balances.filter(c=>c.Ativa).reduce((a,b)=>a+amount(b.SaldoAtual),0);
  const budgets = safe(()=>budgetSummary(state, month), []);
  const alerts = safe(()=>budgetAlerts(state, month, todayISO()), []);
  const plan = safe(()=>paymentPlan(state, todayISO(), 30), []).slice(0,6);
  const fc = safe(()=>forecastMonths(state, todayISO(), 3), []);
  const recentes = state.Lancamentos.slice().sort((a,b)=>String(b.Data).localeCompare(String(a.Data))).slice(0,8);
  const maxES = Math.max(amount(s.entradas), amount(s.saidas), 1);
  return `${syncBanner()}
  <div class="metrics">
    <div class="metric-card blue"><div class="metric-top">Saldo total das contas</div><div class="metric-value">${fmt(saldo)}</div></div>
    <div class="metric-card green"><div class="metric-top">Entradas no mês</div><div class="metric-value pos">${fmt(s.entradas)}</div></div>
    <div class="metric-card red"><div class="metric-top">Saídas no mês</div><div class="metric-value neg">${fmt(s.saidas)}</div></div>
    <div class="metric-card amber"><div class="metric-top">Resultado do mês</div><div class="metric-value ${amount(s.resultado)>=0?'pos':'neg'}">${fmt(s.resultado)}</div></div>
    <div class="metric-card blue"><div class="metric-top">Disponibilidade</div><div class="metric-value">${fmt(s.disponibilidade ?? saldo)}</div></div>
    <div class="metric-card amber"><div class="metric-top">A pagar</div><div class="metric-value warn">${fmt(s.aPagar)}</div></div>
    <div class="metric-card green"><div class="metric-top">A receber</div><div class="metric-value">${fmt(s.aReceber)}</div></div>
  </div>
  ${amount(s.entreContasProprias) > 0 ? `<p class="muted" style="margin:0 4px 12px">⇆ entre contas próprias: ${fmt(s.entreContasProprias)} neste mês (fora dos totais)</p>` : ''}
  <section class="card"><h2>Assistente financeiro</h2>
  ${alerts.length ? alerts.map(a=>`<div class="alert ${esc(a.nivel)}"><strong>${esc(a.titulo)}</strong><div class="muted">${esc(a.detalhe)}</div></div>`).join('')
    : '<p class="muted">Nenhum alerta de orçamento neste mês.</p>'}</section>
  <div class="content-grid">
    <section class="card"><h2>Entradas x Saídas</h2>
      <div class="chart-area">
        <div class="chart-bar in" style="height:${Math.max(4, amount(s.entradas)/maxES*100)}%"></div>
        <div class="chart-bar out" style="height:${Math.max(4, amount(s.saidas)/maxES*100)}%"></div>
      </div>
      <div class="chart-labels"><span>Entradas<br><strong class="pos">${fmt(s.entradas)}</strong></span>
      <span>Saídas<br><strong class="neg">${fmt(s.saidas)}</strong></span></div>
    </section>
    <section class="card"><h2>Contas a pagar e receber</h2>
      ${plan.length ? plan.map(p=>`<div class="row"><div><div class="t">${esc(p.descricao)}</div><div class="s">${fmtDate(p.vencimento)} · ${esc(p.origem||'')} ${p.atrasado?'<span class="neg">· atrasado</span>':''}</div></div><div class="amt">${fmt(p.valor)}</div></div>`).join('')
        : '<p class="empty">Nada vencendo nos próximos 30 dias.</p>'}
      <div style="margin-top:12px"><button class="btn" data-nav="contasapagar">Planejar e pagar contas →</button></div>
    </section>
  </div>
  <section class="card"><h2>Orçamentos do mês — quanto ainda posso gastar</h2>
    ${budgets.length ? budgets.map(b=>budgetRow(b)).join('') : '<p class="empty">Nenhum orçamento neste mês.</p>'}
    <button class="btn small" data-nav="orcamentos">Ver orçamentos</button></section>
  <section class="card"><h2>Previsão — próximos 3 meses</h2>
    ${fc.length ? fc.map(m=>`<div class="row"><div><div class="t">${fmtMonth(m.mes)}</div><div class="s">entradas ${fmt(m.entradasPrevistas)} · saídas ${fmt(m.saidasPrevistas)} · faturas ${fmt(m.faturas)}</div></div><div class="amt ${amount(m.saldoProjetado)>=0?'pos':'neg'}">${fmt(m.saldoProjetado)}</div></div>`).join('') : '<p class="empty">Sem previsão disponível.</p>'}
    <button class="btn small" data-nav="contasapagar">Ver previsão completa</button></section>
  <section class="card"><h2>Últimos lançamentos</h2>
    ${recentes.length ? recentes.map(l=>`<div class="row"><div><div class="t">${esc(l.Descricao||'(sem descrição)')}</div>
      <div class="s">${fmtDate(l.Data)} · ${esc(l.Categoria||'—')} · ${esc(l.Conta||'—')} · <span class="chip">${esc(l.Status||'')}</span>${l.ID && internosDash.ids.has(String(l.ID)) ? ' · <span class="chip">entre contas</span>' : ''}</div></div>
      <div class="amt ${l.Tipo==='Entrada'?'pos':l.Tipo==='Saída'?'neg':''}">${l.Tipo==='Saída'?'−':l.Tipo==='Entrada'?'+':''}${fmt(l.Valor)}</div></div>`).join('')
      : '<p class="empty">Nenhum lançamento ainda.</p>'}
    <button class="btn small" data-nav="lancamentos">Ver todos</button></section>`;
}
function budgetRow(b){
  const pct = amount(b.Percentual);
  const fontes = b.Fontes || [];
  // Limites individuais pedidos pelo Bryan: saldo (débito/conta) e crédito
  // (cartão) separados, cada um com limite, usado e restante — além do total.
  const grupo = (tipo, titulo) => {
    const fs = fontes.filter(f => f.TipoFonte === tipo);
    const limite = fs.reduce((a,f)=>a+amount(f.Limite),0);
    const usado = fs.reduce((a,f)=>a+amount(f.Utilizado),0);
    const pend = fs.reduce((a,f)=>a+amount(f.Pendente),0);
    const restam = limite - usado - pend;
    const p = limite > 0 ? (usado + pend) / limite * 100 : 0;
    return `<div class="budget-source-box ${tipo === 'Cartao' ? 'credito' : 'saldo'}">
      <div class="row" style="border:0;padding:0"><div><div class="t">${titulo}</div>
      <div class="s">${fs.length ? 'limite <strong>' + fmt(limite) + '</strong> · usado ' + fmt(usado) +
        (pend ? ' · pendente ' + fmt(pend) : '') : 'sem limite cadastrado'}</div></div>
      <div class="amt ${restam < 0 ? 'neg' : ''}">${fs.length ? p.toFixed(0) + '%<div class="s">restam ' + fmt(restam) + '</div>' : '—'}</div></div>
      ${fs.length ? bar(p, restam < 0) : ''}
      ${fs.map(f=>`<div class="row" style="border:0;padding:2px 0"><span class="s">${esc(f.NomeFonte || titulo)}: limite ${fmt(f.Limite)} · usado ${fmt(f.Utilizado)}${amount(f.Pendente) ? ' · pendente ' + fmt(f.Pendente) : ''}</span><span class="s">restam ${fmt(f.Disponivel)} (${amount(f.Percentual).toFixed(0)}%)</span></div>`).join('')}
    </div>`;
  };
  return `<div style="padding:8px 0;border-bottom:1px solid var(--line)">
    <div class="row" style="border:0;padding:0"><div><div class="t">${esc(b.Categoria || (b.Categorias||[]).join(', ') || 'Orçamento')}</div>
    <div class="s">total: usado ${fmt(b.Utilizado)} de ${fmt(b.Limite)}${amount(b.Pendente)?' · pendente '+fmt(b.Pendente):''}${amount(b.ComprometidoFuturo)?' · comprometido futuro '+fmt(b.ComprometidoFuturo):''}</div></div>
    <div class="amt ${b.Excedido?'neg':''}">${pct.toFixed(0)}%<div class="s">restam ${fmt(b.Disponivel)}</div></div></div>
    ${bar(pct, b.Excedido)}
    <div class="budget-sources">
      ${grupo('Conta', '🏦 Saldo (débito)')}
      ${grupo('Cartao', '💳 Crédito')}
    </div>
    ${b.FontesDivergemDoTotal
      ? `<div class="s" style="margin-top:6px">⚠ saldo + crédito somam ${fmt(b.SomaFontes)}, diferente do limite total ${fmt(b.Limite)} — transferência antiga mexeu só no total. Ajuste em Editar orçamento.</div>` : ''}
    ${amount(b.SemFonte?.Utilizado) || amount(b.SemFonte?.Pendente)
      ? `<div class="s" style="margin-top:6px">⚠ gasto sem fonte vinculada: ${fmt(amount(b.SemFonte.Utilizado) + amount(b.SemFonte.Pendente))} (conta no total, fora dos limites individuais)</div>` : ''}
  </div>`;
}

// ---------- filtros das listas ----------
const ORDENACOES = [['data-desc','Mais recentes'],['data-asc','Mais antigos'],['valor-desc','Maior valor'],['valor-asc','Menor valor'],['descricao-az','Descrição A–Z']]
  .map(([value,label]) => ({ value, label }));
const unicos = (vals) => sortPt([...new Set(vals.filter(Boolean))]);
function filtroSelect(id, grupo, campo, rotulo, opcoes, valor){
  return `<select id="${id}" data-${grupo}="${campo}" aria-label="Filtrar por ${rotulo}" title="${rotulo}">
    <option value="">${rotulo}: todos</option>${optionsHTML(opcoes, valor)}</select>`;
}
function filtroValor(id, grupo, campo, rotulo, valor){
  return `<input id="${id}" data-${grupo}="${campo}" inputmode="decimal" placeholder="${rotulo} (R$)"
    value="${esc(valor)}" aria-label="${rotulo} em reais" title="${rotulo} (R$)">`;
}

// ---------- Lançamentos ----------
function vLancamentos(){
  const list = filterLancamentos(state.Lancamentos, { ...lf, mes: month });
  // pares entre contas próprias: visíveis na lista (com selo), fora dos totais
  const internos = safe(()=>detectarMovimentosInternos(state), { ids:new Set(), pares:[] });
  const ehInterno = l => !!(l.ID && internos.ids.has(String(l.ID)));
  const totE = list.filter(l=>l.Tipo==='Entrada' && !ehInterno(l)).reduce((a,l)=>a+amount(l.Valor),0);
  const totS = list.filter(l=>l.Tipo==='Saída' && !ehInterno(l)).reduce((a,l)=>a+amount(l.Valor),0);
  const idsLista = new Set(list.map(l=>String(l.ID||'')));
  const paresLista = (internos.pares||[]).filter(p=>idsLista.has(p.saidaId) || idsLista.has(p.entradaId));
  const totInterno = paresLista.reduce((a,p)=>a+amount(p.valor),0);
  const periodo = lf.de || lf.ate;
  return `<div class="toolbar">
      <button class="btn primary" data-act="new-lanc">+ Novo</button>
      <button class="btn" data-act="new-transfer">⇆ Transferir entre contas</button>
      <button class="btn ghost" data-act="extrato">Extrato da conta</button></div>
  <section class="card"><h2>Filtros</h2><div class="filterbar">
      <input class="grow" id="search" type="search" placeholder="Buscar descrição, categoria, conta…" value="${esc(lf.busca)}" aria-label="Buscar lançamentos">
      ${filtroSelect('filter-tipo','lf','tipo','Tipo',['Entrada','Saída','Transferência'],lf.tipo)}
      ${filtroSelect('filter-status','lf','status','Status',unicos(state.Lancamentos.map(l=>l.Status)),lf.status)}
      ${filtroSelect('filter-categoria','lf','categoria','Categoria',unicos([...cats(), ...state.Lancamentos.map(l=>l.Categoria)]),lf.categoria)}
      ${filtroSelect('filter-conta','lf','conta','Conta',unicos([...contas(), ...state.Lancamentos.map(l=>l.Conta)]),lf.conta)}
      ${filtroSelect('filter-responsavel','lf','responsavel','Responsável',unicos([...responsaveis(), ...state.Lancamentos.map(l=>l.Responsavel)]),lf.responsavel)}
      ${filtroSelect('filter-forma','lf','forma','Forma de pagamento',unicos([...FORMAS_PAGAMENTO, ...state.Lancamentos.map(l=>l.FormaPagamento)]),lf.forma)}
      ${filtroValor('filter-valor-min','lf','valorMin','Valor mínimo',lf.valorMin)}
      ${filtroValor('filter-valor-max','lf','valorMax','Valor máximo',lf.valorMax)}
      <label class="filtro-data">De<input id="filter-de" data-lf="de" type="date" value="${esc(lf.de)}" aria-label="Data inicial do período"></label>
      <label class="filtro-data">Até<input id="filter-ate" data-lf="ate" type="date" value="${esc(lf.ate)}" aria-label="Data final do período"></label>
      <select id="filter-ordem" data-lf="ordem" aria-label="Ordenar lançamentos" title="Ordenação">${optionsHTML(ORDENACOES, lf.ordem)}</select>
      ${filtroAtivo(lf, LF_VAZIO) ? '<button class="btn ghost" data-act="clear-lanc-filters">Limpar filtros</button>' : ''}
    </div>
    <p class="muted" style="margin:10px 0 0">${list.length} lançamento(s) ${periodo ? 'no período escolhido' : 'em ' + fmtMonth(month)}${filtroAtivo(lf, LF_VAZIO) ? ' com os filtros' : ''} · entradas <strong class="pos">${fmt(totE)}</strong> · saídas <strong class="neg">${fmt(totS)}</strong> · resultado <strong>${fmt(totE-totS)}</strong>${paresLista.length ? ` · ⇆ entre contas próprias: ${fmt(totInterno)} (fora dos totais)` : ''}</p>
  </section>
  <section class="card">
  ${list.length ? list.map(l=>`<div class="row"><div><div class="t">${esc(l.Descricao||'(sem descrição)')}</div>
      <div class="s">${fmtDate(l.Data)} · ${esc(l.Categoria||'—')} · ${esc(l.Conta||'—')} · ${esc(l.FormaPagamento||'')}${l.Responsavel?' · '+esc(l.Responsavel):''} · <span class="chip">${esc(l.Status||'')}</span>${ehInterno(l)?' · <span class="chip">entre contas</span>':''}${l.Vencimento?' · vence '+fmtDate(l.Vencimento):''}</div></div>
    <div class="amt ${l.Tipo==='Entrada'?'pos':l.Tipo==='Saída'?'neg':''}">${l.Tipo==='Saída'?'−':l.Tipo==='Entrada'?'+':''}${fmt(l.Valor)}
      <div>${l.TransferenciaID || l.FaturaID ? ''
        : ['Pendente','A pagar','A receber'].includes(l.Status)
        ? `<button class="btn small" data-settle="${esc(l.ID)}">Baixar</button>`
        : ['Pago','Recebido'].includes(l.Status)
          ? `<button class="btn small ghost" data-unsettle="${esc(l.ID)}">Desfazer baixa</button>` : ''}
      <button class="btn small ghost" data-edit-lanc="${esc(l.ID)}">Editar</button>
      <button class="btn small ghost" data-del="Lancamentos:${esc(l.ID)}">Excluir</button></div></div></div>`).join('')
    : '<p class="empty">Nenhum lançamento com esses filtros.</p>'}</section>`;
}

// ---------- Orçamentos ----------
function vOrcamentos(){
  const budgets = safe(()=>budgetSummary(state, month), []);
  const alerts = safe(()=>budgetAlerts(state, month, todayISO()), []);
  const gastos = safe(()=>gastoPorCategoriaMes(state, month), {});
  return `<p class="muted">Regra da casa: crédito só entra no orçamento quando é <strong>à vista</strong>, no mês da compra. Compra parcelada conta <strong>zero</strong> no orçamento (só consome o limite do cartão).</p>
  ${alerts.map(a=>`<div class="alert ${esc(a.nivel)}"><strong>${esc(a.titulo)}</strong><div class="muted">${esc(a.detalhe)}</div></div>`).join('')}
  <section class="card"><h2>Orçamentos de ${fmtMonth(month)}</h2>
  ${budgets.length ? budgets.map(b=>budgetRow(b)).join('') : '<p class="empty">Nenhum orçamento cadastrado.</p>'}
  <div class="toolbar" style="margin-top:12px">
    <button class="btn primary" data-act="transfer-limite">⇄ Transferir limite</button>
    <button class="btn" data-act="new-orc">+ Novo orçamento</button>
    <button class="btn ghost" data-act="sugerir-orc">Sugerir pela média</button>
    <button class="btn ghost" data-act="share-orc">Compartilhar resumo</button></div>
  ${orcamentosMes().map(o=>`<div class="row"><div><div class="t">${esc(o.Categoria||o.Nome||'Orçamento')}</div><div class="s">limite ${fmt(o.Limite)}</div></div>
    <div><button class="btn small ghost" data-edit="Orcamentos:${esc(o.ID)}">Editar</button>
    <button class="btn small ghost" data-del="Orcamentos:${esc(o.ID)}">Excluir</button></div></div>`).join('')}
  </section>
  ${(state.OrcamentoHistorico||[]).length ? `<section class="card"><h2>Histórico de transferências de limite</h2>
  ${state.OrcamentoHistorico.slice().sort((a,b)=>String(b.DataAlteracao).localeCompare(String(a.DataAlteracao)))
    .filter((h,i,arr)=>{ const d = typeof h.DistribuicaoNovaJson === 'string' ? safe(()=>JSON.parse(h.DistribuicaoNovaJson),{}) : (h.DistribuicaoNovaJson||{});
      const k = [h.DataAlteracao,d.de,d.para,d.valor,d.tipo].join('|');
      return arr.findIndex(x=>{ const dd = typeof x.DistribuicaoNovaJson === 'string' ? safe(()=>JSON.parse(x.DistribuicaoNovaJson),{}) : (x.DistribuicaoNovaJson||{});
        return [x.DataAlteracao,dd.de,dd.para,dd.valor,dd.tipo].join('|') === k; }) === i; })
    .slice(0,10).map(h=>{
    const d = typeof h.DistribuicaoNovaJson === 'string' ? safe(()=>JSON.parse(h.DistribuicaoNovaJson),{}) : (h.DistribuicaoNovaJson||{});
    return `<div class="row"><div><div class="t">${esc(d.de||'')} → ${esc(d.para||'')} · ${esc(rotuloTipoLimite(d.tipo))}${d.paraTipo && d.paraTipo!==d.tipo ? ' → '+esc(rotuloTipoLimite(d.paraTipo)) : ''}</div>
    <div class="s">${fmtDate(String(h.DataAlteracao||'').slice(0,10))}${d.motivo?' · '+esc(d.motivo):''} · limite ${fmt(h.ValorTotalAnterior)} → ${fmt(h.ValorTotalNovo)}</div></div>
    <div class="amt">${fmt(d.valor)}</div></div>`;}).join('')}</section>` : ''}
  <section class="card"><h2>Gastos por categoria no mês</h2>
  ${Object.keys(gastos).length ? Object.entries(gastos).sort((a,b)=>amount(b[1])-amount(a[1])).map(([c,v])=>
    `<div class="row"><span>${esc(c)}</span><span class="amt">${fmt(v)}</span></div>`).join('') : '<p class="empty">Sem gastos no mês.</p>'}</section>`;
}

// ---------- Cartão ----------
function vCartao(){
  const cards = safe(()=>cardStates(state), state.Cartoes);
  const comprasFiltradas = filterComprasCartao(state.ComprasCartao, cf, state.Cartoes);
  const totCompras = comprasFiltradas.reduce((a,x)=>a+compraValorTotal(x),0);
  const totParcelas = comprasFiltradas.reduce((a,x)=>a+amount(x.ValorParcela ?? x.Valor),0);
  const nAvista = comprasFiltradas.filter(x=>amount(x.TotalParcelas)<=1).length;
  const competencias = [...new Set(state.ComprasCartao.map(x=>String(x.CompetenciaFatura||'').slice(0,7)).filter(c=>/^\d{4}-\d{2}$/.test(c)))]
    .sort().reverse().map(c=>({ value:c, label:fmtMonth(c) }));
  const filtroBar = `<section class="card"><h2>Filtros das compras</h2><div class="filterbar">
      <input class="grow" id="compra-search" type="search" placeholder="Buscar compra, loja, categoria…" value="${esc(cf.busca)}" aria-label="Buscar compras no cartão">
      ${filtroSelect('cf-categoria','cf','categoria','Categoria',unicos([...cats('Saída'), ...state.ComprasCartao.map(x=>x.Categoria)]),cf.categoria)}
      ${filtroSelect('cf-cartao','cf','cartaoId','Cartão',state.Cartoes.map(c=>({value:c.ID,label:c.Nome||c.ID})),cf.cartaoId)}
      ${filtroSelect('cf-responsavel','cf','responsavel','Responsável',unicos([...responsaveis(), ...state.ComprasCartao.map(x=>x.Responsavel)]),cf.responsavel)}
      ${filtroSelect('cf-status','cf','status','Status',unicos(['Aberta','Parcial','Paga','Cancelada', ...state.ComprasCartao.map(x=>x.Status)]),cf.status)}
      ${filtroSelect('cf-tipo','cf','tipo','À vista ou parcelada',[{value:'avista',label:'À vista'},{value:'parcelada',label:'Parcelada'}],cf.tipo)}
      ${filtroSelect('cf-competencia','cf','competencia','Competência da fatura',competencias,cf.competencia)}
      ${filtroValor('cf-valor-min','cf','valorMin','Valor total mínimo',cf.valorMin)}
      ${filtroValor('cf-valor-max','cf','valorMax','Valor total máximo',cf.valorMax)}
      <select id="cf-ordem" data-cf="ordem" aria-label="Ordenar compras" title="Ordenação">${optionsHTML(ORDENACOES, cf.ordem)}</select>
      ${filtroAtivo(cf, CF_VAZIO) ? '<button class="btn ghost" data-act="clear-compra-filters">Limpar filtros</button>' : ''}
    </div>
    <p class="muted" style="margin:10px 0 0">${comprasFiltradas.length} compra(s)${filtroAtivo(cf, CF_VAZIO) ? ' com os filtros' : ''} (${nAvista} à vista · ${comprasFiltradas.length-nAvista} parcelada(s)) · total das compras <strong>${fmt(totCompras)}</strong> · soma das parcelas <strong>${fmt(totParcelas)}</strong></p>
  </section>`;
  return `<div class="toolbar"><button class="btn primary" data-act="new-compra">+ Nova compra no cartão</button>
    <button class="btn" data-act="new-cartao">+ Novo cartão</button></div>
  ${filtroBar}
  ${cards.length ? cards.filter(c=>!cf.cartaoId || String(c.ID)===String(cf.cartaoId)).map(c=>{
    const compras = comprasFiltradas.filter(x=>String(x.CartaoID)===String(c.ID));
    const faturas = state.Faturas.filter(f=>String(f.CartaoID)===String(c.ID)).sort((a,b)=>String(b.Competencia).localeCompare(String(a.Competencia)));
    const limite = amount(c.LimiteTotal ?? c.Limite); const pct = limite ? amount(c.Utilizado)/limite*100 : 0;
    return `<section class="card"><h2>${esc(c.Nome||'Cartão')} ${c.Emissor?'<span class="muted">· '+esc(c.Emissor)+'</span>':''}</h2>
    <div class="grid grid3">
      <div class="stat"><div class="l">Limite</div><div class="v">${fmt(limite)}</div></div>
      <div class="stat"><div class="l">Utilizado</div><div class="v ${c.Excedido?'neg':''}">${fmt(c.Utilizado)}</div></div>
      <div class="stat"><div class="l">Disponível</div><div class="v pos">${fmt(c.DisponivelAtual)}</div></div>
    </div>${bar(pct, c.Excedido)}
    ${c.proximaFatura ? `<p class="muted">Próxima fatura (${fmtMonth(c.proximaFatura.Competencia)}): <strong>${fmt(c.proximaFatura.ValorTotal)}</strong> · vence ${fmtDate(c.proximaFatura.Vencimento)} · ${esc(c.proximaFatura.Status||'')}</p>` : '<p class="muted">Sem fatura aberta.</p>'}
    <div><button class="btn small ghost" data-edit="Cartoes:${esc(c.ID)}">Editar cartão</button>
    <button class="btn small ghost" data-rebuild-faturas="${esc(c.ID)}">Reconstruir faturas</button>
    <button class="btn small ghost" data-del="Cartoes:${esc(c.ID)}">Excluir cartão</button></div>
    <h3 style="margin-top:16px">Faturas</h3>
    ${faturas.length ? faturas.map(f=>`<div class="row"><div><div class="t">${fmtMonth(f.Competencia)}</div><div class="s">vence ${fmtDate(f.Vencimento)} · ${esc(f.Status||'')}${faturaPagaValor(state,f) > 0 && String(f.Status)!=='Paga' ? ' · já pago ' + fmt(faturaPagaValor(state,f)) + ' · restam ' + fmt(faturaRestante(state,f)) : ''}</div></div>
      <div class="amt">${fmt(f.ValorTotal)}<div>
      <button class="btn small ghost" data-fatura-detalhe="${esc(f.ID)}">Detalhe</button>
      <button class="btn small ghost" data-edit="Faturas:${esc(f.ID)}">Editar</button>
      ${String(f.Status)!=='Paga' ? `<button class="btn small" data-pay-fatura="${esc(f.ID)}">Pagar</button>
      <button class="btn small ghost" data-pay-parcial="${esc(f.ID)}">Parcial</button>
      ${faturaPagaValor(state,f) > 0 ? `<button class="btn small ghost" data-estornar-fatura="${esc(f.ID)}">Estornar pagamento</button>` : ''}`
      : `<button class="btn small ghost" data-estornar-fatura="${esc(f.ID)}">Estornar</button>`}
      </div></div></div>`).join('') : '<p class="empty">Nenhuma fatura.</p>'}
    <h3 style="margin-top:16px">Compras</h3>
    ${compras.length ? compras.map(x=>`<div class="row"><div><div class="t">${esc(x.Descricao||'Compra')}</div>
      <div class="s">${fmtDate(x.DataCompra || x.Data)} · ${esc(x.Categoria||'—')}${x.Estabelecimento?' · '+esc(x.Estabelecimento):''} · ${amount(x.TotalParcelas)>1 ? `parcela ${esc(x.ParcelaAtual||1)}/${esc(x.TotalParcelas)} de ${fmt(compraValorTotal(x))} (fora do orçamento)` : 'à vista (entra no orçamento)'}${x.CompetenciaFatura?' · fatura '+fmtMonth(String(x.CompetenciaFatura).slice(0,7)):''}${x.Responsavel?' · '+esc(x.Responsavel):''} · ${esc(x.Status||'Aberta')}</div></div>
      <div class="amt">${fmt(x.ValorParcela ?? x.Valor)}<div><button class="btn small ghost" data-edit="ComprasCartao:${esc(x.ID)}">Editar</button>
      <button class="btn small ghost" data-del="ComprasCartao:${esc(x.ID)}">Excluir</button></div></div></div>`).join('') : `<p class="empty">${filtroAtivo(cf, CF_VAZIO) ? 'Nenhuma compra neste cartão com esses filtros.' : 'Nenhuma compra.'}</p>`}
    </section>`;}).join('') : '<section class="card"><p class="empty">Nenhum cartão cadastrado.</p></section>'}`;
}

// ---------- Contas a pagar (planejamento da v3) ----------
function vContasPagar(){
  const fc = safe(()=>forecastMonths(state, todayISO(), 6), []);
  const plan = safe(()=>paymentPlan(state, todayISO(), billsDays), []);
  return `<div class="toolbar"><label style="margin:0">Período
    <select id="bills-days" style="width:auto">${[[7,'Próximos 7 dias'],[15,'Próximos 15 dias'],[30,'Próximos 30 dias'],[60,'Próximos 60 dias']]
      .map(([v,l])=>`<option value="${v}" ${billsDays===v?'selected':''}>${l}</option>`).join('')}</select></label></div>
  <section class="card"><h2>Previsão dos próximos meses</h2>
  ${fc.length ? fc.map(m=>`<div style="padding:8px 0;border-bottom:1px solid var(--line)">
    <div class="row" style="border:0;padding:0"><div><div class="t">${fmtMonth(m.mes)}</div>
    <div class="s">entradas previstas ${fmt(m.entradasPrevistas)} · saídas previstas ${fmt(m.saidasPrevistas)} · faturas ${fmt(m.faturas)}</div></div>
    <div class="amt ${amount(m.saldoProjetado)>=0?'pos':'neg'}">${fmt(m.saldoProjetado)}</div></div>
    ${(m.eventos||[]).slice(0,5).map(e=>`<div class="row" style="border:0;padding:2px 0"><span class="s">${fmtDate(e.data)} · ${esc(e.descricao)}</span><span class="s">${fmt(e.valor)}</span></div>`).join('')}
  </div>`).join('') : '<p class="empty">Sem dados para previsão.</p>'}</section>
  <section class="card"><h2>Plano de pagamento (${billsDays} dias, por prioridade)</h2>
  ${plan.length ? plan.map((p,i)=>`<div class="row"><div><div class="t">${i+1}. ${esc(p.descricao)}</div>
    <div class="s">vence ${fmtDate(p.vencimento)} · ${esc(p.origem||'')} ${p.atrasado?'<span class="neg">· atrasado</span>':''} · saldo após: ${fmt(p.saldoApos)}</div></div>
    <div class="amt">${fmt(p.valor)}${p.origem==='lancamento' ? `<div><button class="btn small" data-settle="${esc(p.id)}">Baixar</button></div>`
      : p.origem==='fatura' ? `<div><button class="btn small" data-pay-fatura="${esc(p.id)}">Pagar fatura</button></div>` : ''}</div></div>`).join('') : '<p class="empty">Nada a pagar no período escolhido.</p>'}</section>`;
}
function vMetas(){
  return `<section class="card"><h2>Minhas metas</h2>
  ${state.Metas.length ? state.Metas.map(m=>{
    const g = safe(()=>goalProgress(m, state), {});
    const pct = amount(g.percentual);
    return `<div style="padding:8px 0;border-bottom:1px solid var(--line)">
      <div class="row" style="border:0;padding:0"><div><div class="t">${esc(m.Nome||'Meta')}</div>
      <div class="s">${fmt(g.atual ?? m.ValorAtual)} de ${fmt(g.alvo ?? m.ValorAlvo)} · faltam ${fmt(g.falta)}${g.mesesRestantes!=null?' · '+esc(g.mesesRestantes)+' mês(es)':''}${amount(g.aporteMensalNecessario)?' · aporte mensal necessário '+fmt(g.aporteMensalNecessario):''}</div></div>
      <div class="amt">${pct.toFixed(0)}%</div></div>${bar(pct)}
      <button class="btn small" data-aporte="${esc(m.ID)}">Registrar aporte</button>
      <button class="btn small ghost" data-edit="Metas:${esc(m.ID)}">Editar</button>
      <button class="btn small ghost" data-del="Metas:${esc(m.ID)}">Excluir</button></div>`;}).join('')
    : '<p class="empty">Nenhuma meta ainda.</p>'}
  <div class="toolbar" style="margin-top:12px"><button class="btn primary" data-act="new-meta">+ Nova meta</button></div></section>`;
}

// ---------- telas na estrutura de menus da v2 ----------
// (conteúdo/funções da v3, só reorganizados nas telas que o Bryan conhece)
function vContas(){
  const balances = safe(()=>accountBalances(state), []);
  return `<section class="card"><h2>Contas</h2>
  ${balances.length ? balances.map(c=>`<div class="row"><div><div class="t">${esc(c.Nome)}</div>
    <div class="s">${esc(c.Tipo||'')} · ${esc(c.Responsavel||'')} · saldo inicial ${fmt(c.SaldoInicial)}</div></div>
    <div class="amt ${amount(c.SaldoAtual)>=0?'pos':'neg'}">${fmt(c.SaldoAtual)}
    <div><button class="btn small ghost" data-edit="Contas:${esc(c.ID)}">Editar</button>
    <button class="btn small ghost" data-del="Contas:${esc(c.ID)}">Excluir</button></div></div></div>`).join('')
    : '<p class="empty">Nenhuma conta.</p>'}
  <div class="toolbar" style="margin-top:12px"><button class="btn" data-act="new-conta">+ Nova conta</button></div></section>`;
}
function vRecorrentes(){
  return `<section class="card"><h2>Recorrentes</h2>
  ${state.Recorrentes.length ? state.Recorrentes.map(r=>`<div class="row"><div><div class="t">${esc(r.Descricao||'Recorrente')}</div>
    <div class="s">${esc(r.Tipo||'')} · ${esc(r.Categoria||'—')} · ${esc(r.Frequencia||'Mensal')} · dia ${esc(r.DiaVencimento||'—')}</div></div>
    <div class="amt">${fmt(r.Valor)}<div><button class="btn small ghost" data-edit="Recorrentes:${esc(r.ID)}">Editar</button>
    <button class="btn small ghost" data-del="Recorrentes:${esc(r.ID)}">Excluir</button></div></div></div>`).join('')
    : '<p class="empty">Nenhum recorrente.</p>'}
  <div class="toolbar" style="margin-top:12px"><button class="btn" data-act="new-recorrente">+ Novo recorrente</button>
  <button class="btn ghost" data-act="gerar-recorrentes">Gerar próximos 60 dias</button>
  <button class="btn ghost" data-act="detectar-recorrentes">Detectar recorrentes</button></div>
  <div id="rec-out">${recOut || ''}</div></section>`;
}
function vCategorias(){
  return `<section class="card"><h2>Categorias</h2>
  ${state.Categorias.length ? state.Categorias.map(c=>`<div class="row"><div><div class="t">${esc(c.Nome)}</div>
    <div class="s">${esc(c.Tipo||'')}</div></div><div>
    <button class="btn small ghost" data-edit="Categorias:${esc(c.ID)}">Editar</button>
    <button class="btn small ghost" data-del="Categorias:${esc(c.ID)}">Excluir</button></div></div>`).join('')
    : '<p class="empty">Nenhuma categoria.</p>'}
  <div class="toolbar" style="margin-top:12px"><button class="btn" data-act="new-categoria">+ Nova categoria</button></div></section>`;
}
function vRegras(){
  return `<section class="card"><h2>Regras de categoria</h2>
  <p class="muted">Se a descrição contém o padrão, a categoria é aplicada (na importação, na sugestão e ao aplicar regras).</p>
  ${(state.RegrasCategoria||[]).length ? state.RegrasCategoria.map(r=>`<div class="row"><div><div class="t">“${esc(r.Padrao || r.Valor || '')}” → ${esc(r.Categoria)}</div></div><div>
    <button class="btn small ghost" data-edit="RegrasCategoria:${esc(r.ID)}">Editar</button>
    <button class="btn small ghost" data-del="RegrasCategoria:${esc(r.ID)}">Excluir</button></div></div>`).join('')
    : '<p class="empty">Nenhuma regra.</p>'}
  <div class="toolbar" style="margin-top:12px"><button class="btn" data-act="new-regra">+ Nova regra</button>
  <button class="btn ghost" data-act="aplicar-regras">Aplicar regras aos lançamentos</button></div></section>
  `;
}
function vRelatorios(){
  const ms = safe(()=>monthlySummary(state, month), {});
  const internosRep = safe(()=>detectarMovimentosInternos(state), { ids:new Set() });
  const filtrados = state.Lancamentos.filter(l =>
    String(l.Data||'').slice(0,7) === month &&
    ['Pago','Recebido','Efetuado'].includes(l.Status) &&
    !l.TransferenciaID && !String(l.Tipo||'').toLowerCase().includes('transfer') &&
    !(l.ID && internosRep.ids.has(String(l.ID))) &&
    !(normalize(l.FormaPagamento).startsWith('credito') && l.CartaoID) &&
    (!repCategoria || l.Categoria === repCategoria) &&
    (!repConta || l.Conta === repConta) &&
    (!repCartao || String(l.CartaoID||'') === String(repCartao)));
  const fEntradas = filtrados.filter(l=>l.Tipo==='Entrada').reduce((a,l)=>a+amount(l.Valor),0);
  const fSaidas = filtrados.filter(l=>l.Tipo==='Saída').reduce((a,l)=>a+amount(l.Valor),0);
  const filtroAtivo = repCategoria || repConta || repCartao;
  return `<section class="card"><h2>Filtros do relatório</h2>
    <div class="frow">
    <label>Tipo de relatório<select id="rep-tipo">${optionsHTML([
      {value:'relatorioMensal',label:'Mensal consolidado'},{value:'porCategoria',label:'Por categoria'},
      {value:'porCartao',label:'Por cartão / fatura'},{value:'parcelas',label:'Parcelas restantes'}],repTipo)}</select></label>
    <label>Categoria<select id="rep-categoria"><option value="">Todas</option>${optionsHTML(cats(),repCategoria)}</select></label></div>
    <div class="frow">
    <label>Conta<select id="rep-conta"><option value="">Todas</option>${optionsHTML(contas(),repConta)}</select></label>
    <label>Cartão<select id="rep-cartao"><option value="">Todos</option>${optionsHTML(cartoesOpts(),repCartao)}</select></label></div>
    ${filtroAtivo ? `<p class="muted">Com os filtros (só liquidados, sem transferências nem movimentação entre contas): ${filtrados.length} lançamento(s) · entradas <strong class="pos">${fmt(fEntradas)}</strong> · saídas <strong class="neg">${fmt(fSaidas)}</strong> · resultado <strong>${fmt(fEntradas-fSaidas)}</strong></p>` : ''}
    ${repTipo==='porCategoria' ? `<h3>Gastos por categoria</h3>${Object.entries(safe(()=>gastoPorCategoriaMes(state, month),{}))
      .filter(([c])=>!repCategoria || c===repCategoria).sort((a,b)=>amount(b[1])-amount(a[1]))
      .map(([c,v])=>`<div class="row"><span>${esc(c)}</span><span class="amt">${fmt(v)}</span></div>`).join('') || '<p class="empty">Sem gastos no mês.</p>'}` : ''}
    ${repTipo==='porCartao' ? `<h3>Faturas por cartão</h3>${state.Faturas
      .filter(f=>String(f.Competencia).slice(0,7)===month && (!repCartao || String(f.CartaoID)===String(repCartao)))
      .map(f=>`<div class="row"><span>${esc(state.Cartoes.find(c=>String(c.ID)===String(f.CartaoID))?.Nome||'Cartão')} · ${fmtMonth(f.Competencia)} · ${esc(f.Status||'')}</span><span class="amt">${fmt(f.ValorTotal)}</span></div>`).join('') || '<p class="empty">Nenhuma fatura no mês.</p>'}` : ''}
    ${repTipo==='parcelas' ? `<h3>Parcelas restantes (de ${fmtMonth(month)} em diante)</h3>${state.ComprasCartao
      .filter(x=>amount(x.TotalParcelas)>1 && x.Status!=='Cancelada' &&
        String(x.CompetenciaFatura||'').slice(0,7) >= month &&
        (!repCartao || String(x.CartaoID)===String(repCartao)) && (!repCategoria || x.Categoria===repCategoria))
      .sort((a,b)=>String(a.CompetenciaFatura).localeCompare(String(b.CompetenciaFatura)))
      .map(x=>`<div class="row"><div><div class="t">${esc(x.Descricao||'Compra')}</div><div class="s">parcela ${esc(x.ParcelaAtual||1)}/${esc(x.TotalParcelas)} · competência ${esc(x.CompetenciaFatura||'')}</div></div><span class="amt">${fmt(x.ValorParcela ?? x.Valor)}</span></div>`).join('') || '<p class="empty">Nenhuma compra parcelada.</p>'}` : ''}
  </section>
  <section class="card"><h2>Insights</h2>
  ${safe(()=>insights(state, month, todayISO()),[]).map(t=>`<p class="muted">• ${esc(t)}</p>`).join('') || '<p class="empty">Sem insights.</p>'}</section>
  <section class="card"><h2>Resumo de ${fmtMonth(month)}</h2>
    <p>${esc(ms.texto || 'Sem resumo para este mês.')}</p>
    ${ms.maiorCategoria ? `<p class="muted">Maior categoria: <strong>${esc(ms.maiorCategoria)}</strong> (${fmt(ms.maiorValor)})</p>` : ''}
    ${ms.comparacaoAnterior ? `<p class="muted">Comparação: ${esc(ms.comparacaoAnterior.categoria)} ${fmt(ms.comparacaoAnterior.atual)} agora vs ${fmt(ms.comparacaoAnterior.anterior)} no mês anterior (${amount(ms.comparacaoAnterior.variacaoPct).toFixed(1)}%).</p>` : ''}
  </section>
  <section class="card"><h2>Relatório de ${fmtMonth(month)}</h2>
    ${(()=>{ const r = safe(()=>reportData(state, month), {}); return `<div class="grid grid3">
      <div class="stat"><div class="l">Entradas</div><div class="v pos">${fmt(r.entradas)}</div></div>
      <div class="stat"><div class="l">Saídas</div><div class="v neg">${fmt(r.saidas)}</div></div>
      <div class="stat"><div class="l">Resultado</div><div class="v">${fmt(r.resultado)}</div></div></div>`; })()}
    <div class="toolbar" style="margin-top:12px"><button class="btn" data-act="export-csv">Exportar lançamentos do mês (CSV)</button></div></section><section class="card"><h2>Patrimônio</h2>
    ${(state.PatrimonioHistorico||[]).length ? state.PatrimonioHistorico.slice()
      .sort((a,b)=>String(b.Mes).localeCompare(String(a.Mes))).map(pp=>
      `<div class="row"><span>${fmtMonth(pp.Mes)}</span><span class="amt">${fmt(pp.SaldoTotal)}</span></div>`).join('')
      : '<p class="empty">Nenhum registro ainda.</p>'}
    <div class="toolbar" style="margin-top:12px"><button class="btn" data-act="snapshot-patrimonio">Registrar patrimônio do mês</button></div></section>`;
}
function listaImportacoes(){
  const lotes = [...(state.Importacoes || [])];
  const conhecidos = new Set(lotes.map(x => String(x.ID)));
  const avulsos = {};
  (state.Lancamentos || []).forEach(l => {
    if (l.ImportacaoID && !conhecidos.has(String(l.ImportacaoID)))
      (avulsos[l.ImportacaoID] = avulsos[l.ImportacaoID] || []).push(l);
  });
  Object.entries(avulsos).forEach(([id, ls]) => lotes.push({ ID:id, Arquivo:'(lote sem registro)',
    Quantidade:ls.length, ValorTotal:ls.reduce((a,l)=>a+amount(l.Valor),0), DataImportacao:ls[0].Data }));
  if (!lotes.length) return '<p class="empty">Nenhuma importação registrada ainda.</p>';
  return lotes.slice().sort((a,b)=>String(b.DataImportacao||'').localeCompare(String(a.DataImportacao||'')))
    .map(imp => {
      const ls = (state.Lancamentos || []).filter(l => String(l.ImportacaoID||'') === String(imp.ID));
      const qtd = ls.length || amount(imp.Quantidade);
      const total = ls.length ? ls.reduce((a,l)=>a+amount(l.Valor),0) : amount(imp.ValorTotal);
      return `<div class="row"><div><div class="t">${esc(imp.Arquivo || 'Importação')}</div>
      <div class="s">${imp.DataImportacao ? new Date(imp.DataImportacao).toLocaleString('pt-BR') : '—'} · ${qtd} lançamento(s) · ${fmt(total)}${imp.Origem ? ' · ' + esc(imp.Origem) : ''}</div></div>
      <button class="btn small danger" data-del-importacao="${esc(imp.ID)}">Excluir importação</button></div>`;
    }).join('');
}
function vImportacoes(){
  return `<section class="card"><h2>Importar extrato (CSV, PDF do C6 ou texto colado)</h2>
    <p class="muted">CSV do PicPay (Data, Hora, Tipo, Origem / Destino, Valor, Forma de pagamento),
    CSV do Bradesco (Data;Histórico;Docto.;Crédito;Débito — sugere a conta bradesco naty),
    <strong>PDF do C6 Bank</strong> (o extrato que o C6 gera — se tiver senha, o app pede na hora,
    usa só pra abrir e <strong>não salva</strong>; sugere a conta c6 naty),
    CSV genérico (Data;Descrição;Valor) ou linhas coladas “dd/mm/aaaa descrição valor”.
    Mostra a prévia com duplicados marcados e só grava depois que você confirmar.</p>
    <label>Conta padrão<select id="import-conta">${contas().length ? optionsHTML(contas(),importContaPadrao || contas()[0]) : '<option value="">Cadastre uma conta primeiro</option>'}</select></label>
    <label>Arquivo CSV ou PDF<input type="file" id="import-csv" accept=".csv,.pdf,text/csv,text/plain,application/pdf"></label>
    <label>Ou cole as linhas<textarea id="import-texto" rows="4" placeholder="15/12/2026 Mercado -250,50">${esc(importTexto)}</textarea></label>
    ${importArquivoNome ? `<p class="muted">Arquivo: ${esc(importArquivoNome)}</p>` : ''}
    <div class="toolbar"><button class="btn" data-act="preview-import">Ver prévia</button></div>
    <div id="import2-out">${import2Out || ''}</div></section><section class="card"><h2>Importar dados da planilha (JSON)</h2>
    <p class="muted">Selecione o arquivo <strong>planilha-export.json</strong>: o app mostra a prévia com
    contagens e totais e <strong>só grava depois da sua confirmação</strong>, na sua família do Supabase.
    Rodar de novo <strong>não duplica</strong> (atualiza pelo mesmo ID). Usuários e senhas da planilha
    <strong>não</strong> são importados — o login é o do Supabase.</p>
    ${mode==='supabase'
      ? `<label>Arquivo JSON da planilha<input type="file" id="import-file" accept="application/json,.json"></label>`
      : '<p class="warn">⚠ Entre com seu login do Supabase para importar. No modo demo nada é gravado.</p>'}
    <div id="import-out">${importPreview || ''}</div></section>
  <section class="card"><h2>Importações realizadas</h2>
  ${importacoesIndisponivel ? '<p class="warn">⚠ Falta rodar o SQL de lotes (supabase/importacoes.sql) no Supabase para registrar/excluir importações.</p>' : ''}
  ${listaImportacoes()}</section>`;
}
function vAdmin(){
  const cfg = getConfig();
  return `<section class="card"><h2>Diagnóstico</h2>
    ${(()=>{ const probs = safe(()=>diagnostico(state, month), []);
      return probs.length ? probs.map(x=>`<p class="warn">⚠ ${esc(x)}</p>`).join('')
        : '<p class="pos">✓ Nenhum problema encontrado neste mês.</p>'; })()}</section>
  ${syncCard()}
  <section class="card"><h2>Configuração</h2>
    <p class="muted">${mode==='demo' ? 'Você está no MODO DEMO (dados fictícios, só neste aparelho).' : 'Conectado ao Supabase' + (cfg ? ' ('+esc(cfg.url)+')' : '') + (userEmail ? ' como '+esc(userEmail) : '') + '.'}</p>
    <div class="toolbar">
      <button class="btn" data-act="open-config">Configurar Supabase</button>
      ${mode==='demo' ? '<button class="btn" data-act="reset-demo">Restaurar dados fictícios</button>' : '<button class="btn" data-act="refresh">↻ Atualizar dados</button>'}
      <button class="btn danger" data-act="logout">Sair</button>
    </div>
    <p class="muted">Para instalar: abra no navegador do celular e use “Adicionar à tela inicial”.</p></section>`;
}
function vExtratos(){
  const balances = safe(()=>accountBalances(state), []);
  if (!extratoConta && balances.length) extratoConta = balances[0].Nome;
  const st = extratoConta ? safe(()=>statement(state, extratoConta), null) : null;
  const linhas = st ? st.linhas : [];
  const doMes = linhas.filter(l => String(l.Data||'').slice(0,7) === month);
  const semData = linhas.filter(l => !l.Data);
  const [ano, mes] = month.split('-').map(Number);
  const diasNoMes = new Date(ano, mes, 0).getDate();
  const porDia = {};
  doMes.forEach(l => { (porDia[l.Data] = porDia[l.Data] || []).push(l); });
  // Ao trocar de conta/mês, abre o dia mais recente com movimentação
  // (ou hoje, se o mês é o atual) — extrato já nasce aberto por dia.
  const chave = extratoConta + '|' + month;
  if (extratoDiaChave !== chave) {
    extratoDiaChave = chave; extratoDiaTodos = '';
    const hoje = todayISO();
    const diasComMov = Object.keys(porDia).sort();
    extratoDiaAberto = porDia[hoje] ? hoje : (diasComMov[diasComMov.length - 1] || '');
  }
  const saldoFimMes = st ? money(st.saldoInicial + linhas
    .filter(l => !l.Data || l.Data <= month + '-31')
    .reduce((a,l)=>a+amount(l.Valor),0)) : 0;
  const txHTML = l => {
    const tipo = String(l.Tipo || '');
    const transf = tipo.toLowerCase().includes('transfer') || !!l.TransferenciaID;
    const cls = tipo === 'Entrada' ? 'tx-entry' : tipo === 'Saída' ? 'tx-exit'
      : (l.DirecaoTransferencia === 'in' ? 'tx-transfer-in' : 'tx-transfer-out');
    const rotulo = transf ? (l.DirecaoTransferencia === 'in' ? 'Transferência recebida' : 'Transferência enviada') : tipo;
    const podeDesfazer = !l.TransferenciaID && !l.FaturaID &&
      String(l.Categoria || '').toLowerCase().trim() !== 'pagamento de fatura de cartão';
    return `<div class="statement-tx ${cls}">
      <span class="tx-date">${fmtDate(l.Data)}</span>
      <span><b>${esc(l.Descricao || 'Sem descrição')}</b><br>
      <small>${esc(rotulo)} · ${esc(l.Categoria || 'Sem categoria')}${l.FormaPagamento ? ' · ' + esc(l.FormaPagamento) : ''}${l.Interno ? ' · entre contas' : ''}</small></span>
      <span>${esc(l.Status || '')}</span>
      <span class="tx-amount ${amount(l.Valor) >= 0 ? 'pos' : 'neg'}">${amount(l.Valor) < 0 ? '− ' : '+ '}${fmt(Math.abs(amount(l.Valor)))}
      <br><small class="muted">saldo ${fmt(l.SaldoApos)}</small>
      <br><button class="btn small ghost" style="margin-top:5px" data-edit-lanc="${esc(l.ID)}">Abrir</button>${podeDesfazer
        ? ` <button class="btn small ghost" style="margin-top:5px" data-unsettle="${esc(l.ID)}">Desfazer baixa</button>` : ''}</span>
    </div>`;
  };
  const diaHTML = (data, titulo, txs) => {
    const subtotal = txs.reduce((a,l)=>a+amount(l.Valor),0);
    const aberto = extratoDiaAberto === data;
    const mostrar = extratoDiaTodos === data ? txs : txs.slice(0, 50);
    return `<div class="statement-day">
      <button class="statement-day-head" data-extrato-dia="${esc(data)}" aria-expanded="${aberto}">
        <span>${esc(titulo)} · ${txs.length} movimentação(ões)</span>
        <b>${txs.length ? fmt(subtotal) : '—'} ${aberto ? '⌃' : '⌄'}</b></button>
      ${aberto ? `<div class="statement-day-body">${txs.length ? mostrar.map(txHTML).join('') +
        (txs.length > 50 && extratoDiaTodos !== data
          ? `<div style="padding:12px 8px;text-align:center"><button class="btn small" data-extrato-dia-todos="${esc(data)}">Mostrar todas (${txs.length})</button></div>` : '')
        : '<p class="empty">Nenhuma movimentação nesta data.</p>'}</div>` : ''}
    </div>`;
  };
  let dias = '';
  for (let d = 1; d <= diasNoMes; d++) {
    const data = month + '-' + String(d).padStart(2,'0');
    const titulo = new Date(ano, mes - 1, d)
      .toLocaleDateString('pt-BR', { weekday:'short', day:'2-digit', month:'2-digit', year:'numeric' });
    dias += diaHTML(data, titulo, porDia[data] || []);
  }
  if (semData.length) dias += diaHTML('sem-data', 'Sem data', semData);
  return `<div class="statement-legend">
    <span class="legend-chip"><i class="legend-dot" style="background:#18834d"></i>Entrada</span>
    <span class="legend-chip"><i class="legend-dot" style="background:#c34b3b"></i>Saída</span>
    <span class="legend-chip"><i class="legend-dot" style="background:#2476c7"></i>Transferência recebida</span>
    <span class="legend-chip"><i class="legend-dot" style="background:#9461c9"></i>Transferência enviada</span>
  </div>
  <div class="statement-layout">
    <section class="card statement-accounts"><h2>Contas correntes</h2>
    ${balances.length ? balances.map(c=>`<button class="statement-account ${c.Nome===extratoConta?'active':''}" data-extrato-conta="${esc(c.Nome)}">
      <span>${esc(c.Nome)}</span><span class="balance ${amount(c.SaldoAtual)>=0?'pos':'neg'}">${fmt(c.SaldoAtual)}</span></button>`).join('')
      : '<p class="empty">Nenhuma conta.</p>'}
    ${st ? `<p class="muted" style="padding:10px 0 0">Saldo calculado da conta: <strong>${fmt(saldoFimMes)}</strong></p>` : ''}</section>
    <section class="card"><h2>Extrato${extratoConta ? ' — ' + esc(extratoConta) : ''} · ${fmtMonth(month)}</h2>
    ${st ? `<p class="muted">Saldo inicial ${fmt(st.saldoInicial)} · saldo no fim do mês <strong>${fmt(saldoFimMes)}</strong> · saldo atual <strong>${fmt(st.saldoAtual)}</strong></p>
    <div class="statement-days">${dias}</div>` : '<p class="empty">Selecione uma conta.</p>'}
    </section>
  </div>`;
}
function vTransferencias(){
  const lista = (state.Transferencias||[]).slice().sort((a,b)=>String(b.Data).localeCompare(String(a.Data)));
  return `<div class="toolbar"><button class="btn primary" data-act="new-transfer">⇆ Nova transferência</button></div>
  <section class="card"><h2>Transferências entre contas</h2>
  ${lista.length ? lista.map(t=>`<div class="row"><div><div class="t">${esc(t.ContaOrigem||'')} → ${esc(t.ContaDestino||'')}</div>
    <div class="s">${fmtDate(t.Data)}${t.Descricao?' · '+esc(t.Descricao):''}</div></div>
    <div class="amt">${fmt(t.Valor)}</div></div>`).join('')
    : '<p class="empty">Nenhuma transferência registrada.</p>'}</section>`;
}

// ---------- importação real do JSON da planilha ----------
// Conversão idêntica a migracao/converter.mjs (mesmas tabelas e colunas do
// schema). Gravação: upsert REST com o login do usuário (RLS), idempotente
// por (household_id, legacy_id). Sem service_role, sem senha no arquivo:
// abas fora de IMP_TABELAS (ex.: Usuarios) são ignoradas de propósito.
const IMP_TABELAS = {
  Contas:'contas', Categorias:'categorias', Lancamentos:'lancamentos',
  Cartoes:'cartoes', ComprasCartao:'compras_cartao', Faturas:'faturas',
  Orcamentos:'orcamentos', OrcamentoFontes:'orcamento_fontes',
  OrcamentoCategorias:'orcamento_categorias', OrcamentoHistorico:'orcamento_historico',
  Transferencias:'transferencias', Recorrentes:'recorrentes', Metas:'metas',
  RegrasCategoria:'regras_categoria', PatrimonioHistorico:'patrimonio_historico',
  Configuracoes:'configuracoes'
};
const IMP_CAMPOS = {
  CriadoEm:'criado_em', Data:'data', Tipo:'tipo', Descricao:'descricao',
  Categoria:'categoria', Conta:'conta', FormaPagamento:'forma_pagamento',
  Valor:'valor', Status:'status', Vencimento:'vencimento',
  Competencia:'competencia', Responsavel:'responsavel', Observacoes:'observacoes',
  ParcelaAtual:'parcela_atual', TotalParcelas:'total_parcelas', Anexo:'anexo',
  CartaoID:'cartao_id', DataEfetivacao:'data_efetivacao',
  TransferenciaID:'transferencia_id', FaturaID:'fatura_id',
  Nome:'nome', SaldoInicial:'saldo_inicial', Ativa:'ativa', Ativo:'ativo',
  CategoriaPai:'categoria_pai', Mes:'mes', Limite:'limite',
  OrcamentoID:'orcamento_id', TipoFonte:'tipo_fonte', FonteID:'fonte_id',
  NomeFonte:'nome_fonte', DataInicio:'data_inicio', DataFim:'data_fim',
  DataAlteracao:'data_alteracao', Usuario:'usuario',
  ValorTotalAnterior:'valor_total_anterior', ValorTotalNovo:'valor_total_novo',
  DistribuicaoAnteriorJSON:'distribuicao_anterior_json',
  DistribuicaoNovaJSON:'distribuicao_nova_json',
  ContaOrigem:'conta_origem', ContaDestino:'conta_destino',
  LancamentoOrigemID:'lancamento_origem_id', LancamentoDestinoID:'lancamento_destino_id',
  Origem:'origem', Emissor:'emissor', Titular:'titular', FinalCartao:'final_cartao',
  LimiteTotal:'limite_total', DisponivelInicial:'disponivel_inicial',
  DataCadastro:'data_cadastro', DiaFechamento:'dia_fechamento',
  DiaVencimento:'dia_vencimento', ContaPagamento:'conta_pagamento',
  DataCompra:'data_compra', Estabelecimento:'estabelecimento',
  ValorTotal:'valor_total', ValorParcela:'valor_parcela',
  CompetenciaFatura:'competencia_fatura', ChaveImportacao:'chave_importacao',
  DataPagamento:'data_pagamento', ImportacaoID:'importacao_id',
  AjusteManual:'ajuste_manual', Frequencia:'frequencia',
  ParcelasRestantes:'parcelas_restantes', Prioridade:'prioridade',
  ValorAlvo:'valor_alvo', DataAlvo:'data_alvo', Pausada:'pausada',
  ValorAtual:'valor_atual', Campo:'campo', Operador:'operador',
  SaldoTotal:'saldo_total', Chave:'chave'
};
const IMP_DATAS = new Set(['data','vencimento','data_efetivacao','data_cadastro',
  'data_compra','data_pagamento','data_inicio','data_fim','data_alvo']);
const IMP_DATAS_HORA = new Set(['criado_em','data_alteracao']);
const IMP_NUMEROS = new Set(['valor','saldo_inicial','limite','valor_total_anterior',
  'valor_total_novo','limite_total','disponivel_inicial','valor_total',
  'valor_parcela','ajuste_manual','valor_alvo','valor_atual','saldo_total']);
const IMP_INTEIROS = new Set(['parcela_atual','total_parcelas','dia_fechamento',
  'dia_vencimento','parcelas_restantes']);
const IMP_BOOLEANOS = new Set(['ativa','ativo','pausada']);

function impDataISO(v){
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) { const d = `${m[1]}-${m[2]}-${m[3]}`; return isValidDateStr(d) ? d : null; }
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) {
    const d = `${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`;
    return isValidDateStr(d) ? d : null;
  }
  return null;
}
function impDataHoraISO(v){
  const d = impDataISO(v);
  if (!d) return null;
  const m = String(v).match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  const hora = m ? `${m[1].padStart(2,'0')}:${m[2]}:${m[3] || '00'}` : '12:00:00';
  return `${d}T${hora}-03:00`;
}
function impBool(v){
  if (typeof v === 'boolean') return v;
  return ['true','sim','1','ativo'].includes(String(v || '').trim().toLowerCase());
}
/** Export {Aba: [[cabecalho], [linha], ...]} -> linhas Supabase por tabela. */
function impConverter(exportJson){
  const tabelas = {}; const avisos = []; const ignoradas = [];
  for (const aba of Object.keys(exportJson || {}))
    if (!(aba in IMP_TABELAS)) ignoradas.push(aba);
  for (const [aba, tabela] of Object.entries(IMP_TABELAS)){
    const linhas = Array.isArray(exportJson?.[aba]) ? exportJson[aba] : [];
    if (!linhas.length || !Array.isArray(linhas[0])) { tabelas[tabela] = []; continue; }
    const hdr = linhas[0];
    const objetos = linhas.slice(1)
      .filter(r => Array.isArray(r) && r.some(c => c !== '' && c !== null && c !== undefined))
      .map(r => {
        const o = {};
        hdr.forEach((h, i) => { if (h && !String(h).startsWith('LEGADO_')) o[h] = r[i] === undefined ? '' : r[i]; });
        return o;
      });
    tabelas[tabela] = objetos.map((row, idx) => {
      const hashLinha = (() => { let h = 0; const txt = JSON.stringify(row);
        for (let i = 0; i < txt.length; i++) h = ((h << 5) - h + txt.charCodeAt(i)) | 0;
        return Math.abs(h).toString(36); })();
      const linha = { legacy_id: row.ID ? String(row.ID) : `${tabela}-sem-id-${hashLinha}` };
      for (const [campo, coluna] of Object.entries(IMP_CAMPOS)){
        if (!(campo in row)) continue;
        const v = row[campo];
        if (v === '' || v === undefined || v === null){
          // colunas booleanas são NOT NULL no schema: vazio vira o padrão
          linha[coluna] = IMP_BOOLEANOS.has(coluna) ? coluna !== 'pausada' : null;
          continue;
        }
        if (IMP_DATAS.has(coluna)){
          linha[coluna] = impDataISO(v);
          if (!linha[coluna]) avisos.push(`${aba}[${idx + 1}].${campo} data inválida: ${v}`);
        } else if (IMP_DATAS_HORA.has(coluna)){
          linha[coluna] = impDataHoraISO(v);
        } else if ((tabela === 'configuracoes' || tabela === 'regras_categoria') && coluna === 'valor'){
          linha[coluna] = String(v); // texto livre / termo da regra, não dinheiro
        } else if (coluna === 'prioridade'){
          // regras_categoria.prioridade é integer; recorrentes.prioridade é text
          if (tabela === 'regras_categoria'){
            const n = parseInt(v, 10); linha[coluna] = isFinite(n) ? n : null;
          } else linha[coluna] = String(v);
        } else if (IMP_NUMEROS.has(coluna)){
          const n = amount(v);
          linha[coluna] = isFinite(n) ? money(n) : null;
          if (!isFinite(n)) avisos.push(`${aba}[${idx + 1}].${campo} valor inválido: ${v}`);
        } else if (IMP_INTEIROS.has(coluna)){
          const n = parseInt(v, 10);
          linha[coluna] = isFinite(n) ? n : null;
        } else if (IMP_BOOLEANOS.has(coluna)){
          linha[coluna] = impBool(v);
        } else if (coluna.endsWith('_json')){
          try { linha[coluna] = typeof v === 'string' ? JSON.parse(v) : v; }
          catch { linha[coluna] = null; avisos.push(`${aba}[${idx + 1}].${campo} JSON inválido`); }
        } else {
          linha[coluna] = String(v);
        }
      }
      for (const col of ['mes','competencia','competencia_fatura']){
        if (linha[col] && !/^\d{4}-\d{2}$/.test(linha[col])){
          const d = impDataISO(linha[col]); linha[col] = d ? d.slice(0, 7) : linha[col];
        }
      }
      return sanitizeRowForDb(tabela, linha);
    });
  }
  return { tabelas, avisos, ignoradas };
}
function previewImport(file){
  lerArquivoTexto(file).then(txt => {
    let data; try { data = JSON.parse(txt); } catch { toast('JSON inválido.', true); return; }
    if (!data || typeof data !== 'object' || Array.isArray(data)){
      toast('Arquivo inesperado: esperado o JSON exportado da planilha (abas com cabeçalho).', true); return;
    }
    const conv = impConverter(data);
    const total = Object.values(conv.tabelas).reduce((s, l) => s + l.length, 0);
    if (!total){ toast('Nenhum registro reconhecido neste arquivo. Confira se é o planilha-export.json.', true); return; }
    planilhaDados = conv;
    const rows = Object.entries(IMP_TABELAS).map(([aba, tabela]) => {
      const arr = conv.tabelas[tabela] || [];
      const soma = arr.reduce((a, r) => a + amount(r.valor ?? r.valor_total ?? 0), 0);
      return `<tr><td>${esc(aba)}</td><td>${arr.length}</td><td>${soma ? fmt(soma) : '—'}</td></tr>`;
    }).join('');
    importPreview = `<p><strong>Prévia: ${total} registro(s)</strong> — nada gravado ainda.</p>
      <div style="overflow-x:auto"><table><thead><tr><th>Aba</th><th>Registros</th><th>Total (Valor)</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${conv.ignoradas.length ? `<p class="muted">Abas ignoradas (não importadas): ${conv.ignoradas.map(esc).join(', ')}.</p>` : ''}
      ${conv.avisos.slice(0, 20).map(a => `<p class="warn">⚠ ${esc(a)}</p>`).join('')}
      ${conv.avisos.length > 20 ? `<p class="muted">…e mais ${conv.avisos.length - 20} aviso(s).</p>` : ''}
      <p class="muted">Ao confirmar, os registros são gravados/atualizados na sua família
      (rodar de novo não duplica). Confira as contagens antes de confirmar.</p>
      <div class="toolbar" style="margin-top:10px">
        <button class="btn primary" data-act="confirm-planilha-import" ${planilhaBusy ? 'disabled' : ''}>
        Confirmar importação de ${total} registro(s)</button></div>`;
    render();
  }).catch(() => toast('Não consegui ler o arquivo.', true));
}
async function confirmarImportacaoPlanilha(){
  if (planilhaBusy) return;
  if (mode !== 'supabase' || !getSession()?.access_token){
    toast('Entre com seu login do Supabase para importar.', true); return;
  }
  const cfg = getConfig();
  if (!cfg) { toast('Supabase não configurado neste aparelho.', true); return; }
  if (chaveEhServiceRole(cfg.anonKey)){
    toast('Configuração recusada: nunca use a service_role no app.', true); return;
  }
  if (!planilhaDados) { toast('Selecione o arquivo JSON primeiro.', true); return; }
  const total = Object.values(planilhaDados.tabelas).reduce((s, l) => s + l.length, 0);
  if (!confirm(`Importar ${total} registro(s) da planilha para a sua família?\n\n` +
    'Registros com o mesmo ID serão atualizados (não duplica). Nada é apagado.')) return;
  planilhaBusy = true;
  const relatorio = [];
  try {
    await sbRefreshIfNeeded();
    const membros = await sbFetch('/rest/v1/household_members?select=household_id,papel');
    if (!membros?.length)
      throw new Error('Seu login ainda não está ligado à família. Rode o bloco de setup no Supabase.');
    if (membros.length !== 1)
      throw new Error(`Esperava exatamente 1 família para este login; achei ${membros.length}.`);
    const householdId = membros[0].household_id;
    for (const [tabela, linhas] of Object.entries(planilhaDados.tabelas)){
      if (!linhas.length) continue;
      importPreview = `<p>Importando… <strong>${esc(tabela)}</strong> (${linhas.length} registro(s))</p>`;
      render();
      let gravadosTabela = 0;
      try {
        const unicas = [...new Map(linhas.map(l => [
          tabela === 'configuracoes' && l.chave ? 'chave:' + l.chave
          : tabela === 'compras_cartao' && l.chave_importacao ? 'chave:' + l.chave_importacao
          : 'legacy:' + l.legacy_id, l])).values()];
        for (let i = 0; i < unicas.length; i += 200){
          const lote = unicas.slice(i, i + 200).map(l => {
            const limpa = { household_id: householdId };
            // célula vazia (null) não apaga valor mais novo já editado no app
            for (const [k,v] of Object.entries(l)) if (v !== null && v !== undefined) limpa[k] = v;
            return limpa;
          });
          await sbFetch(`/rest/v1/${tabela}?on_conflict=household_id,legacy_id`, {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: JSON.stringify(lote)
          });
          gravadosTabela += lote.length;
        }
        relatorio.push({ tabela, ok: true, n: gravadosTabela });
      } catch (e) {
        relatorio.push({ tabela, ok: false, n: gravadosTabela, erro: e.message });
      }
    }
    const falhas = relatorio.filter(r => !r.ok);
    const gravados = relatorio.filter(r => r.ok).reduce((s, r) => s + r.n, 0);
    importPreview = `<p><strong>${falhas.length ? 'Importação parcial' : '✓ Importação concluída'}:
      ${gravados} registro(s) gravado(s)/atualizado(s).</strong></p>
      <div style="overflow-x:auto"><table><thead><tr><th>Tabela</th><th>Registros</th><th>Resultado</th></tr></thead><tbody>
      ${relatorio.map(r => `<tr><td>${esc(r.tabela)}</td><td>${r.n}</td>
        <td>${r.ok ? '<span class="pos">✓ ok</span>' : `<span class="neg">✗ ${esc(r.erro)}</span>`}</td></tr>`).join('')}
      </tbody></table></div>
      ${falhas.length
        ? '<p class="muted">As tabelas com erro não foram gravadas. Corrija e confirme de novo — ' +
          'o que já entrou não duplica.</p><div class="toolbar" style="margin-top:10px">' +
          '<button class="btn primary" data-act="confirm-planilha-import">Tentar de novo</button></div>'
        : '<p class="muted">Dados atualizados na tela. Confira os totais em Início e Orçamentos.</p>'}`;
    if (!falhas.length) planilhaDados = null;
    try { await sbLoadAll(); } catch (e) { toast('Gravado, mas não consegui recarregar: ' + e.message, true); }
    render();
    toast(falhas.length ? 'Importação parcial — veja o relatório.' : 'Importação concluída.',
      !!falhas.length);
  } catch (e) {
    importPreview = `<p class="neg"><strong>✗ Importação não realizada:</strong> ${esc(e.message)}</p>
      <p class="muted">Nada foi gravado nesta tentativa. Confira o login e tente de novo.</p>`;
    render(); toast('Erro na importação: ' + e.message, true);
  } finally { planilhaBusy = false; }
}

// ---------- formulários ----------
function openModal(title, bodyHtml, onSubmit){
  closeModal();
  const bg = document.createElement('div'); bg.className='modal-bg'; bg.id='modal-bg';
  bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h2>${esc(title)}</h2>
    <form id="modal-form">${bodyHtml}<div class="actions">
    <button type="button" class="btn ghost" data-close>Cancelar</button>
    <button type="submit" class="btn primary">Salvar</button></div></form></div>`;
  document.body.appendChild(bg);
  bg.addEventListener('click', e => { if (e.target === bg || e.target.closest('[data-close]')) closeModal(); });
  let salvando = false;
  bg.addEventListener('click', e => { if (salvando && e.target.closest('[data-close]')) e.stopPropagation(); }, true);
  bg.querySelector('form').addEventListener('submit', async e => {
    e.preventDefault(); if (salvando) return; salvando = true;
    const botoes = bg.querySelectorAll('button'); botoes.forEach(b => b.disabled = true);
    const data = Object.fromEntries(new FormData(e.target).entries());
    try { await onSubmit(data); if (document.getElementById('modal-bg') === bg) closeModal(); }
    catch(err){ toast(err.message, true); botoes.forEach(b => b.disabled = false); }
    finally { salvando = false; }
  });
  bg.querySelector('input,select,textarea')?.focus();
}
function closeModal(){ document.getElementById('modal-bg')?.remove(); }
// Listas dos formulários (paridade v2): selects reais com os cadastros,
// nunca datalist (no iPhone ele não abre lista nenhuma — foi o que o Bryan
// viu). Valor legado/inativo atual é preservado pelo selectField.
const sortPt = arr => [...arr].sort((a,b)=>String(a).localeCompare(String(b),'pt-BR'));
const isAtivo = x => !(x && (x.Ativa === false || x.Ativo === false ||
  String(x.Ativa).toLowerCase() === 'false' || String(x.Ativo).toLowerCase() === 'false'));
const tipoCategoria = v => { const t = normalize(v);
  return ['entrada','receita','income'].includes(t) ? 'Entrada'
    : ['saida','despesa','expense'].includes(t) ? 'Saída'
    : ['ambos','both','neutro'].includes(t) ? 'Ambos' : ''; };
// Categorias cadastradas ativas compatíveis com a direção (igual à v2);
// sem cadastro compatível, cai para as categorias já usadas nos lançamentos.
const cats = (direcao) => {
  const cadastradas = state.Categorias.filter(c => isAtivo(c) && c.Nome &&
    (!direcao || ['Ambos',direcao].includes(tipoCategoria(c.Tipo)))).map(c => c.Nome);
  const usadas = [...state.Lancamentos.map(l=>l.Categoria),
    ...state.ComprasCartao.map(x=>x.Categoria)].filter(Boolean);
  return sortPt([...new Set(cadastradas.length ? cadastradas : usadas)]);
};
const contas = () => sortPt([...new Set(state.Contas.filter(isAtivo).map(c=>c.Nome).filter(Boolean))]);
const cartoesOpts = () => state.Cartoes.filter(isAtivo)
  .map(c => ({ value:c.ID, label:c.Nome || c.ID }));
const responsaveis = () => sortPt([...new Set(['Familiar','Bryan',
  ...['Lancamentos','Contas','Cartoes','Orcamentos','Recorrentes','ComprasCartao','Metas']
    .flatMap(col => (state[col]||[]).map(x => x.Responsavel))].filter(Boolean))]);
const FORMAS_PAGAMENTO = ['Pix','Dinheiro','Débito','Crédito à vista','Crédito parcelado','Crédito','Transferência','Boleto','Outro'];
const statusLanc = tipo => tipo === 'Entrada' ? ['Pendente','Recebido','Cancelado']
  : tipo === 'Transferência' ? ['Pendente','Pago','Recebido','Cancelado']
  : ['Pendente','Pago','Cancelado'];
const optionsHTML = (options, value) => {
  const opts = options.map(o => typeof o === 'string' ? { value:o, label:o } : o);
  if (value !== '' && value != null && !opts.some(o => String(o.value) === String(value)))
    opts.push({ value:String(value), label:String(value) + ' (atual)' });
  return opts.map(o => `<option value="${esc(o.value)}" ${String(o.value)===String(value)?'selected':''}>${esc(o.label)}</option>`).join('');
};
function field(name, label, value='', type='text', extra=''){
  return `<label>${label}<input name="${name}" type="${type}" value="${esc(value ?? '')}" ${extra}></label>`;
}
function moneyField(name, label, value=''){
  const v = value === '' || value == null ? '' : String(amount(value)).replace('.', ',');
  return `<label>${label} (R$)<input name="${name}" inputmode="decimal" placeholder="0,00" value="${esc(v)}"></label>`;
}
function selectField(name, label, options, value='', extra=''){
  return `<label>${label}<select name="${name}" ${extra}>${optionsHTML(options, value)}</select></label>`;
}
// Select com lista real + campo opcional para digitar um valor novo
// (categoria/responsável novos sem sair do formulário, como o datalist
// permitia digitar — mas agora a lista abre de verdade no celular).
function listField(name, label, options, value='', novaLabel='ou digite uma nova', extra=''){
  return `<div><label>${label}<select name="${name}" ${extra}>${optionsHTML(options, value)}</select></label>
    <label class="muted" style="font-weight:400">${novaLabel}<input name="${name}__nova" autocomplete="off" placeholder="deixe vazio para usar a lista"></label></div>`;
}
const resolveList = (data, name) => String(data[name + '__nova'] || '').trim() || data[name] || '';

function lancForm(item){
  if (item && (item.TransferenciaID || item.FaturaID)){
    toast(item.FaturaID
      ? 'Este lançamento é pagamento de fatura: ajuste pela tela Cartões (Pagar/Estornar).'
      : 'Este lançamento é perna de uma transferência: editar uma perna só quebraria os saldos.', true);
    return;
  }
  const l = item || { Data: todayISO(), Tipo:'Saída', Status:'Pendente', FormaPagamento:'Pix' };
  const direcao = l.Tipo === 'Entrada' ? 'Entrada' : 'Saída';
  openModal(item ? 'Editar lançamento' : 'Novo lançamento', `
    <div class="frow">${selectField('Tipo','Tipo',['Entrada','Saída','Transferência'],l.Tipo,'id="lanc-tipo"')}${field('Data','Data (data da transação)',l.Data,'date','required')}</div>
    <label>Descrição<input name="Descricao" id="lanc-desc" required value="${esc(l.Descricao||'')}" autocomplete="off"></label>
    <p class="muted" id="cat-suggest" aria-live="polite"></p>
    <div class="frow">${listField('Categoria','Categoria',cats(direcao),l.Categoria||'','ou digite uma nova categoria','id="lanc-cat"')}
    ${selectField('Conta','Conta',contas(),l.Conta||'')}</div>
    <div class="frow">${moneyField('Valor','Valor',l.Valor)}
    ${selectField('FormaPagamento','Forma de pagamento',FORMAS_PAGAMENTO,l.FormaPagamento)}</div>
    <div class="frow">${selectField('CartaoID','Cartão (se crédito)',[{value:'',label:'— nenhum —'},...cartoesOpts()],l.CartaoID||'')}
    ${field('TotalParcelas','Parcelas no cartão (1 = à vista)',l.TotalParcelas||1,'number','min="1" max="48"')}</div>
    <div class="frow">${selectField('Status','Status',statusLanc(l.Tipo),l.Status,'id="lanc-status"')}<span></span></div>
    <div class="frow">${field('Vencimento','Vencimento (se pendente)',l.Vencimento||'','date')}
    ${field('DataEfetivacao','Data do pagamento/recebimento',l.DataEfetivacao||'','date')}</div>
    <div class="frow">${field('Competencia','Competência',String(l.Competencia||l.Data||todayISO()).slice(0,7),'month')}
    ${listField('Responsavel','Responsável',responsaveis(),l.Responsavel||'Familiar','ou digite outro responsável')}</div>
    ${field('Observacoes','Observações',l.Observacoes||'')}
    <p class="muted">Crédito com cartão selecionado gera a compra no cartão: à vista entra no orçamento do mês da compra; parcelado conta zero no orçamento e entra nas faturas. O saldo da conta só sai no pagamento da fatura.</p>`,
  async (data) => {
    if (!(amount(data.Valor) > 0)) throw new Error('Valor deve ser maior que zero.');
    const categoria = resolveList(data,'Categoria');
    if (!categoria) throw new Error('Selecione ou digite a categoria.');
    if (!data.Conta) throw new Error('Selecione a conta (cadastre uma em Contas, se ainda não tiver).');
    const ehCredito = normalize(data.FormaPagamento).startsWith('credito');
    if (ehCredito && data.Tipo !== 'Saída')
      throw new Error('Compra no cartão é uma Saída. Troque o tipo ou a forma de pagamento.');
    if (ehCredito && !data.CartaoID)
      throw new Error('Selecione o cartão usado nesta compra a crédito.');
    if (!ehCredito && data.CartaoID)
      throw new Error('Cartão selecionado com forma de pagamento que não é crédito: troque a forma para Crédito ou limpe o cartão.');
    const totalParcelas = parseInt(data.TotalParcelas || 1, 10) || 1;
    if (totalParcelas < 1 || totalParcelas > 48)
      throw new Error('O total de parcelas deve estar entre 1 e 48.');
    if (!ehCredito && totalParcelas > 1)
      throw new Error('Parcelas só valem para compra no cartão (forma Crédito + cartão).');
    if (ehCredito) {
      const card = state.Cartoes.find(c => String(c.ID) === String(data.CartaoID));
      if (!card) throw new Error('Cartão selecionado não encontrado.');
      if (!isAtivo(card)) throw new Error('O cartão selecionado está inativo.');
    }
    const novo = { ...l, ...data, Categoria:categoria,
      Responsavel: resolveList(data,'Responsavel') || 'Familiar',
      Valor: money(amount(data.Valor)), ID: l.ID || uid(),
      ParcelaAtual: 1, TotalParcelas: totalParcelas };
    delete novo.Categoria__nova; delete novo.Responsavel__nova;
    // campo limpo grava null (delete não limparia a coluna no banco)
    if (!novo.CartaoID) novo.CartaoID = null;
    if (!novo.Vencimento) novo.Vencimento = null;
    if (!novo.DataEfetivacao) novo.DataEfetivacao = null;
    if (!novo.Competencia) novo.Competencia = String(novo.Data||'').slice(0,7);
    const check = validateLancamento(novo);
    if (!check.ok) throw new Error(check.erros.join(' '));
    if (item) state.Lancamentos = state.Lancamentos.map(x=>String(x.ID)===String(novo.ID)?novo:x);
    else state.Lancamentos.push(novo);
    const sync = syncCompraDoLancamento(state, novo, { idGen:uid });
    if (!sync.ok) throw new Error(sync.erros.join(' '));
    await mutateMany([{ colecao:'Lancamentos', op:item ? 'update' : 'insert', item:novo },
      ...sync.alteracoes],
      sync.faturaPagaAfetada
        ? 'Salvo. Atenção: uma fatura já paga foi afetada e o valor pago foi preservado — confira em Cartões.'
        : 'Salvo.');
  });
  const desc = document.getElementById('lanc-desc'), cat = document.getElementById('lanc-cat'),
    catNova = document.querySelector('[name="Categoria__nova"]'),
    hint = document.getElementById('cat-suggest'), tipo = document.getElementById('lanc-tipo'),
    status = document.getElementById('lanc-status');
  desc?.addEventListener('input', () => {
    const s = safe(()=>suggestCategory(desc.value, state), null);
    if (s?.categoria){ hint.textContent = `Categoria sugerida: ${s.categoria}${s.motivo ? ' ('+s.motivo+')' : ''}`;
      if (cat && [...cat.options].some(o => o.value === s.categoria) &&
          (!cat.value || cat.dataset.auto === '1')){ cat.value = s.categoria; cat.dataset.auto = '1';
          if (catNova) catNova.value = ''; } }
    else hint.textContent = '';
  });
  cat?.addEventListener('change', () => { cat.dataset.auto = ''; });
  // Trocar o Tipo recarrega categorias compatíveis e status (igual à v2).
  tipo?.addEventListener('change', () => {
    if (cat){ const cur = cat.value;
      cat.innerHTML = optionsHTML(cats(tipo.value === 'Entrada' ? 'Entrada' : 'Saída'), cur);
      if (![...cat.options].some(o => o.value === cur)) cat.selectedIndex = 0; }
    if (status){ const cur = status.value, opts = statusLanc(tipo.value);
      status.innerHTML = optionsHTML(opts, opts.includes(cur) ? cur : opts[0]); }
  });
}

// editor genérico para as demais coleções
const SPECS = {
  Metas: [['Nome','Nome da meta','text'],['Tipo','Tipo','select:Poupança,Fundo,Quitação de dívida,Outro'],['ValorAlvo','Valor alvo','money'],['ValorAtual','Valor atual','money'],['DataAlvo','Data alvo','date'],['Conta','Conta onde o aporte fica (opcional)','conta-opcional'],['Ativo','Ativa?','bool'],['Pausada','Pausada?','bool'],['Responsavel','Responsável','responsavel']],
  Contas: [['Nome','Nome','text'],['Tipo','Tipo','select:Conta corrente,Poupança,Dinheiro,Aplicação,Carteira digital'],['SaldoInicial','Saldo inicial','money'],['Ativa','Ativa?','bool'],['Responsavel','Responsável','responsavel']],
  Recorrentes: [['Descricao','Descrição','text'],['Tipo','Tipo','select:Saída,Entrada'],['Categoria','Categoria','categoria'],['Conta','Conta','conta'],['CartaoID','Cartão (se crédito)','cartao'],['FormaPagamento','Forma de pagamento','forma'],['Valor','Valor','money'],['DiaVencimento','Dia do vencimento','number'],['Frequencia','Frequência','select:Mensal,Semanal,Quinzenal,Anual,Parcelado'],['DataInicio','Início','date'],['DataFim','Fim (opcional)','date'],['TotalParcelas','Total de parcelas (se parcelado)','number'],['ParcelasRestantes','Parcelas restantes (opcional)','number'],['Prioridade','Prioridade','select:Essencial,Importante,Opcional'],['Ativo','Ativo?','bool'],['Responsavel','Responsável','responsavel']],
  Cartoes: [['Nome','Nome','text'],['Emissor','Emissor/banco','select:PicPay,Nubank,Bradesco,Banco do Brasil,Itaú,Santander,Caixa,Inter,C6 Bank,Mercado Pago,Sicredi,Sicoob,Outro'],['Titular','Titular','text'],['FinalCartao','Últimos 4 dígitos','text'],['LimiteTotal','Limite total','money'],['DisponivelInicial','Disponível inicial','money'],['DiaFechamento','Dia de fechamento','number'],['DiaVencimento','Dia de vencimento','number'],['ContaPagamento','Conta de pagamento','conta'],['Ativo','Ativo?','bool'],['Responsavel','Responsável','responsavel']],
  ComprasCartao: [['Descricao','Descrição','text'],['Data','Data da compra','date'],['Estabelecimento','Estabelecimento','text'],['Categoria','Categoria','categoria'],['Valor','Valor','money'],['ValorTotal','Valor total','money'],['ValorParcela','Valor da parcela','money'],['CompetenciaFatura','Competência da fatura','mes'],['ParcelaAtual','Parcela atual','number'],['TotalParcelas','Total de parcelas (1 = à vista)','number'],['Status','Status','select:Aberta,Parcial,Paga,Cancelada'],['Responsavel','Responsável','responsavel']],
  Orcamentos: [['Categoria','Categoria','categoria'],['Mes','Mês','mes'],['Limite','Limite mensal','money'],['Responsavel','Responsável','responsavel']],
  Categorias: [['Nome','Nome da categoria','text'],['Tipo','Tipo','select:Saída,Entrada,Neutro'],['CategoriaPai','Categoria principal (pai)','categoria-pai'],['Ativa','Ativa?','bool']],
  Faturas: [['ValorTotal','Valor total','money'],['Vencimento','Vencimento','date'],['ContaPagamento','Conta de pagamento','conta'],['DataPagamento','Data do pagamento','date']],
  RegrasCategoria: [['Nome','Nome da regra','text'],['Operador','Operador','select:contem,igual,comecaCom,nao contem'],['Padrao','Texto a buscar na descrição','text'],['Categoria','Categoria aplicada','categoria'],['Conta','Conta (opcional)','conta-opcional'],['Prioridade','Prioridade (menor = primeiro)','number'],['Ativo','Ativa?','bool']]
};
function compraEditForm(item){
  const cadeia = cadeiaCompra(state, item.ID);
  const rep0 = cadeia[0] || item;
  openModal('Editar compra no cartão', `
    <p class="muted">A edição vale para a compra inteira (${cadeia.length} parcela(s)) e recalcula as faturas afetadas.</p>
    ${selectField('cartaoId','Cartão',cartoesOpts(),rep0.CartaoID)}
    ${field('descricao','Descrição',String(rep0.Descricao||'').replace(/\s*\(\d+\s*\/\s*\d+\)\s*$/,''),'text','required')}
    <div class="frow">${listField('categoria','Categoria',cats('Saída'),rep0.Categoria||'')}
    ${field('dataCompra','Data da compra',String(rep0.DataCompra||rep0.Data||todayISO()).slice(0,10),'date','required')}</div>
    ${field('estabelecimento','Estabelecimento',rep0.Estabelecimento||'')}
    <div class="frow">${moneyField('valorTotal','Valor total',rep0.ValorTotal)}
    ${field('totalParcelas','Parcelas (1 = à vista)',rep0.TotalParcelas||1,'number','min="1" max="48"')}</div>
    <div class="frow">${selectField('status','Status',[{value:'Aberta',label:'Aberta'},{value:'Cancelada',label:'Cancelada (sai do orçamento e da fatura)'}],rep0.Status==='Cancelada'?'Cancelada':'Aberta')}
    ${listField('responsavel','Responsável',responsaveis(),rep0.Responsavel||'Familiar','ou digite outro responsável')}</div>`,
  async (data) => {
    const r = editarCompraCartao(state, item.ID, { ...data,
      categoria:resolveList(data,'categoria'),
      responsavel:resolveList(data,'responsavel') || 'Familiar' }, { idGen:uid });
    if (!r.ok) throw new Error(r.erros.join(' '));
    await mutateMany(r.alteracoes, r.faturaPagaAfetada
      ? 'Compra salva. Atenção: uma fatura já paga foi afetada e o valor pago foi preservado — confira em Cartões.'
      : 'Compra salva (' + r.parcelas + ' parcela(s)) e faturas recalculadas.');
  });
}
function genericForm(col, item){
  if (col === 'ComprasCartao' && item) return compraEditForm(item);
  const spec = SPECS[col]; if (!spec) return;
  const it = item || { Data: todayISO(), Mes: month, TotalParcelas: 1, ParcelaAtual: 1, Status: col==='ComprasCartao' ? 'Aberta' : undefined };
  const cardField = col === 'ComprasCartao'
    ? selectField('CartaoID','Cartão', cartoesOpts(), it.CartaoID || cartoesOpts()[0]?.value) : '';
  const campoLista = ([name,label,type]) => {
    if (type === 'money') return moneyField(name, label, it[name]);
    if (type === 'categoria') return listField(name, label, cats(col==='ComprasCartao' ? 'Saída' : undefined), it[name] || '');
    if (type === 'categoria-pai') return selectField(name, label,
      [{value:'',label:'— nenhuma —'}, ...cats().filter(c => c !== it.Nome)], it[name] || '');
    if (type === 'conta') return selectField(name, label, contas(), it[name] || contas()[0] || '');
    if (type === 'conta-opcional') return selectField(name, label,
      [{value:'',label:'Qualquer conta'}, ...contas()], it[name] || '');
    if (type === 'cartao') return selectField(name, label,
      [{value:'',label:'— nenhum —'}, ...cartoesOpts()], it[name] || '');
    if (type === 'responsavel') return listField(name, label, responsaveis(),
      it[name] || 'Familiar', 'ou digite outro responsável');
    if (type === 'forma') return selectField(name, label, FORMAS_PAGAMENTO, it[name] || 'Pix');
    if (type === 'bool') return selectField(name, label,
      [{value:'true',label:'Sim'},{value:'false',label:'Não'}],
      String(it[name] ?? true));
    if (type === 'mes') return field(name, label, String(it[name] || month).slice(0,7), 'month', 'required');
    if (type.startsWith('select:')) return selectField(name, label, type.slice(7).split(','), it[name]);
    return field(name, label, it[name] ?? '', type,
      name==='Nome'||name==='Descricao'||name==='Padrao' ? 'required' : '');
  };
  openModal((item ? 'Editar ' : 'Novo ') + col.replace(/([a-z])([A-Z])/g,'$1 $2'),
    cardField + spec.map(campoLista).join(''), async (data) => {
    const novo = { ...it, ID: it.ID || uid() };
    for (const [name,,type] of spec) {
      if (type === 'money') novo[name] = money(amount(data[name]));
      else if (type === 'number') novo[name] = data[name] === '' ? null : amount(data[name]);
      else if (type === 'bool') novo[name] = data[name] === 'true';
      else if (['categoria','responsavel'].includes(type)) novo[name] = resolveList(data, name);
      else novo[name] = data[name];
    }
    if (col === 'ComprasCartao') novo.CartaoID = data.CartaoID;
    if (col === 'Recorrentes' && !novo.CartaoID) novo.CartaoID = null;
    if (col === 'Cartoes' && novo.FinalCartao && !/^\d{1,4}$/.test(String(novo.FinalCartao).trim()))
      throw new Error('Final do cartão: informe só os últimos 4 dígitos (nunca o número inteiro).');
    if (col === 'Faturas') {
      // editar o total vira AjusteManual (sobrevive à reconstrução das faturas)
      novo.AjusteManual = money(amount(novo.ValorTotal) -
        somaParcelasCompetencia(state, novo.CartaoID, novo.Competencia));
    }
    if (col === 'RegrasCategoria') novo.Campo = 'Descricao';
    if (col === 'Orcamentos' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(novo.Mes||'')))
      throw new Error('Mês inválido: use aaaa-mm (ex.: 2026-12).');
    if (col === 'Faturas' && novo.Competencia && !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(novo.Competencia)))
      throw new Error('Competência inválida: use aaaa-mm.');
    for (const campoDia of ['DiaFechamento','DiaVencimento'])
      if (novo[campoDia] != null && novo[campoDia] !== '' &&
          (amount(novo[campoDia]) < 1 || amount(novo[campoDia]) > 31))
        throw new Error('Dia deve ser entre 1 e 31.');
    if (col === 'ComprasCartao'){
      novo.DataCompra = novo.Data;
      novo.TotalParcelas = Math.max(1, parseInt(novo.TotalParcelas,10) || 1);
      novo.ParcelaAtual = Math.min(novo.TotalParcelas, Math.max(1, parseInt(novo.ParcelaAtual,10) || 1));
      novo.CompetenciaFatura = novo.CompetenciaFatura || String(novo.Data||'').slice(0,7);
      if (!amount(novo.ValorParcela)) novo.ValorParcela = novo.Valor;
      if (!amount(novo.ValorTotal)) novo.ValorTotal = novo.Valor;
      novo.Valor = novo.ValorParcela;
    }
    if (col === 'RegrasCategoria'){ novo.Valor = novo.Padrao; novo.Ativo = novo.Ativo ?? true; }
    for (const [name,label,type] of spec) {
      if (type !== 'money') continue;
      if (String(data[name] ?? '').trim() === '' &&
          ['Valor','ValorAlvo','LimiteTotal','ValorTotal'].includes(name))
        throw new Error(label + ' é obrigatório.');
      if (amount(data[name]) < 0 && name !== 'SaldoInicial')
        throw new Error(label + ' não pode ser negativo.');
      if (['Valor','ValorAlvo'].includes(name) && !(amount(data[name]) > 0))
        throw new Error(label + ' deve ser maior que zero.');
    }
    if (col === 'ComprasCartao' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(novo.CompetenciaFatura||'')))
      throw new Error('Competência da fatura inválida: use aaaa-mm.');
    if (['Contas','Categorias','Cartoes'].includes(col) && novo.Nome &&
        state[col].some(x => String(x.ID) !== String(novo.ID) &&
          normalize(x.Nome) === normalize(novo.Nome)))
      throw new Error('Já existe um registro com esse nome.');
    // renomear propaga para referências por nome
    const alteracoes = [];
    if (item && (col === 'Contas' || col === 'Categorias') && item.Nome && novo.Nome &&
        item.Nome !== novo.Nome) {
      const campo = col === 'Contas' ? 'Conta' : 'Categoria';
      for (const colecao of ['Lancamentos','Recorrentes','Metas']) {
        (state[colecao] || []).forEach(x => {
          if (x[campo] === item.Nome) { x[campo] = novo.Nome;
            alteracoes.push({ colecao, op:'update', item:x }); }
        });
      }
      if (col === 'Contas') {
        state.Cartoes.forEach(x => { if (x.ContaPagamento === item.Nome) {
          x.ContaPagamento = novo.Nome; alteracoes.push({ colecao:'Cartoes', op:'update', item:x }); } });
        state.Faturas.forEach(x => { if (x.ContaPagamento === item.Nome) {
          x.ContaPagamento = novo.Nome; alteracoes.push({ colecao:'Faturas', op:'update', item:x }); } });
        state.OrcamentoFontes.forEach(x => { if (x.NomeFonte === item.Nome) {
          x.NomeFonte = novo.Nome; alteracoes.push({ colecao:'OrcamentoFontes', op:'update', item:x }); } });
        state.Transferencias.forEach(x => {
          let mudou = false;
          if (x.ContaOrigem === item.Nome) { x.ContaOrigem = novo.Nome; mudou = true; }
          if (x.ContaDestino === item.Nome) { x.ContaDestino = novo.Nome; mudou = true; }
          if (mudou) alteracoes.push({ colecao:'Transferencias', op:'update', item:x });
        });
        if (extratoConta === item.Nome) extratoConta = novo.Nome;
      } else {
        state.Orcamentos.forEach(x => { if (x.Categoria === item.Nome) {
          x.Categoria = novo.Nome; alteracoes.push({ colecao:'Orcamentos', op:'update', item:x }); } });
        state.OrcamentoCategorias.forEach(x => { if (x.Categoria === item.Nome) {
          x.Categoria = novo.Nome; alteracoes.push({ colecao:'OrcamentoCategorias', op:'update', item:x }); } });
        state.RegrasCategoria.forEach(x => { if (x.Categoria === item.Nome) {
          x.Categoria = novo.Nome; alteracoes.push({ colecao:'RegrasCategoria', op:'update', item:x }); } });
        state.ComprasCartao.forEach(x => { if (x.Categoria === item.Nome) {
          x.Categoria = novo.Nome; alteracoes.push({ colecao:'ComprasCartao', op:'update', item:x }); } });
      }
    }
    if (item) {
      state[col] = state[col].map(x=>String(x.ID)===String(novo.ID)?novo:x);
      if (col === 'Cartoes' && (amount(item.DiaVencimento) !== amount(novo.DiaVencimento) ||
          amount(item.DiaFechamento) !== amount(novo.DiaFechamento))) {
        state.Faturas.filter(f => String(f.CartaoID) === String(novo.ID) &&
          normalize(f.Status) !== 'paga' && !String(f.Status||'').toLowerCase().startsWith('cancelad'))
          .forEach(f => { f.Vencimento = vencimentoFatura(f.Competencia, novo.DiaFechamento, novo.DiaVencimento);
            alteracoes.push({ colecao:'Faturas', op:'update', item:f }); });
      }
      await mutateMany([{ colecao:col, op:'update', item:novo }, ...alteracoes], 'Salvo.');
    } else await mutate(col,'insert',novo,()=>{ state[col].push(novo); });
  });
}

// ---------- paridade v2: formulários ----------
function orcamentosMes(){ return state.Orcamentos.filter(o => String(o.Mes||'').slice(0,7) === month); }
function transferLimiteForm(){
  const orcs = orcamentosMes();
  if (!orcs.length){ toast('Nenhum orçamento neste mês.', true); return; }
  const opts = orcs.map(o => ({ value:o.ID, label:(o.Categoria||'Orçamento') + ' · limite ' + fmt(o.Limite) }));
  openModal('Transferir limite de orçamento', `
    <p class="muted">Move limite entre orçamentos de ${fmtMonth(month)}, separando <strong>débito</strong> (conta) e <strong>crédito</strong> (cartão).
    Para trocar débito ↔ crédito dentro do mesmo orçamento, escolha o mesmo nos dois lados.</p>
    ${selectField('tipo','Mexer no limite de',[{value:'debito',label:'Débito (conta)'},{value:'credito',label:'Crédito (cartão)'}],'debito')}
    ${selectField('deId','De (origem)',opts,orcs[0].ID)}
    ${selectField('paraId','Para (destino)',opts,orcs[1]?.ID || orcs[0].ID)}
    ${listField('novaCategoria','Ou destino novo (cria orçamento)',cats('Saída').filter(c=>!orcs.some(o=>normalize(o.Categoria)===normalize(c))),'','ou digite uma categoria nova')}
    <div class="frow">${moneyField('valor','Valor a transferir','')}${field('motivo','Motivo (opcional)','')}</div>
    <div id="transfer-preview" aria-live="polite"></div>`,
  async (data) => {
    const mesmo = data.deId === data.paraId && !resolveList(data,'novaCategoria').trim();
    const r = transferBudgetLimit(state, { mes:month, tipo:data.tipo,
      paraTipo: mesmo ? (data.tipo === 'debito' ? 'credito' : 'debito') : data.tipo,
      deId:data.deId, paraId:resolveList(data,'novaCategoria').trim() ? null : data.paraId,
      novaCategoria:resolveList(data,'novaCategoria').trim(), valor:data.valor, motivo:data.motivo,
      usuario:userEmail || (mode==='demo' ? 'demo' : ''), idGen:uid });
    if (!r.ok) throw new Error(r.erros.join(' '));
    await mutateMany(r.alteracoes, 'Limite transferido: ' + fmt(r.valor) + ' de ' +
      r.origem.Categoria + ' para ' + r.destino.Categoria + ' (' + rotuloTipoLimite(r.tipo) + ').');
  });
  const form = document.getElementById('modal-form');
  const atualizar = () => {
    const data = Object.fromEntries(new FormData(form).entries());
    const mesmo = data.deId === data.paraId && !resolveList(data,'novaCategoria').trim();
    const r = previewTransferBudgetLimit(state, { mes:month, tipo:data.tipo,
      paraTipo: mesmo ? (data.tipo === 'debito' ? 'credito' : 'debito') : data.tipo,
      deId:data.deId, paraId:resolveList(data,'novaCategoria').trim() ? null : data.paraId,
      novaCategoria:resolveList(data,'novaCategoria').trim(), valor:data.valor });
    const box = document.getElementById('transfer-preview');
    box.innerHTML = r.ok
      ? `<section class="card"><h3>Antes → depois (${esc(rotuloTipoLimite(r.tipo))}${r.paraTipo!==r.tipo?' → '+esc(rotuloTipoLimite(r.paraTipo)):''})</h3>
        <div class="row"><span>${esc(r.origem.Categoria)} · fonte</span><span class="amt">${fmt(r.origem.fonteAntes)} → ${fmt(r.origem.fonteDepois)}</span></div>
        <div class="row"><span>${esc(r.origem.Categoria)} · limite total</span><span class="amt">${fmt(r.origem.limiteAntes)} → ${fmt(r.origem.limiteDepois)}</span></div>
        <div class="row"><span>${esc(r.destino.Categoria)}${r.destino.novo?' (novo)':''} · fonte</span><span class="amt">${fmt(r.destino.fonteAntes)} → ${fmt(r.destino.fonteDepois)}</span></div>
        <div class="row"><span>${esc(r.destino.Categoria)} · limite total</span><span class="amt">${fmt(r.destino.limiteAntes)} → ${fmt(r.destino.limiteDepois)}</span></div></section>`
      : (amount(data.valor) > 0 ? `<p class="warn">⚠ ${esc(r.erros.join(' '))}</p>` : '');
  };
  form.addEventListener('input', atualizar); form.addEventListener('change', atualizar); atualizar();
}
function budgetForm(item){
  const o = item || { Mes:month, Limite:0 };
  const fontes = item ? state.OrcamentoFontes.filter(f => String(f.OrcamentoID) === String(item.ID)) : [];
  // fonte ATIVA (a inativa antiga vinha preenchida e duplicava ao salvar)
  const fDeb = item ? fonteEditavel(state, item.ID, 'Conta') : null;
  const fCre = item ? fonteEditavel(state, item.ID, 'Cartao') : null;
  const outrasFontes = fontes.filter(f => f !== fDeb && f !== fCre &&
    String(f.Ativo) !== 'false' && f.Ativo !== false &&
    !(f.TipoFonte === 'Conta' && String(f.FonteID) === String(fDeb?.FonteID)) &&
    !(f.TipoFonte === 'Cartao' && String(f.FonteID) === String(fCre?.FonteID)));
  const catsSel = new Set(item ? safe(()=>budgetCategories(state, item),[]) : []);
  openModal((item ? 'Editar ' : 'Novo ') + 'orçamento', `
    <div class="frow">${listField('Categoria','Categoria principal',cats('Saída'),o.Categoria||'')}
    ${field('Mes','Mês',String(o.Mes||month).slice(0,7),'month','required')}</div>
    <div class="frow">${moneyField('Limite','Limite total do mês',o.Limite)}
    ${listField('Responsavel','Responsável',responsaveis(),o.Responsavel||'Familiar','ou digite outro responsável')}</div>
    <label>Categorias do grupo</label>
    <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px">
    ${cats('Saída').map(c=>`<label style="display:inline-flex;gap:6px;align-items:center;margin:0">
      <input type="checkbox" name="cats" value="${esc(c)}" ${catsSel.has(c)?'checked':''} style="width:auto;min-height:auto">${esc(c)}</label>`).join('')}
    </div>
    <h3>Fontes do limite</h3>
    <div class="frow">${selectField('contaDebito','Conta (débito)',state.Contas.filter(isAtivo).map(c=>({value:c.ID,label:c.Nome})),fDeb?.FonteID || state.Contas.filter(isAtivo)[0]?.ID)}
    ${moneyField('limiteDebito','Limite débito',fDeb?.Limite ?? '')}</div>
    <div class="frow">${selectField('cartaoCredito','Cartão (crédito)',cartoesOpts(),fCre?.FonteID || cartoesOpts()[0]?.value)}
    ${moneyField('limiteCredito','Limite crédito',fCre?.Limite ?? '')}</div>
    ${outrasFontes.length ? `<p class="muted">Este orçamento tem outras fontes ativas (${outrasFontes.map(f=>esc(f.NomeFonte||f.TipoFonte)+' '+fmt(f.Limite)).join(', ')}), preservadas ao salvar. Fontes duplicadas/inativas são limpas ao salvar.</p>` : ''}
    <p class="muted">O ideal é débito + crédito somarem o limite total. Crédito só conta compra à vista no orçamento.</p>`,
  async (data) => {
    const form = document.getElementById('modal-form');
    const selecionadas = [...form.querySelectorAll('input[name="cats"]:checked')].map(i => i.value);
    const novo = { ...o, ID:o.ID || uid(), Categoria:resolveList(data,'Categoria').trim(), Mes:data.Mes,
      Limite:money(amount(data.Limite)), Responsavel:resolveList(data,'Responsavel') || 'Familiar' };
    if (!novo.Categoria) throw new Error('Selecione ou digite a categoria principal.');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(novo.Mes||'')))
      throw new Error('Mês inválido: use aaaa-mm (ex.: 2026-12).');
    if (amount(data.Limite) < 0 || amount(data.limiteDebito) < 0 || amount(data.limiteCredito) < 0)
      throw new Error('Limites não podem ser negativos.');
    if (state.Orcamentos.some(o => String(o.ID) !== String(novo.ID) &&
        String(o.Mes||'').slice(0,7) === novo.Mes &&
        normalize(o.Categoria) === normalize(novo.Categoria)))
      throw new Error('Já existe orçamento de ' + novo.Categoria + ' neste mês. Edite o existente ou transfira limite.');
    const alteracoes = [];
    if (item){ state.Orcamentos = state.Orcamentos.map(x => String(x.ID)===String(novo.ID) ? novo : x);
      alteracoes.push({ colecao:'Orcamentos', op:'update', item:novo }); }
    else { state.Orcamentos.push(novo); alteracoes.push({ colecao:'Orcamentos', op:'insert', item:novo }); }
    state.OrcamentoCategorias.filter(x => String(x.OrcamentoID) === String(novo.ID))
      .forEach(x => alteracoes.push({ colecao:'OrcamentoCategorias', op:'delete', item:x }));
    state.OrcamentoCategorias = state.OrcamentoCategorias.filter(x => String(x.OrcamentoID) !== String(novo.ID));
    [...new Set([novo.Categoria, ...selecionadas])].forEach(c => {
      const link = { ID:uid(), OrcamentoID:novo.ID, Categoria:c };
      state.OrcamentoCategorias.push(link);
      alteracoes.push({ colecao:'OrcamentoCategorias', op:'insert', item:link });
    });
    // Substitui as fontes sem duplicar (atualiza a existente, apaga
    // duplicadas/inativas, preserva outras contas/cartões ativos).
    const conta = state.Contas.find(c => String(c.ID) === String(data.contaDebito));
    const cartao = state.Cartoes.find(c => String(c.ID) === String(data.cartaoCredito));
    if (amount(data.limiteDebito) > 0 && !conta) throw new Error('Selecione a conta do limite débito.');
    if (amount(data.limiteCredito) > 0 && !cartao) throw new Error('Selecione o cartão do limite crédito.');
    const fontesR = substituirFontesOrcamento(state, { orcamentoId:novo.ID, idGen:uid,
      debito:{ fonteId:conta?.ID || fDeb?.FonteID || '', nome:conta?.Nome || '',
        limite:amount(data.limiteDebito) },
      credito:{ fonteId:cartao?.ID || fCre?.FonteID || '', nome:cartao?.Nome || '',
        limite:amount(data.limiteCredito) } });
    if (!fontesR.ok) throw new Error(fontesR.erros.join(' '));
    alteracoes.push(...fontesR.alteracoes);
    await mutateMany(alteracoes, 'Orçamento salvo.');
  });
}
function transferContaForm(){
  if (state.Contas.length < 2){ toast('Cadastre pelo menos duas contas.', true); return; }
  openModal('Transferir entre contas', `
    ${selectField('contaOrigem','De',contas(),contas()[0])}
    ${selectField('contaDestino','Para',contas(),contas()[1])}
    <div class="frow">${moneyField('valor','Valor','')}${field('data','Data',todayISO(),'date','required')}</div>
    ${listField('responsavel','Responsável',responsaveis(),'Familiar','ou digite outro responsável')}
    ${field('descricao','Descrição (opcional)','')}`,
  async (data) => {
    const r = addTransfer(state, { ...data, responsavel:resolveList(data,'responsavel') || 'Familiar', idGen:uid });
    if (!r.ok) throw new Error(r.erros.join(' '));
    await mutateMany(r.alteracoes, 'Transferência feita.');
  });
}
function extratoForm(){
  openModal('Extrato da conta', selectField('conta','Conta',contas(),contas()[0]) +
    '<div id="extrato-out"></div>', async () => {});
  const form = document.getElementById('modal-form');
  const atualizar = () => {
    const conta = new FormData(form).get('conta');
    const st = statement(state, conta);
    document.getElementById('extrato-out').innerHTML =
      `<p class="muted">Saldo inicial ${fmt(st.saldoInicial)} · atual <strong>${fmt(st.saldoAtual)}</strong></p>` +
      (st.linhas.slice().reverse().slice(0,60).map(l =>
        `<div class="row"><div><div class="t">${esc(l.Descricao||'')}</div>
        <div class="s">${fmtDate(l.Data)} · ${esc(l.Categoria||'')}</div></div>
        <div class="amt ${amount(l.Valor)>=0?'pos':'neg'}">${fmt(l.Valor)}<div class="s">saldo ${fmt(l.SaldoApos)}</div></div></div>`).join('')
        || '<p class="empty">Sem movimentos.</p>');
  };
  form.addEventListener('change', atualizar); atualizar();
}
function payFaturaForm(faturaId, parcial){
  const f = state.Faturas.find(x => String(x.ID) === String(faturaId)); if (!f) return;
  const restante = faturaRestante(state, f);
  openModal((parcial ? 'Pagar parcial' : 'Pagar fatura') + ' ' + fmtMonth(f.Competencia), `
    <p class="muted">Valor da fatura: <strong>${fmt(f.ValorTotal)}</strong> · já pago ${fmt(faturaPagaValor(state, f))} · restante <strong>${fmt(restante)}</strong> · vence ${fmtDate(f.Vencimento)}</p>
    <div class="frow">${moneyField('valor','Valor do pagamento',parcial ? '' : restante)}
    ${field('data','Data',todayISO(),'date','required')}</div>
    ${selectField('conta','Conta de pagamento',contas(),f.ContaPagamento || contas()[0])}`,
  async (data) => {
    const r = payInvoice(state, { faturaId, valor:data.valor, data:data.data,
      conta:data.conta, idGen:uid });
    if (!r.ok) throw new Error(r.erros.join(' '));
    await mutateMany(r.alteracoes, r.parcial ? 'Pagamento parcial registrado.' : 'Fatura paga.');
  });
}
function faturaDetalhe(faturaId){
  const f = state.Faturas.find(x => String(x.ID) === String(faturaId)); if (!f) return;
  const compras = state.ComprasCartao.filter(x => String(x.CartaoID) === String(f.CartaoID) &&
    String(x.CompetenciaFatura).slice(0,7) === String(f.Competencia).slice(0,7));
  openModal('Fatura ' + fmtMonth(f.Competencia), `
    <p class="muted">Total <strong>${fmt(f.ValorTotal)}</strong> · já pago ${fmt(faturaPagaValor(state, f))} · restante <strong>${fmt(faturaRestante(state, f))}</strong> · vence ${fmtDate(f.Vencimento)} · ${esc(f.Status||'')}</p>
    ${compras.length ? compras.map(x=>`<div class="row"><div><div class="t">${esc(x.Descricao||'Compra')}</div>
      <div class="s">${fmtDate(x.DataCompra || x.Data)} · ${esc(x.Categoria||'—')}${amount(x.TotalParcelas)>1?' · parcela '+esc(x.ParcelaAtual)+'/'+esc(x.TotalParcelas):' · à vista'}</div></div>
      <div class="amt">${fmt(x.ValorParcela ?? x.Valor)}</div></div>`).join('')
      : '<p class="empty">Nenhuma compra nesta fatura.</p>'}`, async () => {});
}
function compraForm(){
  if (!state.Cartoes.length){ toast('Cadastre um cartão primeiro.', true); return; }
  openModal('Nova compra no cartão', `
    ${selectField('cartaoId','Cartão',cartoesOpts(),cartoesOpts()[0]?.value)}
    ${field('descricao','Descrição','','text','required')}
    <div class="frow">${listField('categoria','Categoria',cats('Saída'),'')}
    ${field('dataCompra','Data da compra',todayISO(),'date','required')}</div>
    ${listField('responsavel','Responsável',responsaveis(),'Familiar','ou digite outro responsável')}
    <div class="frow">${moneyField('valorTotal','Valor total','')}
    ${field('totalParcelas','Parcelas (1 = à vista)',1,'number','min="1" max="48"')}</div>
    <p class="muted">À vista entra no orçamento do mês da compra; parcelada conta zero no orçamento e gera uma parcela por fatura.</p>`,
  async (data) => {
    const r = buildCardPurchase(state, { ...data, categoria:resolveList(data,'categoria'),
      responsavel:resolveList(data,'responsavel') || 'Familiar', idGen:uid });
    if (!r.ok) throw new Error(r.erros.join(' '));
    await mutateMany(r.alteracoes, 'Compra registrada (' + r.compras.length + ' parcela(s)).');
  });
}
function aporteForm(metaId){
  const m = state.Metas.find(x => String(x.ID) === String(metaId)); if (!m) return;
  openModal('Aporte — ' + (m.Nome || 'meta'), `
    <div class="frow">${moneyField('valor','Valor do aporte','')}
    ${field('data','Data',todayISO(),'date','required')}</div>
    ${selectField('conta','Conta de onde sai',contas(),m.Conta || contas()[0])}`,
  async (data) => {
    const r = aporteMeta(state, { metaId, valor:data.valor, data:data.data,
      conta:data.conta, idGen:uid });
    if (!r.ok) throw new Error(r.erros.join(' '));
    await mutateMany(r.alteracoes, 'Aporte registrado.');
  });
}
function sugerirOrcForm(){
  const sug = suggestBudgets(state, month);
  const existentes = new Set(orcamentosMes().map(o => normalize(o.Categoria)));
  openModal('Sugestão de orçamento — ' + fmtMonth(month), `
    <p class="muted">Média de gasto dos últimos 3 meses por categoria.</p>
    ${sug.length ? sug.map(x=>`<div class="row"><div><div class="t">${esc(x.categoria)}</div>
      <div class="s">média 3 meses ${fmt(x.media3Meses)} · último mês ${fmt(x.ultimoMes)}</div></div>
      ${existentes.has(normalize(x.categoria)) ? '<span class="chip">já tem orçamento</span>'
        : `<button type="button" class="btn small" data-criar-sug="${esc(x.categoria)}:${x.media3Meses}">Criar ${fmt(x.media3Meses)}</button>`}
      </div>`).join('') : '<p class="empty">Sem histórico suficiente.</p>'}`, async () => {});
}

function configForm(){
  const cfg = getConfig() || {};
  openModal('Configurar Supabase', `
    <p class="muted">Use a URL do projeto e a <strong>anon key</strong> (pública por design; o RLS protege os dados). Nunca cole a service_role aqui.</p>
    ${field('url','URL do projeto',cfg.url||'','url','placeholder="https://xxxx.supabase.co" required')}
    <label>Anon key<textarea name="anonKey" rows="3" required>${esc(cfg.anonKey||'')}</textarea></label>
    ${field('householdId','Household ID (opcional)',cfg.householdId||'')}`,
  async (data) => {
    if (chaveEhServiceRole(data.anonKey))
      throw new Error('Nunca use a service_role/secret no app. Use a anon/publishable key.');
    if (!/^https:\/\//i.test(data.url.trim()) &&
        !/^http:\/\/(localhost|127\.0\.0\.1)([:/]|$)/i.test(data.url.trim()))
      throw new Error('A URL do Supabase precisa começar com https://');
    const anterior = getConfig();
    const nova = { url:data.url.trim().replace(/\/$/,''), anonKey:data.anonKey.trim(),
      householdId:data.householdId.trim(), manual:true };
    lsSet(LS.config, JSON.stringify(nova));
    if (anterior && anterior.url !== nova.url) {
      lsDel(LS.session); lsDel(LS.mode); lsDel(LS.cache);
      mode=''; state=emptyState(); userEmail='';
      toast('Projeto trocado: faça login de novo.'); render(); return;
    }
    toast('Configuração salva neste aparelho.'); if (!mode) render();
  });
}
async function confirmDelete(col, id){
  const item = state[col].find(x=>String(x.ID)===String(id));
  if (!item){ toast('Registro não encontrado. Atualize a tela.', true); return; }
  const vinculos = [];
  if (col === 'Contas') {
    const n = state.Lancamentos.filter(x=>normalize(x.Conta)===normalize(item.Nome)).length;
    if (n) vinculos.push(n + ' lançamento(s)');
    if (state.Recorrentes.some(x=>normalize(x.Conta)===normalize(item.Nome))) vinculos.push('recorrentes');
    if (state.OrcamentoFontes.some(x=>normalize(x.NomeFonte)===normalize(item.Nome))) vinculos.push('fontes de orçamento');
    if (state.Metas.some(x=>normalize(x.Conta)===normalize(item.Nome))) vinculos.push('metas');
    if (state.Faturas.some(x=>normalize(x.ContaPagamento)===normalize(item.Nome))) vinculos.push('faturas');
    if (state.Cartoes.some(x=>normalize(x.ContaPagamento)===normalize(item.Nome))) vinculos.push('cartões');
  }
  if (col === 'Cartoes') {
    if (state.ComprasCartao.some(x=>String(x.CartaoID)===String(id))) vinculos.push('compras');
    if (state.Faturas.some(x=>String(x.CartaoID)===String(id))) vinculos.push('faturas');
    if (state.OrcamentoFontes.some(x=>String(x.FonteID)===String(id))) vinculos.push('fontes de orçamento');
    if (state.Lancamentos.some(x=>String(x.CartaoID||'')===String(id))) vinculos.push('lançamentos');
    if (state.Recorrentes.some(x=>String(x.CartaoID||'')===String(id))) vinculos.push('recorrentes');
  }
  if (col === 'Categorias') {
    if (state.Lancamentos.some(x=>normalize(x.Categoria)===normalize(item.Nome))) vinculos.push('lançamentos');
    if (state.ComprasCartao.some(x=>normalize(x.Categoria)===normalize(item.Nome))) vinculos.push('compras no cartão');
    if (state.Orcamentos.some(x=>normalize(x.Categoria)===normalize(item.Nome))) vinculos.push('orçamentos');
    if (state.RegrasCategoria.some(x=>normalize(x.Categoria)===normalize(item.Nome))) vinculos.push('regras de categoria');
  }
  if (col === 'Faturas' && state.Lancamentos.some(x=>String(x.FaturaID||'')===String(id)))
    vinculos.push('pagamento(s) — estorne antes');
  if (vinculos.length) {
    toast('Não excluí: ainda há ' + vinculos.join(', ') + ' ligado(s) a este registro.', true);
    return;
  }
  if (col === 'Lancamentos' && (item.TransferenciaID || item.FaturaID)) {
    toast('Este lançamento faz parte de uma transferência/pagamento de fatura. Use Estornar/desfazer na tela própria.', true);
    return;
  }
  if (col === 'ComprasCartao') {
    const cadeia = cadeiaCompra(state, id);
    if (!confirm(`Excluir a compra "${item.Descricao || id}" inteira (${cadeia.length} parcela(s))? As faturas afetadas serão recalculadas.`)) return;
    try {
      const r = excluirCompraCartao(state, id, { idGen:uid });
      if (!r.ok) throw new Error(r.erros.join(' '));
      await mutateMany(r.alteracoes, r.faturaPagaAfetada
        ? 'Compra excluída. Atenção: uma fatura já paga foi afetada e o valor pago foi preservado.'
        : 'Compra excluída e faturas recalculadas.');
    } catch(e) { /* toast já mostrado */ }
    return;
  }
  const comprasVinculadas = col === 'Lancamentos' ? comprasDoLancamento(state, id) : [];
  if (!confirm(`Excluir "${item.Descricao || item.Nome || item.Categoria || id}"?` +
      (comprasVinculadas.length ? ` A compra no cartão vinculada (${comprasVinculadas.length} parcela(s)) também será excluída e as faturas recalculadas.` : ''))) return;
  try {
    if (comprasVinculadas.length) {
      const r = excluirCompraCartao(state, comprasVinculadas[0].ID, { idGen:uid });
      state.Lancamentos = state.Lancamentos.filter(x=>String(x.ID)!==String(id));
      await mutateMany([...r.alteracoes, { colecao:'Lancamentos', op:'delete', item }],
        'Lançamento e compra no cartão excluídos.');
      return;
    }
    if (col === 'Orcamentos'){
      const filhos = [
        ...state.OrcamentoFontes.filter(x=>String(x.OrcamentoID)===String(id))
          .map(x=>({ colecao:'OrcamentoFontes', op:'delete', item:x })),
        ...state.OrcamentoCategorias.filter(x=>String(x.OrcamentoID)===String(id))
          .map(x=>({ colecao:'OrcamentoCategorias', op:'delete', item:x }))];
      state.OrcamentoFontes = state.OrcamentoFontes.filter(x=>String(x.OrcamentoID)!==String(id));
      state.OrcamentoCategorias = state.OrcamentoCategorias.filter(x=>String(x.OrcamentoID)!==String(id));
      state.Orcamentos = state.Orcamentos.filter(x=>String(x.ID)!==String(id));
      await mutateMany([...filhos, { colecao:'Orcamentos', op:'delete', item }], 'Orçamento excluído.');
      return;
    }
    await mutate(col,'delete',item,()=>{ state[col] = state[col].filter(x=>String(x.ID)!==String(id)); });
  } catch(e) { /* toast já mostrado */ }
}

// ---------- eventos / início ----------
document.addEventListener('click', async (e) => {
  if (carregandoDados && !e.target.closest('[data-nav]')) {
    toast('Carregando dados do banco… aguarde um instante.', true); return;
  }
  const nav = e.target.closest('[data-nav]'); if (nav){ view = nav.dataset.nav; sidebarOpen = false; render(); window.scrollTo(0,0); return; }
  const ec = e.target.closest('[data-extrato-conta]'); if (ec){ extratoConta = ec.dataset.extratoConta; extratoDiaChave = ''; render(); return; }
  const ed = e.target.closest('[data-extrato-dia]');
  if (ed){ const d = ed.dataset.extratoDia;
    extratoDiaAberto = extratoDiaAberto === d ? '' : d; extratoDiaTodos = ''; render(); return; }
  const edt = e.target.closest('[data-extrato-dia-todos]');
  if (edt){ extratoDiaTodos = edt.dataset.extratoDiaTodos; render(); return; }
  const edit = e.target.closest('[data-edit]'); if (edit){ const [col,id] = edit.dataset.edit.split(/:(.+)/);
    const item = state[col].find(x=>String(x.ID)===id);
    if (!item){ toast('Registro não encontrado. Atualize a tela.', true); return; }
    if (col === 'Orcamentos') budgetForm(item); else genericForm(col, item); return; }
  const el = e.target.closest('[data-edit-lanc]'); if (el){
    const item = state.Lancamentos.find(x=>String(x.ID)===el.dataset.editLanc);
    if (!item){ toast('Lançamento não encontrado. Atualize a tela.', true); return; }
    lancForm(item); return; }
  const del = e.target.closest('[data-del]'); if (del){ const [col,id] = del.dataset.del.split(/:(.+)/); confirmDelete(col,id); return; }
  const settle = e.target.closest('[data-settle]');
  if (settle){ const r = settleLancamento(state, settle.dataset.settle, todayISO());
    if (r.ok) await mutateMany(r.alteracoes, 'Baixa feita.');
    else toast((r.erros||[]).join(' ') || 'Não consegui baixar.', true); return; }
  const unsettle = e.target.closest('[data-unsettle]');
  if (unsettle){ const r = unsettleLancamento(state, unsettle.dataset.unsettle);
    if (r.ok) await mutateMany(r.alteracoes, 'Baixa desfeita.');
    else toast((r.erros||[]).join(' ') || 'Não consegui desfazer.', true); return; }
  const payF = e.target.closest('[data-pay-fatura]');
  if (payF){ payFaturaForm(payF.dataset.payFatura, false); return; }
  const payP = e.target.closest('[data-pay-parcial]');
  if (payP){ payFaturaForm(payP.dataset.payParcial, true); return; }
  const est = e.target.closest('[data-estornar-fatura]');
  if (est){ if (confirm('Estornar o pagamento desta fatura?')){
      const r = reverseInvoicePayment(state, est.dataset.estornarFatura);
      if (r.ok) await mutateMany(r.alteracoes, 'Fatura estornada.');
      else toast((r.erros||[]).join(' ') || 'Não consegui estornar.', true); } return; }
  const det = e.target.closest('[data-fatura-detalhe]');
  if (det){ faturaDetalhe(det.dataset.faturaDetalhe); return; }
  const reb = e.target.closest('[data-rebuild-faturas]');
  if (reb){
    if (!confirm('Reconstruir as faturas deste cartão a partir das compras? Totais de faturas já pagas são preservados.')) return;
    const r = rebuildFaturasCartao(state, reb.dataset.rebuildFaturas, { idGen:uid });
    if (r.alteracoes.length) await mutateMany(r.alteracoes, 'Faturas reconstruídas a partir das compras.');
    else toast('Faturas já estavam conferindo com as compras.');
    return; }
  const ap = e.target.closest('[data-aporte]');
  if (ap){ aporteForm(ap.dataset.aporte); return; }
  const sug = e.target.closest('[data-criar-sug]');
  if (sug){ const [categoria, valor] = sug.dataset.criarSug.split(/:(.+)/);
    const novo = { ID:uid(), Mes:month, Categoria:categoria, Limite:money(amount(valor)), Responsavel:'Familiar' };
    state.Orcamentos.push(novo); closeModal();
    await mutateMany([{ colecao:'Orcamentos', op:'insert', item:novo }],
      'Orçamento de ' + categoria + ' criado. Edite para separar débito/crédito.'); return; }
  const delImp = e.target.closest('[data-del-importacao]');
  if (delImp){
    const impId = delImp.dataset.delImportacao;
    const ls = state.Lancamentos.filter(l => String(l.ImportacaoID||'') === String(impId));
    const imp = (state.Importacoes || []).find(x => String(x.ID) === String(impId));
    if (!confirm(`Excluir esta importação inteira? Serão removidos ${ls.length} lançamento(s) deste lote. Isso não pode ser desfeito.`)) return;
    const alteracoes = ls.map(l => ({ colecao:'Lancamentos', op:'delete', item:l }));
    state.Lancamentos = state.Lancamentos.filter(l => String(l.ImportacaoID||'') !== String(impId));
    if (imp){ alteracoes.push({ colecao:'Importacoes', op:'delete', item:imp });
      state.Importacoes = state.Importacoes.filter(x => String(x.ID) !== String(impId)); }
    try { await mutateMany(alteracoes, 'Importação excluída (' + ls.length + ' lançamento(s)).'); }
    catch(e) { /* toast já mostrado */ }
    render(); return;
  }
  const act = e.target.closest('[data-act]')?.dataset.act; if (!act) return;
  if (act === 'toggle-menu'){ sidebarOpen = !sidebarOpen; render(); return; }
  if (act === 'prev-month'){ month = shiftMonth(month,-1); render(); }
  if (act === 'next-month'){ month = shiftMonth(month,1); render(); }
  if (act === 'enter-demo'){ mode='demo'; lsSet(LS.mode,mode); loadDemo(); render(); }
  if (act === 'open-config') configForm();
  if (act === 'new-lanc') lancForm(null);
  if (act === 'new-meta') genericForm('Metas', null);
  if (act === 'new-conta') genericForm('Contas', null);
  if (act === 'new-recorrente') genericForm('Recorrentes', null);
  if (act === 'new-cartao') genericForm('Cartoes', null);
  if (act === 'new-compra') compraForm();
  if (act === 'new-orc') budgetForm(null);
  if (act === 'transfer-limite') transferLimiteForm();
  if (act === 'sugerir-orc') sugerirOrcForm();
  if (act === 'share-orc'){
    const orcs = budgetSummary(state, month);
    if (!orcs.length){ toast('Nenhum orçamento neste mês para compartilhar.', true); return; }
    const texto = 'Orçamentos de ' + fmtMonth(month) + ':\n' + orcs
      .map(b => '• ' + (b.Categoria || 'Sem categoria') + ': ' + fmt(b.Utilizado) + ' de ' + fmt(b.Limite) +
        ' (' + amount(b.Percentual).toFixed(0) + '%)').join('\n');
    try {
      if (navigator.share) await navigator.share({ text:texto });
      else if (navigator.clipboard) { await navigator.clipboard.writeText(texto); toast('Resumo copiado.'); }
      else toast(texto);
    } catch(err) {
      if (!err || err.name !== 'AbortError')
        toast('Não consegui compartilhar/copiar: ' + (err.message || err), true);
    }
  }
  if (act === 'new-transfer') transferContaForm();
  if (act === 'extrato') extratoForm();
  if (act === 'new-categoria') genericForm('Categorias', null);
  if (act === 'new-regra') genericForm('RegrasCategoria', null);
  if (act === 'aplicar-regras'){
    const r = applyCategoryRules(state);
    if (r.alterados) await mutateMany(r.alteracoes, r.alterados + ' lançamento(s) recategorizado(s).');
    else toast('Nenhum lançamento mudou com as regras atuais.');
  }
  if (act === 'gerar-recorrentes'){
    const ate = new Date(); ate.setDate(ate.getDate() + 60);
    const r = generateRecurring(state, { deISO:todayISO(),
      ateISO:ate.getFullYear()+'-'+String(ate.getMonth()+1).padStart(2,'0')+'-'+String(ate.getDate()).padStart(2,'0'), idGen:uid });
    if (r.criados.length) await mutateMany(r.alteracoes, r.criados.length + ' recorrente(s) gerado(s).');
    else toast('Nada novo para gerar (já estavam lançados).');
  }
  if (act === 'detectar-recorrentes'){
    const g = detectRecurring(state);
    recOut = g.length ? g.map(x=>`<div class="row"><div><div class="t">${esc(x.descricao)}</div>
      <div class="s">${x.meses} meses · média ${fmt(x.valorMedio)} · dia ${x.dia}</div></div>
      <button class="btn small" data-act="new-recorrente">Cadastrar</button></div>`).join('')
      : '<p class="empty">Nenhum padrão recorrente novo detectado.</p>';
    render();
  }
  if (act === 'preview-import'){
    const texto = document.getElementById('import-texto')?.value || '';
    importTexto = texto;
    let conta = document.getElementById('import-conta')?.value || '';
    // Bradesco: sugere a conta "bradesco naty" (sem forçar — se o Bryan já
    // escolheu outra conta na lista, a escolha dele é que vale).
    if (isBradescoCsv(texto) && !importContaManual) {
      const bn = contas().find(c => normalize(c) === 'bradesco naty');
      if (bn) conta = bn;
    }
    // C6 (PDF): sugere a conta "c6 naty" (ou a primeira conta C6), sem forçar.
    if (isC6Extrato(texto) && !importContaManual) {
      const c6 = contas().find(c => normalize(c) === 'c6 naty') ||
        contas().find(c => normalize(c).includes('c6'));
      if (c6) conta = c6;
    }
    importContaPadrao = conta;
    if (!texto.trim()){
      import2Out = '<p class="warn">⚠ Cole as linhas do extrato ou escolha o arquivo CSV primeiro.</p>';
      render(); toast('Cole as linhas ou escolha o arquivo CSV.', true); return;
    }
    try {
      import2Preview = previewImportText(state, texto, { contaPadrao:conta });
      import2Out = `<p><strong>Prévia:</strong> ${import2Preview.novos} novo(s) · ${import2Preview.duplicados} duplicado(s) (ignorados)${import2Preview.revisar ? ' · ' + import2Preview.revisar + ' para revisar (não entram)' : ''}</p>
        ${import2Preview.formato === 'bradesco' ? `<p class="muted">🏦 Extrato <strong>Bradesco</strong> detectado — conta sugerida: <strong>${esc(conta || 'nenhuma')}</strong> (dá pra trocar em cada lançamento abaixo). Crédito entrou como Entrada e Débito como Saída.</p>` : ''}
        ${import2Preview.formato === 'c6' ? (()=>{ const its = import2Preview.itens;
          const se = money(its.filter(i=>i.Tipo==='Entrada').reduce((a,i)=>a+amount(i.Valor),0));
          const ss = money(its.filter(i=>i.Tipo==='Saída').reduce((a,i)=>a+amount(i.Valor),0));
          const t = import2Preview.totaisExtrato;
          const conf = !t ? '' : (money(t.entradas)===se && money(t.saidas)===ss)
            ? `<br><span class="pos">✓ A soma confere com o cabeçalho do extrato (entradas ${fmt(se)} · saídas ${fmt(ss)}).</span>`
            : `<br><span class="warn">⚠ A soma da prévia (entradas ${fmt(se)} · saídas ${fmt(ss)}) difere do cabeçalho do extrato (entradas ${fmt(t.entradas)} · saídas ${fmt(t.saidas)}).</span>`;
          return `<p class="muted">🏦 Extrato <strong>C6 Bank</strong> detectado${import2Preview.periodo ? ' — período ' + fmtDate(import2Preview.periodo.ini) + ' a ' + fmtDate(import2Preview.periodo.fim) : ''} · conta sugerida: <strong>${esc(conta || 'nenhuma')}</strong> (dá pra trocar em cada lançamento abaixo).${conf}</p>`; })() : ''}
        ${!import2Preview.itens.length ? '<p class="warn">⚠ Nenhum lançamento foi reconhecido nesse texto. Confira se é o CSV do banco (PicPay: Data, Hora, Tipo, Origem / Destino, Valor, Forma de pagamento; Bradesco: Data;Histórico;Docto.;Crédito;Débito), o PDF do C6 Bank ou linhas “dd/mm/aaaa descrição valor”.</p>' : ''}
        ${import2Preview.erros.slice(0,10).map(x=>`<p class="warn">⚠ ${esc(x)}</p>`).join('')}
        ${import2Preview.erros.length > 10 ? `<p class="warn">⚠ …e mais ${import2Preview.erros.length - 10} linha(s) não reconhecida(s).</p>` : ''}
        <p class="muted">Confira e ajuste categoria, conta, forma, responsável e status de cada lançamento antes de confirmar:</p>
        <div class="imp-list">
        ${import2Preview.itens.slice(0,200).map((i,idx)=>`<article class="imp-card${i.duplicado || i.revisar ? ' off' : ''}">
          <div class="imp-top"><span class="imp-data">${fmtDate(i.Data)}</span>
          <span class="imp-amt ${i.Tipo==='Entrada'?'pos':'neg'}">${i.Tipo==='Entrada'?'+':'−'} ${fmt(i.Valor)}</span></div>
          <div class="imp-desc">${esc(i.Descricao)}${i.duplicado?' <span class="chip">duplicado</span>':''}${i.revisar?' <span class="chip">revisar</span>':''}</div>
          ${i.motivoRevisao ? `<div class="imp-motivo">${esc(i.motivoRevisao)}</div>` : ''}
          ${i.Observacoes ? `<div class="imp-obs">${esc(i.Observacoes)}</div>` : ''}
          ${i.duplicado || i.revisar ? '' : `<div class="imp-fields">
            <label>Categoria<select data-imp-idx="${idx}" data-imp-field="Categoria">${optionsHTML(cats(i.Tipo==='Entrada'?'Entrada':'Saída'),i.Categoria||'')}</select></label>
            <label>Nova categoria (opcional)<input data-imp-idx="${idx}" data-imp-field="Categoria" autocomplete="off" placeholder="só se não estiver na lista"></label>
            <label>Conta<select data-imp-idx="${idx}" data-imp-field="Conta">${optionsHTML(contas(),i.Conta||'')}</select></label>
            <label>Tipo<select data-imp-idx="${idx}" data-imp-field="Tipo">${optionsHTML(['Entrada','Saída'],i.Tipo)}</select></label>
            <label>Forma de pagamento<select data-imp-idx="${idx}" data-imp-field="FormaPagamento">${optionsHTML(FORMAS_PAGAMENTO,i.FormaPagamento||'')}</select></label>
            <label>Responsável<select data-imp-idx="${idx}" data-imp-field="Responsavel">${optionsHTML(responsaveis(),i.Responsavel||'Familiar')}</select></label>
            <label>Status<select data-imp-idx="${idx}" data-imp-field="Status">${optionsHTML(['Pago','Recebido','Pendente','Cancelado'],i.Status||'Pago')}</select></label>
          </div>`}
          </article>`).join('')}
        </div>
        ${import2Preview.itens.length > 200 ? '<p class="warn">⚠ Mostrando os 200 primeiros para edição; os demais entram com a categoria sugerida.</p>' : ''}
        <div class="imp-actions">
          ${import2Preview.novos ? '<button class="btn primary" data-act="confirm-import">Confirmar importação</button>' : ''}
          <button class="btn ghost" data-act="cancel-import">Cancelar</button>
        </div>`;
    } catch (err) {
      import2Preview = null;
      import2Out = `<p class="neg"><strong>✗ Não consegui ler esse extrato:</strong> ${esc(err.message || err)}</p>
        <p class="muted">Confira o arquivo/linhas e tente de novo. Se continuar, manda um print desta mensagem.</p>`;
      toast('Erro ao ler o extrato: ' + (err.message || err), true);
    }
    render();
    document.getElementById('import2-out')?.scrollIntoView({ behavior:'smooth', block:'center' });
  }
  if (act === 'confirm-planilha-import'){ await confirmarImportacaoPlanilha(); return; }
  if (act === 'cancel-import'){
    import2Preview = null; import2Out = ''; render();
    toast('Prévia descartada — nada foi importado.');
  }
  if (act === 'confirm-import'){
    if (!import2Preview){ toast('Toque em Ver prévia primeiro.', true); return; }
    try {
      const lote = { ID:uid(), Arquivo:importArquivoNome || 'extrato colado',
        Origem:import2Preview.formato === 'bradesco' ? 'Bradesco'
          : import2Preview.formato === 'c6' ? 'C6 Bank' : 'CSV',
        Quantidade:0, ValorTotal:0, DataImportacao:new Date().toISOString(),
        Responsavel:userEmail || 'Familiar' };
      const r = applyImport(state, import2Preview, { idGen:uid, importacaoId:lote.ID });
      lote.Quantidade = r.criados.length;
      lote.ValorTotal = money(r.criados.reduce((a,l)=>a+amount(l.Valor),0));
      (state.Importacoes = state.Importacoes || []).push(lote);
      await mutateMany([{ colecao:'Importacoes', op:'insert', item:lote }, ...r.alteracoes],
        r.criados.length + ' lançamento(s) importado(s). Lote registrado em Importações realizadas.');
      import2Preview = null; import2Out = ''; importTexto = ''; importArquivoNome = '';
      render();
    } catch (err) {
      import2Out = `<p class="neg"><strong>✗ Importação não realizada:</strong> ${esc(err.message || err)}</p>`;
      render(); toast('Erro ao importar: ' + (err.message || err), true);
    }
  }
  if (act === 'clear-lanc-filters'){ lf = { ...LF_VAZIO }; render(); }
  if (act === 'clear-compra-filters'){ cf = { ...CF_VAZIO }; render(); }
  if (act === 'export-csv') await baixarArquivo('lancamentos-' + month + '.csv', lancamentosCsv(state, month));
  if (act === 'snapshot-patrimonio'){
    const r = patrimonioSnapshot(state, month, uid);
    await mutateMany(r.alteracoes, 'Patrimônio de ' + fmtMonth(month) + ' registrado: ' + fmt(r.item.SaldoTotal));
  }
  if (act === 'reset-demo'){ if (confirm('Restaurar os dados fictícios do demo?')){ state = demoData(); saveDemo(); render(); } }
  if (act === 'refresh'){ try { await sbLoadAll(); render(); toast('Dados atualizados.'); } catch(err){ toast('Erro ao atualizar: '+err.message, true); } }
  if (act === 'logout'){
    const cfg = getConfig(), ses = getSession();
    if (cfg && ses?.access_token) {
      try { await fetchComTimeout(cfg.url.replace(/\/$/,'') + '/auth/v1/logout', {
        method:'POST', headers:{ apikey:cfg.anonKey, Authorization:'Bearer ' + ses.access_token } }, 5000);
      } catch {}
    }
    lsDel(LS.session); lsDel(LS.mode); lsDel(LS.cache);
    mode=''; state=emptyState(); userEmail=''; view='dashboard'; sidebarOpen=false;
    import2Preview=null; import2Out=''; importTexto=''; importArquivoNome=''; importContaPadrao=''; importContaManual=false;
    planilhaDados=null; importPreview=null; recOut=''; extratoConta=''; syncStatus=null;
    lf={ ...LF_VAZIO }; cf={ ...CF_VAZIO }; render();
  }
});
document.addEventListener('input', (e) => {
  if (e.target.dataset && e.target.dataset.impField && e.target.tagName === 'INPUT' && import2Preview){
    const it = import2Preview.itens[Number(e.target.dataset.impIdx)];
    if (it) {
      if (e.target.value.trim()) it[e.target.dataset.impField] = e.target.value.trim();
      else { const sel = document.querySelector(
          `select[data-imp-idx="${e.target.dataset.impIdx}"][data-imp-field="${e.target.dataset.impField}"]`);
        if (sel) it[e.target.dataset.impField] = sel.value; }
    }
    return;
  }
  if (e.target.id === 'search' || e.target.id === 'compra-search'){
    const alvo = e.target.id === 'search' ? lf : cf; alvo.busca = e.target.value;
    const pos = e.target.selectionStart; render();
    const el = document.getElementById(e.target.id); el?.focus(); el?.setSelectionRange(pos,pos); }
});
document.addEventListener('change', (e) => {
  if (e.target.dataset && e.target.dataset.impField && import2Preview){
    const it = import2Preview.itens[Number(e.target.dataset.impIdx)];
    if (it) it[e.target.dataset.impField] = e.target.value;
    return;
  }
  if (e.target.id === 'import-texto') importTexto = e.target.value;
  if (e.target.id === 'import-conta') importContaManual = true;
  if (e.target.dataset && e.target.dataset.lf){ lf[e.target.dataset.lf] = e.target.value; render(); }
  if (e.target.dataset && e.target.dataset.cf){ cf[e.target.dataset.cf] = e.target.value; render(); }
  if (e.target.id === 'bills-days'){ billsDays = Number(e.target.value) || 30; render(); }
  if (e.target.id === 'rep-tipo'){ repTipo = e.target.value; render(); }
  if (e.target.id === 'rep-categoria'){ repCategoria = e.target.value; render(); }
  if (e.target.id === 'rep-conta'){ repConta = e.target.value; render(); }
  if (e.target.id === 'rep-cartao'){ repCartao = e.target.value; render(); }
  if (e.target.id === 'global-month' && /^\d{4}-(0[1-9]|1[0-2])$/.test(e.target.value)){ month = e.target.value; render(); }
  if (e.target.id === 'import-file' && e.target.files?.[0]) previewImport(e.target.files[0]);
  if (e.target.id === 'import-csv' && e.target.files?.[0]){
    const file = e.target.files[0];
    importArquivoNome = file.name; importContaManual = false;
    const ehPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
    const leitor = ehPdf ? lerExtratoPdf(file) : lerArquivoTexto(file);
    leitor.then(t => { importTexto = t;
      const ta = document.getElementById('import-texto');
      if (ta) ta.value = t; toast(ehPdf ? 'PDF lido — toque em Ver prévia.' : 'Arquivo lido — toque em Ver prévia.'); })
      .catch(err => { import2Out = `<p class="neg"><strong>✗ Não consegui ler o arquivo:</strong> ${esc(err.message || err)}</p>`;
        render(); toast('Erro ao ler o arquivo: ' + (err.message || err), true); });
  }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape'){ closeModal(); if (sidebarOpen){ sidebarOpen=false; render(); } } });

async function init(){
  if (window.NF3_FORCE_DEMO && mode !== 'supabase') mode = 'demo';
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js')
    .then(reg => reg.addEventListener('updatefound', () =>
      toast('Nova versão do app disponível: feche e abra de novo para atualizar.')))
    .catch(()=>{});
  if (mode === 'demo'){ loadDemo(); render(); return; }
  if (mode === 'supabase' && getConfig() && getSession()){
    userEmail = getSession().email || '';
    try { await sbRefreshIfNeeded(); }
    catch(err){ lsDel(LS.session); lsDel(LS.mode); lsDel(LS.cache); mode=''; state=emptyState(); render();
      toast(err.message, true); return; }
    loadCache(); render();
    try { await sbLoadAll(); render(); }
    catch(err){ toast('Sem conexão com o Supabase — mostrando cache. '+err.message, true); }
    return;
  }
  mode = ''; render();
}
window.addEventListener('error', e => { if (e.message) toast('Erro na tela: ' + e.message, true); });
window.addEventListener('unhandledrejection', e => {
  toast('Erro: ' + ((e.reason && e.reason.message) || e.reason || 'desconhecido'), true); });
init();
