const nomesMeses = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", 
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
];

// Dados pessoais/financeiros carregados exclusivamente do Supabase (config_mensal) após login
let locadorNomeAtualGlobal = "";
let locadorCpfAtualGlobal = "";
let whatsappNomeAtualGlobal = "Administração";
let whatsappNumeroAtualGlobal = "";
let schemaConfigContatoDisponivel = false;
let schemaEnviadoEmDisponivel = false;
let schemaConviteExpiraDisponivel = false;

// Configuração de acréscimo automático para pagamento via Pix
const CHAVE_LOCAL_ACRESCIMO_PIX = 'clemenceau_acrescimo_pix_v1';
let acrescimoPixTipoGlobal = 'fixo'; // 'fixo' (R$) ou 'percentual' (%)
let acrescimoPixValorGlobal = 0;
let schemaAcrescimoPixConfigDisponivel = false;
let schemaAcrescimoPixUnidadeDisponivel = false;
(() => {
  try {
    const raw = JSON.parse(localStorage.getItem(CHAVE_LOCAL_ACRESCIMO_PIX) || 'null');
    if (raw && typeof raw === 'object') {
      acrescimoPixTipoGlobal = String(raw.tipo || 'fixo').toLowerCase() === 'percentual' ? 'percentual' : 'fixo';
      acrescimoPixValorGlobal = Math.max(parseFloat(raw.valor) || 0, 0);
    }
  } catch (e) {}
})();

// Controle de integridade / concorrência do salvamento incremental
let salvandoEstadoAgora = false;
let reexecutarSalvarAposAtual = false;
let temAlteracoesPendentesSalvar = false;
let idsUnidadesExcluidas = new Set();
let idsGastosExcluidos = new Set();
let idsContasExcluidos = new Set();
let arquivosComprovantesPendentesRemocao = new Set();

// Limites de tamanho para upload de comprovantes
const MAX_TAMANHO_PDF_MB = 2;              // Máximo permitido para PDFs (2 MB)
const MAX_TAMANHO_IMAGEM_ORIGINAL_MB = 15; // Máximo permitido para imagem bruta antes de comprimir (15 MB)
const MAX_TAMANHO_FINAL_UPLOAD_MB = 2;     // Máximo final enviado ao Supabase após otimização (2 MB)

// Limites de referência do plano gratuito do Supabase (confira valores vigentes em Usage/Billing no painel)
const LIMITES_PLANO_FREE = {
  storageBytes: 1024 * 1024 * 1024, // 1 GB (1.024 MB)
  dbBytes: 500 * 1024 * 1024,       // 500 MB
  mau: 50000,                       // 50.000 usuários ativos/mês (estimativa)
  maxArquivoBytes: 50 * 1024 * 1024 // 50 MB por arquivo (referência)
};
let usoSupabaseJaCarregado = false;

// Estado da área de Dinheiro em Caixa (exclusiva do admin)
let schemaCaixaDisponivel = false;
let caixaDadosCarregados = false;
let listaMovimentosCaixaCache = [];
let observacoesCaixaCache = {}; // chave ('global' ou 'YYYY_M') -> { texto, atualizado_em }
let idMovCaixaEditando = null;
let dinheiroRecebidoMesAtualCache = 0;
let gastosMesAtualCache = 0;
let dinheiroSobrouMesAtualCache = 0;

// Regra automática de vencimento e multa por atraso (vigente a partir de Janeiro/2027)
const DIA_VENCIMENTO_PADRAO = 16;
const DIA_INICIO_AVISO_PADRAO = 14;
const INICIO_MULTA_ANO_PADRAO = 2027;
const INICIO_MULTA_MES_PADRAO = 0; // 0 = Janeiro (chave_mes '2027_0')
const MULTA_ATE_5_DIAS_PCT = 10;
const MULTA_ACIMA_5_DIAS_PCT = 20;
const CHAVE_LOCAL_CONFIG_VENC = 'clemenceau_config_vencimento_v2';
const CHAVE_LOCAL_TEMPLATES_WPP = 'clemenceau_templates_cobranca_wpp_v1';

let configVencimentoAtual = carregarConfigVencimentoLocal();
let schemaMultaAtrasoDisponivel = false;
let schemaConfigVencimentoDisponivel = false;
let schemaVigenciaMultaDisponivel = false;
let listaCobrancasCache = [];
let chavePixAtualGlobal = "";
let beneficiarioPixAtualGlobal = "";
let modalAvisoVencimentoJaExibidoNaSessao = false;
let mesUrgenteAvisoModal = null;
let cobrancaModalAtual = null;

function normalizarMesIdx(val, fallback = INICIO_MULTA_MES_PADRAO) {
  const n = parseInt(val, 10);
  if (!isNaN(n) && n >= 0 && n <= 11) return n;
  return fallback;
}

function carregarConfigVencimentoLocal() {
  try {
    const raw = JSON.parse(localStorage.getItem(CHAVE_LOCAL_CONFIG_VENC) || 'null');
    if (raw && typeof raw === 'object') {
      const dv = Math.min(Math.max(parseInt(raw.diaVencimento, 10) || DIA_VENCIMENTO_PADRAO, 1), 31);
      const da = Math.min(Math.max(parseInt(raw.diaInicioAviso, 10) || DIA_INICIO_AVISO_PADRAO, 1), dv);
      const ia = Math.min(Math.max(parseInt(raw.inicioMultaAno, 10) || INICIO_MULTA_ANO_PADRAO, 2024), 2100);
      const im = normalizarMesIdx(raw.inicioMultaMes, INICIO_MULTA_MES_PADRAO);
      return { diaVencimento: dv, diaInicioAviso: da, inicioMultaAno: ia, inicioMultaMes: im };
    }
  } catch (e) {}
  return {
    diaVencimento: DIA_VENCIMENTO_PADRAO,
    diaInicioAviso: DIA_INICIO_AVISO_PADRAO,
    inicioMultaAno: INICIO_MULTA_ANO_PADRAO,
    inicioMultaMes: INICIO_MULTA_MES_PADRAO
  };
}

function isMesNaVigenciaMulta(chaveMes, cfg = configVencimentoAtual) {
  const num = chaveMesParaNumero(chaveMes);
  if (num < 0) return false;
  const ia = parseInt(cfg?.inicioMultaAno, 10) || INICIO_MULTA_ANO_PADRAO;
  const im = normalizarMesIdx(cfg?.inicioMultaMes, INICIO_MULTA_MES_PADRAO);
  return num >= (ia * 12 + im);
}

function formatarInicioVigenciaMulta(cfg = configVencimentoAtual) {
  const ia = parseInt(cfg?.inicioMultaAno, 10) || INICIO_MULTA_ANO_PADRAO;
  const im = normalizarMesIdx(cfg?.inicioMultaMes, INICIO_MULTA_MES_PADRAO);
  return `${nomesMeses[im]}/${ia}`;
}

let supabaseClient = null;
let perfilAtual = null;
let meuGrafico = null;
let timerAutoSave = null;
let dadosUnidadeMoradorAtual = null;
let tokenConviteAtual = null;
let dadosConviteAtual = null;
let listaOcorrenciasCache = [];
let listaPerfisCache = [];
let ultimoConviteGerado = null;
let ultimaOcorrenciaRegistrada = null;
let configReciboAtual = {
  locador: "Administração",
  cpf: "",
  beneficiarioPix: ""
};

// =====================================================================
// UTILITÁRIOS GERAIS
// =====================================================================

function escapeHtml(texto) {
  if (texto === null || texto === undefined) return '';
  return String(texto)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function escapeJsAttr(texto) {
  const safe = String(texto ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/</g, '\\x3c')
    .replace(/>/g, '\\x3e');
  return escapeHtml(safe);
}

function extrairDataIsoSP(timestampIso) {
  if (!timestampIso) return '';
  const dt = new Date(timestampIso);
  if (isNaN(dt.getTime())) return '';
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric', month: '2-digit', day: '2-digit'
    });
    const parts = fmt.formatToParts(dt);
    const ano = parts.find(p => p.type === 'year').value;
    const mes = parts.find(p => p.type === 'month').value;
    const dia = parts.find(p => p.type === 'day').value;
    return `${ano}-${mes}-${dia}`;
  } catch (e) {
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  }
}

function aplicarConfigGlobalDoBanco(cfgGlobal = {}, cfgMes = {}) {
  const temContato = ('locador_nome' in cfgGlobal) || ('locador_nome' in cfgMes) || ('whatsapp_numero' in cfgGlobal) || ('whatsapp_numero' in cfgMes);
  if (temContato) {
    schemaConfigContatoDisponivel = true;
  }

  chavePixAtualGlobal = cfgMes.chave_pix || cfgGlobal.chave_pix || "";
  beneficiarioPixAtualGlobal = cfgMes.beneficiario_pix || cfgGlobal.beneficiario_pix || "";
  locadorNomeAtualGlobal = cfgGlobal.locador_nome || cfgMes.locador_nome || "";
  locadorCpfAtualGlobal = formatarCpfBR(cfgGlobal.locador_cpf || cfgMes.locador_cpf || "");
  whatsappNomeAtualGlobal = cfgGlobal.whatsapp_nome || cfgMes.whatsapp_nome || "Administração";
  whatsappNumeroAtualGlobal = limparNumeroTelefone(cfgGlobal.whatsapp_numero || cfgMes.whatsapp_numero || "");

  configReciboAtual = {
    locador: locadorNomeAtualGlobal || 'Administração',
    cpf: locadorCpfAtualGlobal,
    beneficiarioPix: beneficiarioPixAtualGlobal
  };

  atualizarConfigAcrescimoPixAPartirBanco(cfgGlobal, cfgMes);
}

function usaMetodoPix(modo1, modo2) {
  return String(modo1 || '').trim().toLowerCase() === 'pix' ||
         String(modo2 || '').trim().toLowerCase() === 'pix';
}

function calcularAcrescimoPix(baseValor, tipo = acrescimoPixTipoGlobal, valorCfg = acrescimoPixValorGlobal) {
  const val = Math.max(parseFloat(valorCfg) || 0, 0);
  const base = Math.max(parseFloat(baseValor) || 0, 0);
  if (val <= 0) return 0;
  if (String(tipo || 'fixo').trim().toLowerCase() === 'percentual') {
    return Math.round(base * (val / 100) * 100) / 100;
  }
  return Math.round(val * 100) / 100;
}

function formatarRegraAcrescimoPix(tipo = acrescimoPixTipoGlobal, valorCfg = acrescimoPixValorGlobal) {
  const val = Math.max(parseFloat(valorCfg) || 0, 0);
  if (val <= 0) return '';
  if (String(tipo || 'fixo').trim().toLowerCase() === 'percentual') {
    return `+ ${val.toFixed(2).replace('.', ',')}%`;
  }
  return `+ ${formatarMoeda(val)}`;
}

function atualizarConfigAcrescimoPixAPartirBanco(cfgGlobal = {}, cfgMes = {}) {
  const temColuna = ('acrescimo_pix_valor' in cfgGlobal) ||
                    ('acrescimo_pix_valor' in cfgMes) ||
                    ('acrescimo_pix_tipo' in cfgGlobal) ||
                    ('acrescimo_pix_tipo' in cfgMes);

  if (temColuna) {
    schemaAcrescimoPixConfigDisponivel = true;
    const fonte = ('acrescimo_pix_valor' in cfgGlobal || 'acrescimo_pix_tipo' in cfgGlobal) ? cfgGlobal : cfgMes;
    const tipoBanco = String(fonte.acrescimo_pix_tipo || 'fixo').trim().toLowerCase();
    acrescimoPixTipoGlobal = tipoBanco === 'percentual' ? 'percentual' : 'fixo';
    acrescimoPixValorGlobal = Math.max(parseFloat(fonte.acrescimo_pix_valor) || 0, 0);
    try {
      localStorage.setItem(CHAVE_LOCAL_ACRESCIMO_PIX, JSON.stringify({
        tipo: acrescimoPixTipoGlobal,
        valor: acrescimoPixValorGlobal
      }));
    } catch (e) {}
  }

  const elAviso = document.getElementById('avisoSchemaAcrescimoPixSql');
  if (elAviso) {
    elAviso.style.display = schemaAcrescimoPixConfigDisponivel ? 'none' : 'block';
  }

  const elTipo = document.getElementById('acrescimoPixTipoGlobal');
  const elVal = document.getElementById('acrescimoPixValorGlobal');
  if (elTipo && document.activeElement !== elTipo) {
    elTipo.value = acrescimoPixTipoGlobal;
  }
  if (elVal && document.activeElement !== elVal) {
    elVal.value = acrescimoPixValorGlobal > 0 ? acrescimoPixValorGlobal.toFixed(2) : '';
  }

  atualizarPreviewAcrescimoPixAdmin();
}

function atualizarPreviewAcrescimoPixAdmin() {
  const elTipo = document.getElementById('acrescimoPixTipoGlobal');
  const elVal = document.getElementById('acrescimoPixValorGlobal');
  const elPrev = document.getElementById('acrescimoPixPreviewAdmin');
  const elAtalho = document.getElementById('btnAtalhoAcrescimoPix');

  const tipo = String(elTipo?.value || acrescimoPixTipoGlobal || 'fixo').toLowerCase() === 'percentual'
    ? 'percentual'
    : 'fixo';
  const rawVal = elVal ? elVal.value : String(acrescimoPixValorGlobal || '');
  const val = Math.max(parseFloat(rawVal) || 0, 0);

  if (elPrev) {
    if (val <= 0) {
      elPrev.className = 'pix-acrescimo-preview is-off';
      elPrev.textContent = 'Desativado (0,00 = sem acréscimo para Pix)';
    } else {
      const exemploBase = 1500;
      const exemploAcresc = calcularAcrescimoPix(exemploBase, tipo, val);
      const exemploTotal = exemploBase + exemploAcresc;
      elPrev.className = 'pix-acrescimo-preview is-ativo';
      if (tipo === 'percentual') {
        elPrev.textContent = `Ativo: + ${val.toFixed(2).replace('.', ',')}% sobre Aluguel + Condomínio (ex.: ${formatarMoeda(exemploBase)} → ${formatarMoeda(exemploTotal)})`;
      } else {
        elPrev.textContent = `Ativo: + ${formatarMoeda(val)} quando o método for Pix (ex.: ${formatarMoeda(exemploBase)} → ${formatarMoeda(exemploTotal)})`;
      }
    }
  }

  if (elAtalho) {
    elAtalho.textContent = val > 0
      ? `➕ Acréscimo Pix (${formatarRegraAcrescimoPix(tipo, val)})`
      : '➕ Acréscimo Pix';
  }
}

function irParaConfigAcrescimoPix() {
  const btnComp = document.getElementById('tabBtnComprovantes');
  if (btnComp) {
    abrirAba('abaComprovantes', btnComp);
  }
  const card = document.getElementById('cardConfigAcrescimoPix');
  if (card) {
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  const inp = document.getElementById('acrescimoPixValorGlobal');
  if (inp) {
    setTimeout(() => inp.focus(), 250);
  }
}

async function salvarConfigAcrescimoPixAdmin() {
  const elTipo = document.getElementById('acrescimoPixTipoGlobal');
  const elVal = document.getElementById('acrescimoPixValorGlobal');
  const btn = document.getElementById('btnSalvarAcrescimoPix');

  const tipo = String(elTipo?.value || 'fixo').toLowerCase() === 'percentual' ? 'percentual' : 'fixo';
  const valor = Math.round(Math.max(parseFloat(elVal?.value) || 0, 0) * 100) / 100;

  if (elVal) elVal.value = valor > 0 ? valor.toFixed(2) : '';
  acrescimoPixTipoGlobal = tipo;
  acrescimoPixValorGlobal = valor;
  try {
    localStorage.setItem(CHAVE_LOCAL_ACRESCIMO_PIX, JSON.stringify({ tipo, valor }));
  } catch (e) {}
  atualizarPreviewAcrescimoPixAdmin();

  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ Salvando...';
  }

  try {
    if (schemaAcrescimoPixConfigDisponivel) {
      const payload = {
        acrescimo_pix_tipo: tipo,
        acrescimo_pix_valor: valor
      };

      const { data: updGlobal, error: errGlob } = await supabaseClient
        .from('config_mensal')
        .update(payload)
        .eq('chave_mes', 'global')
        .select('chave_mes');
      if (errGlob) throw errGlob;

      if (!updGlobal || updGlobal.length === 0) {
        const { error: errUps } = await supabaseClient
          .from('config_mensal')
          .upsert({ chave_mes: 'global', ...payload }, { onConflict: 'chave_mes' });
        if (errUps) throw errUps;
      }

      const chaveAtual = ObterChaveAtual();
      if (chaveAtual && chaveAtual !== 'global') {
        await supabaseClient
          .from('config_mensal')
          .update(payload)
          .eq('chave_mes', chaveAtual);
      }

      await sincronizarMultasAtrasoNoBanco(null);

      const resumo = valor > 0
        ? `✅ Acréscimo Pix salvo (${formatarRegraAcrescimoPix(tipo, valor)})! Unidades em aberto com Pix foram atualizadas.`
        : '✅ Acréscimo Pix desativado (0,00) e salvo no Supabase!';
      mostrarToast(resumo, 'success', 4800);
    } else {
      mostrarToast('⚠️ Acréscimo Pix salvo apenas neste navegador. Execute sql_acrescimo_pix.sql no SQL Editor do Supabase para salvar na nuvem e travar no servidor.', 'warning', 6000);
    }

    await carregarData();
    await carregarCobrancasAdmin();
  } catch (err) {
    mostrarToast('Erro ao salvar acréscimo Pix: ' + err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '💾 Salvar Acréscimo Pix';
    }
  }
}

function atualizarBadgeAcrescimoPixLinha(tr, acrescimoPix, pago = false) {
  if (!tr) return;
  const totalTd = tr.querySelector('.valor-total')?.closest('td');
  if (!totalTd) return;
  let badge = totalTd.querySelector('.badge-acrescimo-pix-mini');
  const val = Math.round((parseFloat(acrescimoPix) || 0) * 100) / 100;
  if (val > 0) {
    if (!badge) {
      badge = document.createElement('div');
      badge.className = 'badge-acrescimo-pix-mini';
      totalTd.appendChild(badge);
    }
    const pref = pago ? 'Pix pago' : '+ Acrésc. Pix';
    badge.title = 'Acréscimo automático aplicado por pagamento via Pix';
    badge.textContent = `${pref}: ${formatarMoeda(val)}`;
  } else if (badge) {
    badge.remove();
  }
}

function montarDetalheValoresMoradorHtml(u, infoAtraso, acrescimoPixExibir) {
  const valAluguel = parseFloat(u.valor_aluguel) || 0;
  const valCond = parseFloat(u.valor_condominio) || 0;
  const valMulta = parseFloat(u.valor_multa) || 0;
  const valMultaAtraso = u.pago ? (parseFloat(u.multa_atraso) || 0) : infoAtraso.multaAtraso;
  const partesDetalhe = [];
  if (valAluguel > 0 || valCond > 0) {
    partesDetalhe.push(`Aluguel: ${formatarMoeda(valAluguel)}`);
    partesDetalhe.push(`Condomínio: ${formatarMoeda(valCond)}`);
  } else if (infoAtraso.baseValor > 0) {
    partesDetalhe.push(`Base: ${formatarMoeda(infoAtraso.baseValor)}`);
  }
  if (valMulta > 0) {
    partesDetalhe.push(`<strong style="color:#c0392b;">Multas/Encargos: ${formatarMoeda(valMulta)}</strong>`);
  }
  if (valMultaAtraso > 0) {
    const pctTxt = (u.pago ? (parseFloat(u.pct_multa_atraso) || 0) : infoAtraso.pctMulta);
    const diasTxt = (u.pago ? (parseInt(u.dias_atraso, 10) || 0) : infoAtraso.diasAtraso);
    partesDetalhe.push(`<strong style="color:#922b21;">Multa atraso (${pctTxt}%${diasTxt > 0 ? ' • ' + diasTxt + 'd' : ''}): ${formatarMoeda(valMultaAtraso)}</strong>`);
  }
  if (acrescimoPixExibir > 0) {
    partesDetalhe.push(`<strong style="color:#9c640c;">Acréscimo Pix: ${formatarMoeda(acrescimoPixExibir)}</strong>`);
  }
  if (!u.pago) {
    partesDetalhe.push(`<span style="color:#555;">Venc.: ${infoAtraso.dataVencBR}</span>`);
  }
  return partesDetalhe.join(' + ');
}

function formatarMoeda(valor) {
  const num = parseFloat(valor) || 0;
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatarDataBR(dataIso) {
  if (!dataIso) return '-';
  const partes = dataIso.split('-');
  if (partes.length !== 3) return dataIso;
  return `${partes[2]}/${partes[1]}/${partes[0]}`;
}

function normalizarEmail(emailInput) {
  return emailInput.trim().toLowerCase().replace(/\s+/g, '');
}

function limparNumeroTelefone(tel) {
  return String(tel || '').replace(/\D/g, '');
}

function formatarTelefoneBR(tel) {
  const digits = limparNumeroTelefone(tel);
  if (!digits) return '';
  let local = digits;
  if (local.startsWith('55') && local.length >= 12) {
    local = local.slice(2);
  }
  if (local.length === 11) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  }
  if (local.length === 10) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
  }
  return tel;
}

function formatarCpfBR(cpf) {
  const digits = String(cpf || '').replace(/\D/g, '');
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
  }
  return String(cpf || '').trim();
}

function montarLinkWhatsapp(celular, mensagem) {
  let digits = limparNumeroTelefone(celular);
  if (!digits) {
    return `https://wa.me/?text=${encodeURIComponent(mensagem)}`;
  }
  if (digits.length === 10 || digits.length === 11) {
    digits = '55' + digits;
  }
  return `https://wa.me/${digits}?text=${encodeURIComponent(mensagem)}`;
}

function buscarPerfilMoradorPorApt(apt) {
  if (!apt) return null;
  const alvo = apt.trim().toLowerCase();
  return (listaPerfisCache || []).find(
    p => p.role === 'morador' && p.apt && p.apt.trim().toLowerCase() === alvo
  ) || null;
}

function gerarTokenAleatorio() {
  if (window.crypto && window.crypto.randomUUID) {
    return window.crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  }
  return Math.random().toString(36).substring(2) + Date.now().toString(36);
}

function montarUrlConvite(token) {
  const baseUrl = window.location.origin + window.location.pathname;
  return `${baseUrl}?convite=${encodeURIComponent(token)}`;
}

function setStatusSync(estado, texto) {
  const badge = document.getElementById('statusSyncNuvem');
  if (!badge) return;
  badge.className = 'sync-badge ' + estado;
  badge.textContent = texto;
}

// =====================================================================
// SISTEMA DE NOTIFICAÇÕES TOAST E ÁREA DE ARRASTAR ARQUIVOS (DROPZONE)
// =====================================================================

function mostrarToast(mensagem, tipo = 'auto', duracao = 4200) {
  const texto = String(mensagem || '').trim();
  if (!texto) return;

  let tipoFinal = tipo;
  if (tipoFinal === 'auto') {
    const low = texto.toLowerCase();
    if (texto.startsWith('✅') || low.includes('sucesso') || low.includes('copiad') || low.includes('salvo')) {
      tipoFinal = 'success';
    } else if (texto.startsWith('❌') || low.startsWith('erro') || low.includes('inválid') || low.includes('muito grande') || low.includes('não encontrado')) {
      tipoFinal = 'error';
    } else if (texto.startsWith('⚠️') || low.startsWith('por favor') || low.startsWith('selecione') || low.startsWith('informe') || low.startsWith('como você') || low.startsWith('não há') || low.startsWith('você já') || low.includes('restritas') || low.includes('recusado') || low.includes('vazio')) {
      tipoFinal = 'warning';
    } else {
      tipoFinal = 'info';
    }
  }

  const icones = {
    success: '✅',
    error: '❌',
    warning: '⚠️',
    info: 'ℹ️'
  };

  // Remove emoji duplicado no início caso o toast já exiba o ícone da categoria
  const textoLimpo = texto.replace(/^(✅|❌|⚠️|ℹ️|📋)\s*/u, '');

  let container = document.getElementById('toastContainer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toastContainer';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = `toast-item toast-${tipoFinal}`;

  const iconSpan = document.createElement('span');
  iconSpan.className = 'toast-icon';
  iconSpan.textContent = icones[tipoFinal] || icones.info;

  const msgSpan = document.createElement('span');
  msgSpan.className = 'toast-msg';
  msgSpan.textContent = textoLimpo;

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'toast-close';
  closeBtn.setAttribute('aria-label', 'Fechar notificação');
  closeBtn.textContent = '×';

  const removerToast = () => {
    if (toast.classList.contains('toast-hiding')) return;
    toast.classList.add('toast-hiding');
    setTimeout(() => {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 240);
  };

  closeBtn.addEventListener('click', removerToast);

  toast.appendChild(iconSpan);
  toast.appendChild(msgSpan);
  toast.appendChild(closeBtn);
  container.appendChild(toast);

  const tempoReal = tipoFinal === 'error' ? Math.max(duracao, 5500) : duracao;
  setTimeout(removerToast, tempoReal);
}

function arquivoAceitoPeloInput(file, acceptStr) {
  if (!acceptStr || !file) return true;
  const regras = acceptStr.split(',').map(r => r.trim().toLowerCase()).filter(Boolean);
  if (regras.length === 0) return true;

  const nome = (file.name || '').toLowerCase();
  const mime = (file.type || '').toLowerCase();

  return regras.some(regra => {
    if (regra.startsWith('.')) {
      return nome.endsWith(regra);
    }
    if (regra.endsWith('/*')) {
      const prefixo = regra.slice(0, -1);
      return mime.startsWith(prefixo);
    }
    return mime === regra;
  });
}

function atualizarVisualDropzone(inputEl) {
  if (!inputEl || !inputEl.id) return;
  const zone = document.querySelector(`.dropzone-area[data-input-id="${inputEl.id}"]`);
  const badge = document.getElementById(`dropzoneInfo_${inputEl.id}`);
  if (!zone || !badge) return;

  const file = inputEl.files && inputEl.files[0];
  if (file) {
    zone.classList.add('has-file');
    badge.textContent = `📎 ${file.name} (${formatarTamanhoArquivo(file.size)})`;
  } else {
    zone.classList.remove('has-file');
    badge.textContent = '';
  }
}

function limparDropzone(inputId) {
  const input = document.getElementById(inputId);
  if (input) {
    input.value = '';
    atualizarVisualDropzone(input);
  }
}

function inicializarDropzones() {
  document.querySelectorAll('.dropzone-area').forEach(zone => {
    if (zone.dataset.dzBound === '1') return;
    zone.dataset.dzBound = '1';

    const inputId = zone.getAttribute('data-input-id');
    const input = document.getElementById(inputId);
    if (!input) return;

    zone.addEventListener('click', (e) => {
      if (e.target === input) return;
      input.click();
    });

    input.addEventListener('change', () => {
      atualizarVisualDropzone(input);
    });

    zone.addEventListener('dragenter', (e) => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.add('drag-over');
    });

    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.add('drag-over');
    });

    zone.addEventListener('dragleave', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!zone.contains(e.relatedTarget)) {
        zone.classList.remove('drag-over');
      }
    });

    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.remove('drag-over');

      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;

      const file = files[0];
      if (!arquivoAceitoPeloInput(file, input.getAttribute('accept'))) {
        mostrarToast(`Formato de arquivo não aceito neste campo (${file.name}).`, 'error');
        return;
      }

      try {
        const dt = new DataTransfer();
        dt.items.add(file);
        input.files = dt.files;
      } catch (err) {
        console.warn('DataTransfer fallback:', err);
      }

      atualizarVisualDropzone(input);
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });
}

// =====================================================================
// INICIALIZAÇÃO E AUTENTICAÇÃO (LOGIN NORMAL + LINK DE CONVITE)
// =====================================================================

async function iniciarAplicacao() {
  const configInvalida = !SUPABASE_CONFIG || 
    !SUPABASE_CONFIG.url || 
    SUPABASE_CONFIG.url.includes('COLE_AQUI') || 
    !SUPABASE_CONFIG.anonKey || 
    SUPABASE_CONFIG.anonKey.includes('COLE_AQUI');

  if (configInvalida) {
    mostrarTela('telaLogin');
    document.getElementById('avisoConfig').style.display = 'block';
    return;
  }

  supabaseClient = window.supabase.createClient(SUPABASE_CONFIG.url, SUPABASE_CONFIG.anonKey);

  // Verifica se o link acessado possui ?convite=TOKEN
  const params = new URLSearchParams(window.location.search);
  const conviteParam = params.get('convite');
  if (conviteParam) {
    tokenConviteAtual = conviteParam.trim();
    await abrirTelaConvite(tokenConviteAtual);
    return;
  }

  const { data: { session } } = await supabaseClient.auth.getSession();
  if (session && session.user) {
    await carregarPerfilERedirecionar(session.user);
  } else {
    mostrarTela('telaLogin');
  }
}

function mostrarTela(idTela) {
  const telas = ['telaLoading', 'telaLogin', 'telaConvite', 'areaMorador', 'areaRelatorio'];
  telas.forEach(t => {
    const el = document.getElementById(t);
    if (el) el.style.display = 'none';
  });

  const alvo = document.getElementById(idTela);
  if (alvo) {
    alvo.style.display = (idTela === 'telaLogin' || idTela === 'telaLoading' || idTela === 'telaConvite') ? 'flex' : 'block';
  }
}

function irParaLoginNormal() {
  window.history.replaceState({}, document.title, window.location.pathname);
  tokenConviteAtual = null;
  mostrarTela('telaLogin');
}

async function abrirTelaConvite(token) {
  mostrarTela('telaConvite');
  const erroBox = document.getElementById('conviteErroBox');
  const resumoBox = document.getElementById('conviteDadosUnidade');
  const formBox = document.getElementById('formConvite');

  erroBox.style.display = 'none';
  resumoBox.style.display = 'none';
  formBox.style.display = 'none';

  try {
    const { data, error } = await supabaseClient.rpc('obter_convite', { p_token: token });
    if (error) throw error;

    if (!data || !data.valido) {
      erroBox.textContent = (data && data.erro)
        ? data.erro
        : (data && data.expirado ? 'Este link de convite expirou. Solicite um novo link à administração.' : 'Link de convite inválido ou expirado.');
      erroBox.style.display = 'block';
      return;
    }

    if (data.usado) {
      erroBox.textContent = 'Este link de convite já foi utilizado. Entre abaixo usando o e-mail e a senha que você cadastrou.';
      erroBox.style.display = 'block';
      return;
    }

    dadosConviteAtual = data;
    document.getElementById('conviteExibeApt').textContent = data.apt;
    document.getElementById('conviteExibeMorador').textContent = data.morador || 'Condômino';
    const linhaCel = document.getElementById('conviteLinhaCelular');
    const exibeCel = document.getElementById('conviteExibeCelular');
    if (linhaCel && exibeCel) {
      if (data.celular) {
        exibeCel.textContent = formatarTelefoneBR(data.celular);
        linhaCel.style.display = 'flex';
      } else {
        linhaCel.style.display = 'none';
      }
    }
    const linhaEnt = document.getElementById('conviteLinhaDataEntrada');
    const exibeEnt = document.getElementById('conviteExibeDataEntrada');
    if (linhaEnt && exibeEnt) {
      if (data.data_entrada) {
        exibeEnt.textContent = formatarDataBR(data.data_entrada);
        linhaEnt.style.display = 'flex';
      } else {
        linhaEnt.style.display = 'none';
      }
    }
    document.getElementById('conviteExibeAluguel').textContent = formatarMoeda(data.valor_aluguel);
    document.getElementById('conviteExibeCondominio').textContent = formatarMoeda(data.valor_condominio);
    document.getElementById('conviteExibeTotal').textContent = formatarMoeda(data.valor_total);

    resumoBox.style.display = 'block';
    formBox.style.display = 'block';
  } catch (err) {
    erroBox.textContent = 'Erro ao validar o convite: ' + err.message;
    erroBox.style.display = 'block';
  }
}

async function concluirCadastroConvite(event) {
  event.preventDefault();
  if (!tokenConviteAtual || !dadosConviteAtual) return;

  const email = normalizarEmail(document.getElementById('conviteEmailEscolha').value);
  const senha = document.getElementById('conviteSenhaEscolha').value;
  const confirmar = document.getElementById('conviteSenhaConfirmar').value;
  const erroBox = document.getElementById('conviteErroBox');
  const btn = document.getElementById('btnConcluirConvite');

  erroBox.style.display = 'none';

  if (senha !== confirmar) {
    erroBox.textContent = 'As senhas digitadas não coincidem. Verifique e tente novamente.';
    erroBox.style.display = 'block';
    return;
  }

  btn.disabled = true;
  btn.textContent = '⏳ Criando sua conta...';

  try {
    // Se houver outra sessão ativa no navegador (ex: admin testando), encerra antes
    await supabaseClient.auth.signOut();

    const { data, error } = await supabaseClient.auth.signUp({
      email,
      password: senha
    });

    if (error) throw error;
    if (!data.session || !data.user) {
      throw new Error('Conta criada, mas o Supabase exigiu confirmação por e-mail. Peça ao administrador para desativar "Confirm email" no painel.');
    }

    const { data: rpcRes, error: rpcErr } = await supabaseClient.rpc('concluir_cadastro_convite', {
      p_token: tokenConviteAtual,
      p_email: email
    });

    if (rpcErr) throw rpcErr;
    if (!rpcRes || !rpcRes.sucesso) {
      throw new Error((rpcRes && rpcRes.erro) ? rpcRes.erro : 'Não foi possível vincular sua unidade.');
    }

    // Limpa ?convite=... da barra de endereços
    window.history.replaceState({}, document.title, window.location.pathname);
    tokenConviteAtual = null;

    mostrarToast('✅ Cadastro concluído com sucesso! Bem-vindo ao Portal do Condômino.');
    await carregarPerfilERedirecionar(data.user);
  } catch (err) {
    erroBox.textContent = err.message;
    erroBox.style.display = 'block';
  } finally {
    btn.disabled = false;
    btn.textContent = '✅ Criar Minha Conta e Entrar';
  }
}

async function fazerLogin(event) {
  event.preventDefault();
  if (!supabaseClient) return;

  const usuarioInput = document.getElementById('loginUsuario').value;
  const senhaInput = document.getElementById('loginSenha').value;
  const erroBox = document.getElementById('erroLogin');
  const btn = document.getElementById('btnEntrar');

  erroBox.style.display = 'none';
  btn.disabled = true;
  btn.textContent = 'Entrando...';

  try {
    const email = normalizarEmail(usuarioInput);
    const { data, error } = await supabaseClient.auth.signInWithPassword({
      email,
      password: senhaInput
    });

    if (error) {
      erroBox.textContent = 'E-mail ou senha inválidos (' + error.message + ').';
      erroBox.style.display = 'block';
      return;
    }

    await carregarPerfilERedirecionar(data.user);
  } catch (err) {
    erroBox.textContent = 'Erro de conexão ao tentar entrar: ' + err.message;
    erroBox.style.display = 'block';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Entrar no Sistema';
  }
}

async function carregarPerfilERedirecionar(user) {
  const { data: perfil, error } = await supabaseClient
    .from('perfis')
    .select('*')
    .eq('id', user.id)
    .single();

  if (error || !perfil) {
    const erroBox = document.getElementById('erroLogin');
    erroBox.textContent = 'Usuário autenticado, mas sem perfil cadastrado na tabela "perfis" do Supabase.';
    erroBox.style.display = 'block';
    await supabaseClient.auth.signOut();
    mostrarTela('telaLogin');
    return;
  }

  perfilAtual = perfil;

  if (perfil.role === 'admin') {
    mostrarTela('areaRelatorio');
    inicializarSelectsAnoMes('anoSelect', 'mesSelect');
    inicializarSelectsOcorrenciaMesAno();
    const campoDataOcorr = document.getElementById('ocorrData');
    if (campoDataOcorr && !campoDataOcorr.value) {
      campoDataOcorr.value = obterDataHojeSP().iso;
    }
    sincronizarMesCobrancaOcorrencia();
    await carregarListaPerfis();
    await carregarData();
    await carregarConvitesAdmin();
    await carregarOcorrenciasAdmin();
    await carregarDocumentosAdmin();
    await carregarCobrancasAdmin();
    await carregarCaixaAdmin();
  } else {
    mostrarTela('areaMorador');
    const nomeMorador = perfil.morador ? ` — ${perfil.morador}` : '';
    const entradaMorador = perfil.data_entrada ? ` • Entrada: ${formatarDataBR(perfil.data_entrada)}` : '';
    document.getElementById('moradorSubtitulo').textContent = `Unidade: ${perfil.apt}${nomeMorador}${entradaMorador} (${perfil.usuario})`;
    inicializarSelectsAnoMes('moradorAnoSelect', 'moradorMesSelect', false);
    await selecionarMesInicialMorador();
    await carregarOcorrenciasMorador();
    await carregarDadosMorador();
    await carregarDocumentosMorador();
    await verificarAvisoVencimentoMorador(true);
  }
}

async function fazerLogout() {
  if (supabaseClient) {
    await supabaseClient.auth.signOut();
  }
  perfilAtual = null;
  mostrarTela('telaLogin');
}

function inicializarSelectsAnoMes(idAno, idMes, usarPrefsAdmin = true) {
  const selectAno = document.getElementById(idAno);
  const selectMes = document.getElementById(idMes);
  const dataAtual = new Date();
  const anoAtual = dataAtual.getFullYear();

  if (selectAno.options.length === 0) {
    for (let ano = 2024; ano <= 2035; ano++) {
      const option = document.createElement('option');
      option.value = ano;
      option.textContent = ano;
      selectAno.appendChild(option);
    }
  }

  if (usarPrefsAdmin) {
    const prefsSalvas = JSON.parse(localStorage.getItem('preferencias_visualizacao')) || {};
    selectAno.value = prefsSalvas.ano ? prefsSalvas.ano : anoAtual;
    selectMes.value = prefsSalvas.mesIndex !== undefined ? prefsSalvas.mesIndex : dataAtual.getMonth();

    if (idAno === 'anoSelect' && prefsSalvas.abaAtiva) {
      const botaoAba = document.querySelector(`button[onclick*="${prefsSalvas.abaAtiva}"]`);
      if (botaoAba) abrirAba(prefsSalvas.abaAtiva, botaoAba);
    }
  } else {
    selectAno.value = anoAtual;
    selectMes.value = dataAtual.getMonth();
  }
}

async function selecionarMesInicialMorador() {
  if (!perfilAtual || !perfilAtual.apt) return;
  const selectAno = document.getElementById('moradorAnoSelect');
  const selectMes = document.getElementById('moradorMesSelect');
  const chaveAtual = selectAno.value + '_' + selectMes.value;

  const { data: lista } = await supabaseClient
    .from('unidades_mensais')
    .select('chave_mes')
    .ilike('apt', perfilAtual.apt.trim());

  if (!lista || lista.length === 0) return;

  const chaves = lista.map(r => r.chave_mes).filter(Boolean);
  if (chaves.includes(chaveAtual)) return;

  // Ordena do período mais recente para o mais antigo (ex: 2026_11 antes de 2026_8)
  chaves.sort((a, b) => {
    const [anoA, mesA] = a.split('_').map(Number);
    const [anoB, mesB] = b.split('_').map(Number);
    return (anoB * 12 + mesB) - (anoA * 12 + mesA);
  });

  const [anoRecente, mesRecente] = chaves[0].split('_');
  if (anoRecente && mesRecente !== undefined) {
    selectAno.value = anoRecente;
    selectMes.value = mesRecente;
  }
}

// =====================================================================
// PORTAL DO CONDÔMINO (MORADOR)
// =====================================================================

function obterChaveMesMorador() {
  return document.getElementById('moradorAnoSelect').value + '_' + document.getElementById('moradorMesSelect').value;
}

function abrirAbaMorador(idAba, botaoClicado) {
  document.querySelectorAll('.morador-tab-content').forEach(el => {
    el.style.display = 'none';
  });
  document.querySelectorAll('#areaMorador .tab-button').forEach(btn => {
    btn.classList.remove('active');
  });

  const alvo = document.getElementById(idAba);
  if (alvo) alvo.style.display = 'block';
  if (botaoClicado) botaoClicado.classList.add('active');
}

function copiarTextoAreaTransferencia(texto) {
  if (!texto) return Promise.resolve(false);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(texto).then(() => true).catch(() => {
      return copiarViaTextareaFallback(texto);
    });
  }
  return Promise.resolve(copiarViaTextareaFallback(texto));
}

function copiarViaTextareaFallback(texto) {
  try {
    const temp = document.createElement('textarea');
    temp.value = texto;
    temp.setAttribute('readonly', '');
    temp.style.position = 'fixed';
    temp.style.opacity = '0';
    document.body.appendChild(temp);
    temp.select();
    temp.setSelectionRange(0, texto.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(temp);
    return ok;
  } catch (e) {
    return false;
  }
}

function mostrarFeedbackCopiaIptu(mensagem) {
  const box = document.getElementById('moradorIptuFeedbackCopia');
  if (!box) return;
  box.textContent = mensagem;
  box.style.display = 'block';
}

async function copiarDadoIptu(inputId, btnId, rotulo) {
  const input = document.getElementById(inputId);
  const btn = document.getElementById(btnId);
  const valorOriginal = input?.value || '';
  const apenasNumeros = valorOriginal.replace(/\D/g, '');
  const textoCopiar = apenasNumeros || valorOriginal;

  if (!textoCopiar || valorOriginal.includes('Não informado')) return;

  await copiarTextoAreaTransferencia(textoCopiar);

  if (btn) {
    const textoOriginalBtn = btn.innerHTML;
    btn.innerHTML = `✅ ${rotulo} Copiado!`;
    btn.style.backgroundColor = '#27ae60';
    setTimeout(() => {
      btn.innerHTML = textoOriginalBtn;
      btn.style.backgroundColor = '';
    }, 3000);
  }

  const proximoPasso = rotulo === 'CPF'
    ? 'Agora cole no 1º campo (CPF / CNPJ) no site da Prefeitura.'
    : 'Agora cole no 2º campo (Inscrição do Imóvel) e toque em Consultar.';
  mostrarFeedbackCopiaIptu(`✅ ${rotulo} (${textoCopiar}) copiado! ${proximoPasso}`);
}

async function copiarCpfEAbrirPortalIptu() {
  const inputCpf = document.getElementById('moradorIptuCpfDonoInput');
  const valorCpf = inputCpf?.value || '';
  const cpfLimpo = valorCpf.replace(/\D/g, '');

  if (cpfLimpo) {
    await copiarTextoAreaTransferencia(cpfLimpo);
    const btnCpf = document.getElementById('btnCopiarCpfIptu');
    if (btnCpf) {
      btnCpf.innerHTML = '✅ CPF Copiado!';
      btnCpf.style.backgroundColor = '#27ae60';
      setTimeout(() => {
        btnCpf.innerHTML = '📋 Copiar CPF';
        btnCpf.style.backgroundColor = '';
      }, 3500);
    }
    mostrarFeedbackCopiaIptu(`✅ CPF (${cpfLimpo}) já foi copiado! Cole no 1º campo da Prefeitura, depois volte aqui para copiar a Inscrição.`);
  }

  window.open('https://pm-rpomba.tributos.siplanweb.com.br/iptu', '_blank', 'noopener,noreferrer');
}

function atualizarAbaIptuMorador(inscricaoIptu, cpfDono, unidadeInfo) {
  const btnTabIptu = document.getElementById('moradorTabBtnIptu');
  const abaIptu = document.getElementById('moradorAbaIptu');
  const btnTabAluguel = document.getElementById('moradorTabBtnAluguel');
  if (!btnTabIptu) return;

  const inscricaoLimpa = String(inscricaoIptu || '').trim();
  if (!inscricaoLimpa) {
    btnTabIptu.style.display = 'none';
    if (abaIptu && abaIptu.style.display === 'block') {
      abrirAbaMorador('moradorAbaAluguel', btnTabAluguel);
    }
    return;
  }

  btnTabIptu.style.display = 'inline-block';

  const elUnidade = document.getElementById('moradorIptuUnidade');
  const elLinhaEnt = document.getElementById('moradorIptuLinhaEntrada');
  const elDataEnt = document.getElementById('moradorIptuDataEntrada');
  const inInscricao = document.getElementById('moradorIptuInscricaoInput');
  const inCpf = document.getElementById('moradorIptuCpfDonoInput');

  if (elUnidade) {
    elUnidade.textContent = unidadeInfo.morador
      ? `${unidadeInfo.apt} — ${unidadeInfo.morador}`
      : unidadeInfo.apt;
  }
  if (elLinhaEnt && elDataEnt) {
    if (unidadeInfo.data_entrada) {
      elDataEnt.textContent = formatarDataBR(unidadeInfo.data_entrada);
      elLinhaEnt.style.display = 'flex';
    } else {
      elLinhaEnt.style.display = 'none';
    }
  }
  if (inInscricao) inInscricao.value = inscricaoLimpa;
  if (inCpf) {
    const cpfFormatado = formatarCpfBR(cpfDono);
    inCpf.value = cpfFormatado || 'Não informado pelo administrador';
  }
}

async function carregarOcorrenciasMorador() {
  const bloco = document.getElementById('moradorBlocoOcorrencias');
  const lista = document.getElementById('moradorListaOcorrencias');
  if (!bloco || !lista) return;

  const { data, error } = await supabaseClient
    .from('ocorrencias_unidades')
    .select('*')
    .order('criado_em', { ascending: false });

  if (error || !data || data.length === 0) {
    bloco.style.display = 'none';
    return;
  }

  bloco.style.display = 'block';
  lista.innerHTML = '';

  data.forEach(item => {
    const tipoLower = (item.tipo || '').toLowerCase();
    let classeCard = 'ocorrencia-card-morador';
    let classeBadge = 'tipo-badge tipo-personalizado';

    if (tipoLower.includes('multa')) {
      classeCard += ' is-multa';
      classeBadge = 'tipo-badge tipo-multa';
    } else if (tipoLower.includes('advert')) {
      classeCard += ' is-advertencia';
      classeBadge = 'tipo-badge tipo-advertencia';
    } else if (tipoLower.includes('observ')) {
      classeBadge = 'tipo-badge tipo-observacao';
    }

    const valorNum = parseFloat(item.valor) || 0;
    const div = document.createElement('div');
    div.className = classeCard;

    div.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:6px;">
        <div>
          <span class="${classeBadge}">${escapeHtml(item.tipo)}</span>
          <strong style="margin-left:8px; font-size:14px; color:#2c3e50;">${escapeHtml(item.titulo)}</strong>
        </div>
        <span style="font-size:12px; color:#7f8c8d;">Data: ${formatarDataBR(item.data_registro)}</span>
      </div>
      ${item.descricao ? `<p style="font-size:13px; color:#444; margin-bottom:8px; line-height:1.45;">${escapeHtml(item.descricao)}</p>` : ''}
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
        <div>
          ${valorNum > 0 ? `<span style="font-weight:bold; color:#c0392b; font-size:13px;">Valor: ${formatarMoeda(valorNum)}</span>` : ''}
        </div>
        <div>
          ${item.status === 'ativo' && item.apt.toUpperCase() !== 'TODOS'
            ? `<button type="button" class="btn-copy" style="padding:5px 11px; font-size:12px;" onclick="confirmarCienciaOcorrencia(${item.id})">👍 Confirmar Leitura</button>`
            : `<span style="font-size:12px; color:#27ae60; font-weight:bold;">${item.status === 'resolvido' ? '✅ Resolvido' : '✔️ Ciente'}</span>`
          }
        </div>
      </div>
    `;
    lista.appendChild(div);
  });
}

async function confirmarCienciaOcorrencia(id) {
  const { error } = await supabaseClient.rpc('marcar_ocorrencia_ciente', { p_id: id });
  if (!error) {
    await carregarOcorrenciasMorador();
  }
}

async function carregarDadosMorador() {
  const chaveMes = obterChaveMesMorador();
  const semLancamento = document.getElementById('moradorSemLancamento');
  const conteudoMes = document.getElementById('moradorConteudoMes');

  let { data: unidades, error } = await supabaseClient
    .from('unidades_mensais')
    .select('*')
    .eq('chave_mes', chaveMes)
    .ilike('apt', perfilAtual.apt.trim());

  // Se o mês ainda não existir na tabela, gera automaticamente com base no valor cadastrado no perfil do morador
  if (!error && (!unidades || unidades.length === 0)) {
    const { data: criado } = await supabaseClient.rpc('garantir_lancamento_morador', { p_chave_mes: chaveMes });
    if (criado) {
      const refetch = await supabaseClient
        .from('unidades_mensais')
        .select('*')
        .eq('chave_mes', chaveMes)
        .ilike('apt', perfilAtual.apt.trim());
      unidades = refetch.data;
      error = refetch.error;
    }
  }

  // Sincroniza multa automática por atraso no servidor (caso o script SQL tenha sido executado)
  const sincronizou = await sincronizarMultasAtrasoNoBanco(chaveMes);
  if (sincronizou) {
    const refetchSync = await supabaseClient
      .from('unidades_mensais')
      .select('*')
      .eq('chave_mes', chaveMes)
      .ilike('apt', perfilAtual.apt.trim());
    if (!refetchSync.error && refetchSync.data) {
      unidades = refetchSync.data;
    }
  }

  const { data: configs } = await supabaseClient
    .from('config_mensal')
    .select('*')
    .in('chave_mes', [chaveMes, 'global']);

  const cfgGlobal = (configs || []).find(c => c.chave_mes === 'global') || {};
  const cfgMes = (configs || []).find(c => c.chave_mes === chaveMes) || {};
  atualizarConfigVencimentoAPartirBanco(cfgGlobal, cfgMes);
  aplicarConfigGlobalDoBanco(cfgGlobal, cfgMes);
  const chavePix = chavePixAtualGlobal;
  const beneficiarioPix = beneficiarioPixAtualGlobal;
  const cpfDono = cfgGlobal.cpf_dono || cfgMes.cpf_dono || '';

  const inputChave = document.getElementById('moradorChavePixInput');
  const txtBenef = document.getElementById('moradorBeneficiarioPix');
  const btnCopiarPix = document.getElementById('btnCopiarChavePix');
  if (chavePix) {
    inputChave.value = chavePix;
    txtBenef.textContent = beneficiarioPix
      ? `Favorecido: ${beneficiarioPix}`
      : 'Copie a chave abaixo para realizar o pagamento no aplicativo do seu banco:';
    if (btnCopiarPix) btnCopiarPix.disabled = false;
  } else {
    inputChave.value = '';
    inputChave.placeholder = 'Chave Pix ainda não configurada';
    txtBenef.textContent = 'A administração ainda não configurou a chave Pix neste painel.';
    if (btnCopiarPix) btnCopiarPix.disabled = true;
  }

  const u = (unidades && unidades.length > 0) ? unidades[0] : null;
  const inscricaoAtual = (u && u.inscricao_iptu) ? u.inscricao_iptu : (perfilAtual.inscricao_iptu || '');
  atualizarAbaIptuMorador(inscricaoAtual, cpfDono, {
    apt: u?.apt || perfilAtual.apt,
    morador: u?.morador || perfilAtual.morador,
    data_entrada: perfilAtual.data_entrada || ''
  });

  if (error || !u) {
    dadosUnidadeMoradorAtual = null;
    const bannerEl = document.getElementById('moradorBannerVencimento');
    if (bannerEl) bannerEl.style.display = 'none';
    semLancamento.style.display = 'block';
    conteudoMes.style.display = 'none';
    const badge = document.getElementById('moradorStatusBadge');
    badge.className = 'badge-grande badge-pendente';
    badge.textContent = 'Sem lançamento';
    return;
  }

  if ('multa_atraso' in u) schemaMultaAtrasoDisponivel = true;
  if ('enviado_em' in u) schemaEnviadoEmDisponivel = true;
  if ('acrescimo_pix' in u) schemaAcrescimoPixUnidadeDisponivel = true;
  const infoAtraso = calcularMultaAtrasoUnidade(u, chaveMes, configVencimentoAtual);
  dadosUnidadeMoradorAtual = u;
  dadosUnidadeMoradorAtual._infoAtraso = infoAtraso;

  semLancamento.style.display = 'none';
  conteudoMes.style.display = 'block';

  renderizarBannerVencimentoMorador(infoAtraso);

  const entradaSub = perfilAtual.data_entrada ? ` • Entrada: ${formatarDataBR(perfilAtual.data_entrada)}` : '';
  document.getElementById('moradorSubtitulo').textContent = 
    `Unidade: ${u.apt}${u.morador ? ' — ' + u.morador : ''}${entradaSub}`;

  const valAluguel = parseFloat(u.valor_aluguel) || 0;
  const valCond = parseFloat(u.valor_condominio) || 0;
  const valMulta = parseFloat(u.valor_multa) || 0;
  const valMultaAtraso = u.pago ? (parseFloat(u.multa_atraso) || 0) : infoAtraso.multaAtraso;
  const valAcrescimoPix = (u.pago || u.status_pix === 'em_analise')
    ? (parseFloat(u.acrescimo_pix) || 0)
    : infoAtraso.acrescimoPix;
  const valTotal = u.pago
    ? (parseFloat(u.valor) || (valAluguel + valCond + valMulta + valMultaAtraso + valAcrescimoPix))
    : infoAtraso.totalAtualizado;
  const v1 = parseFloat(u.valor1) || 0;
  const v2 = parseFloat(u.valor2) || 0;

  document.getElementById('moradorValorTotal').textContent = formatarMoeda(valTotal);
  const detalheEl = document.getElementById('moradorDetalheAluguelCond');
  detalheEl.innerHTML = montarDetalheValoresMoradorHtml(u, infoAtraso, valAcrescimoPix);

  document.getElementById('moradorValorInformado').textContent = formatarMoeda(v1 + v2);
  document.getElementById('moradorDataPagto').textContent = formatarDataBR(u.data_pagto);

  const badge = document.getElementById('moradorStatusBadge');
  const blocoPago = document.getElementById('moradorBlocoPago');
  const avisoAguardando = document.getElementById('moradorAvisoAguardandoAdmin');
  const blocoUpload = document.getElementById('moradorBlocoUpload');
  const blocoChave = document.getElementById('moradorBlocoChavePix');
  const obsBox = document.getElementById('moradorObsAdmin');

  if (u.obs_pix && !u.pago) {
    obsBox.innerHTML = `⚠️ <strong>Aviso da Administração:</strong> ${escapeHtml(u.obs_pix)}`;
    obsBox.style.display = 'block';
  } else {
    obsBox.style.display = 'none';
  }

  const modo1Atual = u.modo1 || 'Pix';
  const modo2Atual = u.modo2 || '';

  document.getElementById('moradorModo1').value = modo1Atual;
  document.getElementById('moradorModo2').value = modo2Atual;
  const valor1Exibir = (!u.pago && u.status_pix !== 'em_analise' && v2 === 0 && (valMultaAtraso > 0 || valAcrescimoPix > 0))
    ? valTotal.toFixed(2)
    : (u.valor1 || valTotal || '');
  document.getElementById('moradorValor1').value = valor1Exibir;
  document.getElementById('moradorValor2').value = u.valor2 || '';
  document.getElementById('moradorDataInput').value = u.data_pagto || obterDataHojeSP().iso;
  limparDropzone('moradorArquivo1');
  limparDropzone('moradorArquivo2');
  const stArq1 = document.getElementById('moradorStatusArquivo1');
  const stArq2 = document.getElementById('moradorStatusArquivo2');
  if (stArq1) stArq1.innerHTML = '';
  if (stArq2) stArq2.innerHTML = '';

  if (u.pago) {
    badge.className = 'badge-grande badge-pago';
    badge.textContent = '🟢 Sem Pendências (Pago)';
    blocoPago.style.display = 'block';
    if (avisoAguardando) avisoAguardando.style.display = 'none';
    blocoUpload.style.display = 'none';
    blocoChave.style.display = 'none';
  } else if (u.status_pix === 'em_analise') {
    const resumoForma = modo2Atual && v2 > 0 ? `${modo1Atual} + ${modo2Atual}` : modo1Atual;
    badge.className = 'badge-grande badge-analise';
    badge.textContent = `🟠 Pendente (Enviado via ${resumoForma})`;
    blocoPago.style.display = 'none';
    if (avisoAguardando) avisoAguardando.style.display = 'block';
    blocoUpload.style.display = 'block';
    atualizarVisibilidadePixMorador(false);
  } else {
    badge.className = 'badge-grande badge-pendente';
    badge.textContent = '🔴 Pendente';
    blocoPago.style.display = 'none';
    if (avisoAguardando) avisoAguardando.style.display = 'none';
    blocoUpload.style.display = 'block';
    const mudouPadraoParaPix = !usaMetodoPix(u.modo1, u.modo2) && usaMetodoPix(modo1Atual, modo2Atual) && v2 === 0;
    atualizarVisibilidadePixMorador(mudouPadraoParaPix);
  }

  const prev1 = document.getElementById('moradorPreview1');
  if (u.comprovante_url1) {
    prev1.innerHTML = `<span style="color:#27ae60; font-weight:bold;">✅ Comprovante 1 já enviado</span> — 
      <a href="#" onclick="visualizarArquivoStorage('${escapeJsAttr(u.comprovante_url1)}', 'Comprovante Parte 1'); return false;">Visualizar arquivo</a>`;
  } else {
    prev1.innerHTML = '<span style="color:#7f8c8d;">Nenhum arquivo enviado ainda.</span>';
  }

  const prev2 = document.getElementById('moradorPreview2');
  if (u.comprovante_url2) {
    prev2.innerHTML = `<span style="color:#27ae60; font-weight:bold;">✅ Comprovante 2 já enviado</span> — 
      <a href="#" onclick="visualizarArquivoStorage('${escapeJsAttr(u.comprovante_url2)}', 'Comprovante Parte 2'); return false;">Visualizar arquivo</a>`;
  } else {
    prev2.innerHTML = '';
  }
}

function atualizarVisibilidadePixMorador(atualizarValores = true) {
  const modo1 = document.getElementById('moradorModo1')?.value || 'Pix';
  const modo2 = document.getElementById('moradorModo2')?.value || '';

  const boxComp1 = document.getElementById('moradorBoxComprovante1');
  const boxValor2 = document.getElementById('moradorBoxValor2');
  const boxComp2 = document.getElementById('moradorBoxComprovante2');
  const blocoChave = document.getElementById('moradorBlocoChavePix');
  const blocoDinheiro = document.getElementById('moradorBlocoDinheiro');
  const avisoAcresc = document.getElementById('moradorAvisoAcrescimoPix');
  const btnEnviar = document.getElementById('btnEnviarComprovante');

  const isPix1 = (modo1 === 'Pix');
  const isPix2 = (modo2 === 'Pix');
  const usaPix = isPix1 || isPix2;
  const isPresencial1 = (modo1 === 'Dinheiro' || modo1 === 'Cheque');
  const isPresencial2 = (modo2 === 'Dinheiro' || modo2 === 'Cheque');

  if (boxComp1) boxComp1.style.display = isPix1 ? 'block' : 'none';
  if (boxValor2) boxValor2.style.display = modo2 ? 'block' : 'none';
  if (boxComp2) boxComp2.style.display = isPix2 ? 'block' : 'none';
  if (blocoChave) blocoChave.style.display = usaPix ? 'block' : 'none';

  // Atualiza prévia do acréscimo Pix e total a pagar em tempo real
  if (dadosUnidadeMoradorAtual && !dadosUnidadeMoradorAtual.pago) {
    const u = dadosUnidadeMoradorAtual;
    const info = u._infoAtraso || calcularMultaAtrasoUnidade(u, u.chave_mes, configVencimentoAtual);
    const manterSalvo = !atualizarValores && u.status_pix === 'em_analise';
    const acrescimoAplicado = manterSalvo
      ? (parseFloat(u.acrescimo_pix) || 0)
      : (usaPix ? calcularAcrescimoPix(info.baseValor) : 0);
    const totalComModo = Math.round((info.baseValor + info.multasManuais + info.multaAtraso + acrescimoAplicado) * 100) / 100;

    if (atualizarValores || !manterSalvo) {
      const elTotal = document.getElementById('moradorValorTotal');
      const elDetalhe = document.getElementById('moradorDetalheAluguelCond');
      if (elTotal) elTotal.textContent = formatarMoeda(totalComModo);
      if (elDetalhe) elDetalhe.innerHTML = montarDetalheValoresMoradorHtml(u, info, acrescimoAplicado);
    }

    if (atualizarValores) {
      const inV1 = document.getElementById('moradorValor1');
      const inV2 = document.getElementById('moradorValor2');
      const v2Atual = modo2 ? (parseFloat(inV2?.value) || 0) : 0;
      if (inV1 && !modo2 && v2Atual === 0 && totalComModo > 0) {
        inV1.value = totalComModo.toFixed(2);
      }
    }

    if (avisoAcresc) {
      if (usaPix && acrescimoAplicado > 0) {
        const detalheRegra = (!manterSalvo && acrescimoPixTipoGlobal === 'percentual' && acrescimoPixValorGlobal > 0)
          ? ` (${acrescimoPixValorGlobal.toFixed(2).replace('.', ',')}% sobre ${formatarMoeda(info.baseValor)})`
          : '';
        avisoAcresc.innerHTML = `➕ <strong>Acréscimo para pagamento via Pix:</strong> + ${formatarMoeda(acrescimoAplicado)}${detalheRegra} — <strong>Total com Pix: ${formatarMoeda(totalComModo)}</strong>.`;
        avisoAcresc.style.display = 'block';
      } else {
        avisoAcresc.style.display = 'none';
      }
    }
  } else if (avisoAcresc) {
    avisoAcresc.style.display = 'none';
  }

  if (blocoDinheiro) {
    blocoDinheiro.style.display = (isPresencial1 || isPresencial2) ? 'block' : 'none';
    if (isPresencial1 || isPresencial2) {
      atualizarLinkWhatsappDinheiro();
    }
  }

  if (btnEnviar) {
    if (usaPix) {
      btnEnviar.textContent = '📤 Enviar Comprovante Pix para Conferência';
    } else if (modo2 && modo2 !== modo1) {
      btnEnviar.textContent = `📤 Informar Pagamento (${modo1} + ${modo2}) para Conferência`;
    } else {
      btnEnviar.textContent = `📤 Informar Pagamento (${modo1}) para Conferência`;
    }
  }
}

function atualizarLinkWhatsappDinheiro() {
  const linkEl = document.getElementById('btnWhatsappDinheiro');
  if (!linkEl) return;

  const modo1 = document.getElementById('moradorModo1')?.value || '';
  const modo2 = document.getElementById('moradorModo2')?.value || '';
  const v1 = parseFloat(document.getElementById('moradorValor1')?.value) || 0;
  const v2 = parseFloat(document.getElementById('moradorValor2')?.value) || 0;

  let valorDinheiro = 0;
  let valorCheque = 0;
  const temDinheiro = (modo1 === 'Dinheiro' || modo2 === 'Dinheiro');
  const temCheque = (modo1 === 'Cheque' || modo2 === 'Cheque');

  if (modo1 === 'Dinheiro') valorDinheiro += v1;
  if (modo2 === 'Dinheiro') valorDinheiro += v2;
  if (modo1 === 'Cheque') valorCheque += v1;
  if (modo2 === 'Cheque') valorCheque += v2;

  const nomeContato = escapeHtml(whatsappNomeAtualGlobal || 'Administração');
  const nomeContatoTexto = whatsappNomeAtualGlobal || 'Administração';
  const tituloEl = document.getElementById('moradorTituloPresencial');
  const textoEl = document.getElementById('moradorTextoPresencial');

  if (tituloEl && textoEl) {
    if (temDinheiro && temCheque) {
      tituloEl.textContent = '💵🧾 Pagamento em Dinheiro e Cheque';
      textoEl.innerHTML = `Para combinar a entrega do pagamento em dinheiro e cheque, clique no botão abaixo para iniciar uma conversa no WhatsApp com <strong>${nomeContato}</strong>:`;
    } else if (temCheque) {
      tituloEl.textContent = '🧾 Pagamento em Cheque';
      textoEl.innerHTML = `Para combinar a entrega do pagamento em cheque, clique no botão abaixo para iniciar uma conversa no WhatsApp com <strong>${nomeContato}</strong>:`;
    } else {
      tituloEl.textContent = '💵 Pagamento em Dinheiro';
      textoEl.innerHTML = `Para combinar a entrega do pagamento em dinheiro, clique no botão abaixo para iniciar uma conversa no WhatsApp com <strong>${nomeContato}</strong>:`;
    }
  }
  linkEl.textContent = `📲 Mandar mensagem para ${nomeContatoTexto}`;

  const mesIndex = document.getElementById('moradorMesSelect')?.value;
  const ano = document.getElementById('moradorAnoSelect')?.value || '';
  const nomeMes = mesIndex !== undefined ? nomesMeses[mesIndex] : '';

  const apt = dadosUnidadeMoradorAtual?.apt || perfilAtual?.apt || '';
  const morador = dadosUnidadeMoradorAtual?.morador || perfilAtual?.morador || '';

  const saudacao = `Olá ${nomeContatoTexto}!`;
  const ident = morador ? ` Sou ${morador} da unidade ${apt}.` : ` Sou da unidade ${apt}.`;
  const detalheMes = (nomeMes && ano) ? ` referente a ${nomeMes}/${ano}` : '';

  let descricaoPagto = '';
  if (temDinheiro && temCheque) {
    const pDin = valorDinheiro > 0 ? ` de ${formatarMoeda(valorDinheiro)}` : '';
    const pChq = valorCheque > 0 ? ` de ${formatarMoeda(valorCheque)}` : '';
    descricaoPagto = ` Vou realizar o pagamento${pDin} em dinheiro e${pChq} em cheque${detalheMes}.`;
  } else if (temCheque) {
    const detalheValor = valorCheque > 0 ? ` de ${formatarMoeda(valorCheque)}` : '';
    descricaoPagto = ` Vou realizar o pagamento${detalheValor} em cheque${detalheMes}.`;
  } else {
    const detalheValor = valorDinheiro > 0 ? ` de ${formatarMoeda(valorDinheiro)}` : '';
    descricaoPagto = ` Vou realizar o pagamento${detalheValor} em dinheiro${detalheMes}.`;
  }

  const mensagem = `${saudacao}${ident}${descricaoPagto}`;
  linkEl.href = montarLinkWhatsapp(whatsappNumeroAtualGlobal, mensagem);
}

function copiarChavePix() {
  const input = document.getElementById('moradorChavePixInput');
  const chave = (input?.value || chavePixAtualGlobal || '').trim();
  if (!chave) {
    mostrarToast('Chave Pix ainda não configurada pela administração.', 'warning');
    return;
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(chave).then(() => {
      mostrarToast('Chave Pix copiada: ' + chave);
    }).catch(() => {
      input.select();
      document.execCommand('copy');
      mostrarToast('Chave Pix copiada: ' + chave);
    });
  } else {
    input.select();
    document.execCommand('copy');
    mostrarToast('Chave Pix copiada: ' + chave);
  }
}

function formatarTamanhoArquivo(bytes) {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return (bytes / 1024).toFixed(0) + ' KB';
  }
  return (bytes / (1024 * 1024)).toFixed(2).replace('.', ',') + ' MB';
}

function checarLimitesArquivo(file) {
  if (!file) return { valido: true };

  const isImagem = file.type.startsWith('image/');
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

  if (!isImagem && !isPdf) {
    return {
      valido: false,
      mensagem: 'Formato inválido. Envie apenas imagem (JPG, PNG) ou arquivo PDF.'
    };
  }

  const maxBytes = (isPdf ? MAX_TAMANHO_PDF_MB : MAX_TAMANHO_IMAGEM_ORIGINAL_MB) * 1024 * 1024;
  if (file.size > maxBytes) {
    const limiteMb = isPdf ? MAX_TAMANHO_PDF_MB : MAX_TAMANHO_IMAGEM_ORIGINAL_MB;
    const tipoLabel = isPdf ? 'PDF' : 'imagem';
    return {
      valido: false,
      mensagem: `Arquivo muito grande (${formatarTamanhoArquivo(file.size)}). O tamanho máximo permitido para ${tipoLabel} é de ${limiteMb} MB.`
    };
  }

  return {
    valido: true,
    isImagem,
    isPdf,
    tamanhoFormatado: formatarTamanhoArquivo(file.size)
  };
}

function validarArquivoComprovante(inputEl, numParte) {
  const statusEl = document.getElementById('moradorStatusArquivo' + numParte);
  const file = inputEl.files && inputEl.files[0];

  if (!file) {
    if (statusEl) statusEl.innerHTML = '';
    return true;
  }

  const resultado = checarLimitesArquivo(file);
  if (!resultado.valido) {
    inputEl.value = '';
    atualizarVisualDropzone(inputEl);
    if (statusEl) {
      statusEl.innerHTML = `<span style="color:#c0392b; font-weight:bold;">❌ ${escapeHtml(resultado.mensagem)}</span>`;
    }
    mostrarToast(resultado.mensagem);
    return false;
  }

  if (statusEl) {
    const obsCompressao = resultado.isImagem
      ? ' (será otimizada automaticamente antes do envio)'
      : ' (tamanho aprovado)';
    statusEl.innerHTML = `<span style="color:#16a085; font-weight:bold;">📎 ${escapeHtml(file.name)} (${resultado.tamanhoFormatado})${obsCompressao}</span>`;
  }
  return true;
}

async function prepararArquivoParaUpload(file) {
  if (!file || !file.type.startsWith('image/')) {
    return file;
  }

  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 1400;
        let width = img.width;
        let height = img.height;

        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        canvas.toBlob((blob) => {
          if (blob) {
            const nomeBase = file.name.replace(/\.[^/.]+$/, '');
            resolve(new File([blob], nomeBase + '.jpg', { type: 'image/jpeg' }));
          } else {
            resolve(file);
          }
        }, 'image/jpeg', 0.78);
      };
      img.onerror = () => resolve(file);
      img.src = e.target.result;
    };
    reader.onerror = () => resolve(file);
    reader.readAsDataURL(file);
  });
}

async function enviarComprovantesMorador() {
  if (!dadosUnidadeMoradorAtual) return;

  const modo1 = document.getElementById('moradorModo1').value;
  const modo2 = document.getElementById('moradorModo2').value;
  const arquivo1 = document.getElementById('moradorArquivo1').files[0];
  const arquivo2 = document.getElementById('moradorArquivo2').files[0];
  const valor1 = parseFloat(document.getElementById('moradorValor1').value) || 0;
  const valor2 = modo2 ? (parseFloat(document.getElementById('moradorValor2').value) || 0) : 0;
  const dataPagto = document.getElementById('moradorDataInput').value;

  if (valor1 <= 0) {
    mostrarToast('Por favor, informe o valor pago na Parte 1.');
    return;
  }

  if (modo2 && valor2 <= 0) {
    mostrarToast('Por favor, informe o valor da 2ª Parte ou selecione "Nenhuma" na forma de pagamento.');
    return;
  }

  if (!dataPagto) {
    mostrarToast('Por favor, informe a data do pagamento.');
    return;
  }

  if (modo1 === 'Pix' && !arquivo1 && !dadosUnidadeMoradorAtual.comprovante_url1) {
    mostrarToast('Como você selecionou Pix na Parte 1, por favor anexe o arquivo do comprovante antes de enviar.');
    return;
  }

  if (modo2 === 'Pix' && valor2 > 0 && !arquivo2 && !dadosUnidadeMoradorAtual.comprovante_url2) {
    mostrarToast('Como você selecionou Pix na 2ª Parte, por favor anexe o 2º comprovante antes de enviar.');
    return;
  }

  if (modo1 === 'Pix' && arquivo1) {
    const check1 = checarLimitesArquivo(arquivo1);
    if (!check1.valido) {
      mostrarToast('Comprovante 1: ' + check1.mensagem);
      return;
    }
  }

  if (modo2 === 'Pix' && arquivo2) {
    const check2 = checarLimitesArquivo(arquivo2);
    if (!check2.valido) {
      mostrarToast('Comprovante 2: ' + check2.mensagem);
      return;
    }
  }

  const maxFinalBytes = MAX_TAMANHO_FINAL_UPLOAD_MB * 1024 * 1024;
  const btn = document.getElementById('btnEnviarComprovante');
  btn.disabled = true;
  btn.textContent = '⏳ Enviando informações...';

  try {
    const mesIndex = document.getElementById('moradorMesSelect').value;
    const ano = document.getElementById('moradorAnoSelect').value;
    const nomeMes = nomesMeses[mesIndex];
    const pastaApt = dadosUnidadeMoradorAtual.apt.trim();
    if (!pastaApt || pastaApt.includes('/') || pastaApt.includes('\\') || pastaApt.includes('..')) {
      throw new Error('Identificação de unidade inválida para envio de comprovante. Contate a administração.');
    }
    const moradorLimpo = (dadosUnidadeMoradorAtual.morador || 'Morador').replace(/[^a-zA-Z0-9_-]/g, '_');

    let caminho1 = (modo1 === 'Pix') ? (dadosUnidadeMoradorAtual.comprovante_url1 || '') : '';
    let caminho2 = (modo2 === 'Pix') ? (dadosUnidadeMoradorAtual.comprovante_url2 || '') : '';
    let nomePix1 = (modo1 === 'Pix')
      ? (dadosUnidadeMoradorAtual.nome_pix1 || `[PIX-P1-${nomeMes}-${ano}]_${pastaApt}_${moradorLimpo}`)
      : '';
    let nomePix2 = (modo2 === 'Pix')
      ? (dadosUnidadeMoradorAtual.nome_pix2 || '')
      : '';

    const arquivosAntigosSubstituidos = [];
    const arquivosNovosEnviados = [];

    try {
      if (modo1 === 'Pix' && arquivo1) {
        const otimizado1 = await prepararArquivoParaUpload(arquivo1);
        if (otimizado1.size > maxFinalBytes) {
          throw new Error(`O Comprovante 1 ainda ficou acima do limite de ${MAX_TAMANHO_FINAL_UPLOAD_MB} MB (${formatarTamanhoArquivo(otimizado1.size)}). Escolha um arquivo menor.`);
        }
        if (dadosUnidadeMoradorAtual.comprovante_url1) {
          arquivosAntigosSubstituidos.push(dadosUnidadeMoradorAtual.comprovante_url1);
        }
        const ext1 = otimizado1.name.split('.').pop();
        caminho1 = `${pastaApt}/${dadosUnidadeMoradorAtual.chave_mes}_P1_${Date.now()}.${ext1}`;
        const { error: upErr1 } = await supabaseClient.storage
          .from('comprovantes')
          .upload(caminho1, otimizado1, { upsert: true });
        if (upErr1) throw upErr1;
        arquivosNovosEnviados.push(caminho1);
        nomePix1 = `[PIX-P1-${nomeMes}-${ano}]_${pastaApt}_${moradorLimpo}`;
      } else if (modo1 !== 'Pix' && dadosUnidadeMoradorAtual.comprovante_url1) {
        arquivosAntigosSubstituidos.push(dadosUnidadeMoradorAtual.comprovante_url1);
      }

      if (modo2 === 'Pix' && arquivo2) {
        const otimizado2 = await prepararArquivoParaUpload(arquivo2);
        if (otimizado2.size > maxFinalBytes) {
          throw new Error(`O Comprovante 2 ainda ficou acima do limite de ${MAX_TAMANHO_FINAL_UPLOAD_MB} MB (${formatarTamanhoArquivo(otimizado2.size)}). Escolha um arquivo menor.`);
        }
        if (dadosUnidadeMoradorAtual.comprovante_url2) {
          arquivosAntigosSubstituidos.push(dadosUnidadeMoradorAtual.comprovante_url2);
        }
        const ext2 = otimizado2.name.split('.').pop();
        caminho2 = `${pastaApt}/${dadosUnidadeMoradorAtual.chave_mes}_P2_${Date.now()}.${ext2}`;
        const { error: upErr2 } = await supabaseClient.storage
          .from('comprovantes')
          .upload(caminho2, otimizado2, { upsert: true });
        if (upErr2) throw upErr2;
        arquivosNovosEnviados.push(caminho2);
        nomePix2 = `[PIX-P2-${nomeMes}-${ano}]_${pastaApt}_${moradorLimpo}`;
      } else if (modo2 !== 'Pix' && dadosUnidadeMoradorAtual.comprovante_url2) {
        arquivosAntigosSubstituidos.push(dadosUnidadeMoradorAtual.comprovante_url2);
      }

      const updatePayload = {
        valor1: valor1,
        modo1: modo1,
        valor2: valor2,
        modo2: modo2,
        data_pagto: dataPagto,
        comprovante_url1: caminho1,
        comprovante_url2: caminho2,
        nome_pix1: nomePix1,
        nome_pix2: nomePix2
      };

      const { error: dbErr } = await supabaseClient
        .from('unidades_mensais')
        .update(updatePayload)
        .eq('id', dadosUnidadeMoradorAtual.id);

      if (dbErr) throw dbErr;
    } catch (txErr) {
      // Se o banco falhou após upload novo, apaga o arquivo novo para não deixar lixo órfão
      if (arquivosNovosEnviados.length > 0) {
        await supabaseClient.storage.from('comprovantes').remove(arquivosNovosEnviados);
      }
      throw txErr;
    }

    // Só remove comprovantes antigos do Storage DEPOIS que o banco confirmou a troca
    if (arquivosAntigosSubstituidos.length > 0) {
      await supabaseClient.storage.from('comprovantes').remove(arquivosAntigosSubstituidos);
    }

    const acrescEnvio = usaMetodoPix(modo1, modo2)
      ? calcularAcrescimoPix(dadosUnidadeMoradorAtual._infoAtraso?.baseValor || 0)
      : 0;
    const notaAcresc = acrescEnvio > 0
      ? ` (Inclui acréscimo Pix de ${formatarMoeda(acrescEnvio)}.)`
      : '';
    const msgSucesso = usaMetodoPix(modo1, modo2)
      ? `✅ Comprovante Pix enviado com sucesso!${notaAcresc} A administração irá conferir e liberar o seu recibo.`
      : `✅ Pagamento via ${modo1} informado com sucesso! A administração irá conferir e liberar o seu recibo.`;
    mostrarToast(msgSucesso);
    await carregarDadosMorador();
  } catch (err) {
    mostrarToast('Erro ao enviar informações de pagamento: ' + err.message);
  } finally {
    btn.disabled = false;
    atualizarVisibilidadePixMorador(false);
  }
}

function gerarReciboMorador() {
  if (!dadosUnidadeMoradorAtual || !dadosUnidadeMoradorAtual.pago) {
    mostrarToast('O recibo só fica disponível após a administração confirmar o pagamento.', 'warning');
    return;
  }
  const u = dadosUnidadeMoradorAtual;
  const v1 = parseFloat(u.valor1) || 0;
  const v2 = parseFloat(u.valor2) || 0;
  const total = (v1 + v2) > 0 ? (v1 + v2) : (parseFloat(u.valor) || 0);
  if (total <= 0) {
    mostrarToast('Valor pago inválido para emissão de recibo. Contate a administração.', 'warning');
    return;
  }
  const mesIndex = document.getElementById('moradorMesSelect').value;
  const ano = document.getElementById('moradorAnoSelect').value;

  abrirJanelaRecibo(
    u.apt, u.morador, total, u.data_pagto, nomesMeses[mesIndex], ano,
    parseFloat(u.valor_aluguel) || 0, parseFloat(u.valor_condominio) || 0, parseFloat(u.valor_multa) || 0,
    {
      pago: true,
      modo1: u.modo1 || '',
      valor1: v1,
      modo2: u.modo2 || '',
      valor2: v2,
      locador: locadorNomeAtualGlobal || 'Administração',
      cpfLocador: locadorCpfAtualGlobal,
      beneficiarioPix: beneficiarioPixAtualGlobal || configReciboAtual.beneficiarioPix,
      multaAtraso: parseFloat(u.multa_atraso) || 0,
      pctMultaAtraso: parseFloat(u.pct_multa_atraso) || 0,
      diasAtraso: parseInt(u.dias_atraso, 10) || 0,
      acrescimoPix: parseFloat(u.acrescimo_pix) || 0,
      atualizadoEm: u.atualizado_em || '',
      idRegistro: u.id || ''
    }
  );
}

// =====================================================================
// VISUALIZADOR DE COMPROVANTES (MODAL PARA ADMIN E MORADOR)
// =====================================================================

async function visualizarArquivoStorage(caminhoStorage, titulo, bucket = 'comprovantes') {
  if (!caminhoStorage) {
    mostrarToast('Nenhum arquivo anexado.');
    return;
  }

  const modal = document.getElementById('modalComprovante');
  const tituloEl = document.getElementById('modalTituloComprovante');
  const corpoEl = document.getElementById('modalCorpoComprovante');
  const linkAba = document.getElementById('modalLinkNovaAba');

  tituloEl.textContent = titulo || 'Visualizar Documento';
  corpoEl.innerHTML = '<p style="color:#fff; padding: 30px;">🔄 Carregando arquivo seguro...</p>';
  document.body.style.overflow = 'hidden';
  modal.style.display = 'flex';

  const { data, error } = await supabaseClient.storage
    .from(bucket)
    .createSignedUrl(caminhoStorage, 3600);

  if (error || !data || !data.signedUrl) {
    corpoEl.innerHTML = `<p style="color:#ff7675; padding: 30px;">Erro ao abrir comprovante: ${error ? error.message : 'Arquivo não encontrado'}</p>`;
    return;
  }

  const url = data.signedUrl;
  linkAba.href = url;

  const isPdf = caminhoStorage.toLowerCase().endsWith('.pdf');
  if (isPdf) {
    corpoEl.innerHTML = `<iframe src="${url}"></iframe>`;
  } else {
    corpoEl.innerHTML = `<img src="${url}" alt="Comprovante Pix">`;
  }
}

function fecharModalComprovante() {
  document.getElementById('modalComprovante').style.display = 'none';
  document.getElementById('modalCorpoComprovante').innerHTML = '';
  document.body.style.overflow = '';
}

function fecharModalSeFundo(event) {
  if (event.target.id === 'modalComprovante') {
    fecharModalComprovante();
  }
}

// =====================================================================
// PAINEL DO ADMINISTRADOR — ALUGUÉIS, CONDOMÍNIO, GASTOS E CONTAS
// =====================================================================

function salvarPreferencias() {
  const ano = document.getElementById('anoSelect').value;
  const mesIndex = document.getElementById('mesSelect').value;
  const abaAtivaElement = document.querySelector('.tab-content.active');
  const abaAtiva = abaAtivaElement ? abaAtivaElement.id : 'abaAlugueis';
  localStorage.setItem('preferencias_visualizacao', JSON.stringify({ ano, mesIndex, abaAtiva }));
}

function abrirAba(idAba, botaoClicado) {
  document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
  document.querySelectorAll('.tab-button').forEach(b => b.classList.remove('active'));
  document.getElementById(idAba).classList.add('active');
  botaoClicado.classList.add('active');
  salvarPreferencias();

  if (idAba === 'abaResumo' && meuGrafico) {
    meuGrafico.resize();
  }
  if (idAba === 'abaOcorrencias') {
    inicializarSelectsOcorrenciaMesAno();
    const selectAnoOcorr = document.getElementById('ocorrAnoSelect');
    const selectMesOcorr = document.getElementById('ocorrMesSelect');
    if (selectAnoOcorr && selectMesOcorr && (!selectAnoOcorr.value || !selectMesOcorr.value)) {
      sincronizarMesCobrancaOcorrencia();
    }
    atualizarSelectUnidadesOcorrencia();
  }
  if (idAba === 'abaDocumentos') {
    atualizarSelectUnidadesContrato();
  }
  if (idAba === 'abaUsoPlano') {
    carregarUsoSupabase(!usoSupabaseJaCarregado);
  }
  if (idAba === 'abaCobrancas') {
    carregarCobrancasAdmin();
  }
  if (idAba === 'abaCaixa') {
    sincronizarMesFormCaixa();
    atualizarEstiloFormCaixa();
    if (!caixaDadosCarregados) {
      carregarCaixaAdmin(false);
    } else {
      atualizarResumoCardsCaixa();
      preencherCamposObservacoesCaixa();
      renderizarTabelaCaixa();
    }
  }
}

function ObterChaveAtual() {
  return document.getElementById('anoSelect').value + '_' + document.getElementById('mesSelect').value;
}

function agendarSalvar() {
  temAlteracoesPendentesSalvar = true;
  setStatusSync('sync-saving', '⏳ Alterações pendentes...');
  if (timerAutoSave) clearTimeout(timerAutoSave);
  timerAutoSave = setTimeout(() => {
    timerAutoSave = null;
    salvarEstado();
  }, 1400);
}

async function salvarEstadoImediato() {
  if (timerAutoSave) {
    clearTimeout(timerAutoSave);
    timerAutoSave = null;
  }
  return await salvarEstado();
}

async function carregarData() {
  if (timerAutoSave) {
    clearTimeout(timerAutoSave);
    timerAutoSave = null;
  }
  idsUnidadesExcluidas.clear();
  idsGastosExcluidos.clear();
  idsContasExcluidos.clear();
  arquivosComprovantesPendentesRemocao.clear();
  temAlteracoesPendentesSalvar = false;

  salvarPreferencias();
  const chave = ObterChaveAtual();
  setStatusSync('sync-saving', '🔄 Carregando dados...');

  const tabelaUnidades = document.getElementById('tabelaCorpoUnidades');
  const tabelaGastos = document.getElementById('tabelaCorpoGastos');
  const tabelaContas = document.getElementById('tabelaCorpoContas');

  tabelaUnidades.innerHTML = '';
  tabelaGastos.innerHTML = '';
  tabelaContas.innerHTML = '';

  try {
    // Sincroniza multas automáticas por atraso no banco antes de ler o mês
    await sincronizarMultasAtrasoNoBanco(chave);

    const [resUnidades, resGastos, resContas, resConfigs] = await Promise.all([
      supabaseClient.from('unidades_mensais').select('*').eq('chave_mes', chave).order('id', { ascending: true }),
      supabaseClient.from('gastos_mensais').select('*').eq('chave_mes', chave).order('id', { ascending: true }),
      supabaseClient.from('contas_mensais').select('*').eq('chave_mes', chave).order('id', { ascending: true }),
      supabaseClient.from('config_mensal').select('*').in('chave_mes', [chave, 'global'])
    ]);

    if (resUnidades.error) throw resUnidades.error;
    if (resGastos.error) throw resGastos.error;
    if (resContas.error) throw resContas.error;
    if (resConfigs.error) throw resConfigs.error;

    const cfgGlobal = (resConfigs.data || []).find(c => c.chave_mes === 'global') || {};
    const cfgMes = (resConfigs.data || []).find(c => c.chave_mes === chave) || {};
    atualizarConfigVencimentoAPartirBanco(cfgGlobal, cfgMes);
    aplicarConfigGlobalDoBanco(cfgGlobal, cfgMes);
    const cpfAtual = cfgGlobal.cpf_dono || cfgMes.cpf_dono || '';

    document.getElementById('chavePixGlobal').value = chavePixAtualGlobal;
    document.getElementById('beneficiarioPixGlobal').value = beneficiarioPixAtualGlobal;
    const elLocNome = document.getElementById('locadorNomeGlobal');
    const elLocCpf = document.getElementById('locadorCpfGlobal');
    const elWppNome = document.getElementById('whatsappNomeGlobal');
    const elWppNum = document.getElementById('whatsappNumeroGlobal');
    const elAvisoContatoSql = document.getElementById('avisoSchemaContatoSql');
    if (elAvisoContatoSql) {
      elAvisoContatoSql.style.display = schemaConfigContatoDisponivel ? 'none' : 'block';
    }
    if (elLocNome) elLocNome.value = locadorNomeAtualGlobal;
    if (elLocCpf) elLocCpf.value = locadorCpfAtualGlobal;
    if (elWppNome) elWppNome.value = whatsappNomeAtualGlobal;
    if (elWppNum) elWppNum.value = whatsappNumeroAtualGlobal;
    const campoCpfDono = document.getElementById('cpfDonoGlobal');
    if (campoCpfDono) {
      campoCpfDono.value = formatarCpfBR(cpfAtual);
    }

    const unidades = resUnidades.data || [];
    const moradoresCadastrados = (listaPerfisCache || []).filter(p => p.role === 'morador' && p.apt);

    if (unidades.length === 0 && moradoresCadastrados.length > 0) {
      moradoresCadastrados.forEach(p => {
        const alug = parseFloat(p.valor_aluguel) || 0;
        const cond = parseFloat(p.valor_condominio) || 0;
        const tot = alug + cond;
        adicionarLinhaUnidadeComDados({
          apt: p.apt,
          morador: p.morador || '',
          inscricao_iptu: p.inscricao_iptu || '',
          valor_aluguel: alug,
          valor_condominio: cond,
          valor: tot,
          valor1: tot,
          pago: false,
          status_pix: 'pendente'
        });
      });
      await salvarEstado();
    } else if (unidades.length === 0) {
      adicionarLinhaUnidade(false);
    } else {
      unidades.forEach(item => {
        if ('multa_atraso' in item) schemaMultaAtrasoDisponivel = true;
        if ('enviado_em' in item) schemaEnviadoEmDisponivel = true;
        if ('acrescimo_pix' in item) schemaAcrescimoPixUnidadeDisponivel = true;
        if (!item.inscricao_iptu && item.apt) {
          const perf = buscarPerfilMoradorPorApt(item.apt);
          if (perf && perf.inscricao_iptu) {
            item.inscricao_iptu = perf.inscricao_iptu;
          }
        }
        adicionarLinhaUnidadeComDados(item);
      });
    }

    const gastos = resGastos.data || [];
    if (gastos.length === 0) {
      adicionarLinhaGasto(false);
    } else {
      gastos.forEach(g => adicionarLinhaGastoComDados(g.nome, g.valor, g.id));
    }

    const contas = resContas.data || [];
    if (contas.length === 0) {
      adicionarLinhaConta(false);
    } else {
      contas.forEach(c => adicionarLinhaContaComDados(c.nome, c.data_vencimento, c.valor, c.pago, c.id));
    }

    calcularTotais();
    renderizarAbaComprovantes();
    atualizarSelectUnidadesOcorrencia();
    sincronizarMesFormCaixa();
    if (caixaDadosCarregados) {
      atualizarResumoCardsCaixa();
      preencherCamposObservacoesCaixa();
      renderizarTabelaCaixa();
    }
    setStatusSync('sync-ok', '☁️ Sincronizado com a nuvem');
  } catch (err) {
    setStatusSync('sync-err', '⚠️ Erro ao carregar');
    console.error(err);
  }
}

function recalcularTotalLinhaUnidade(inputEl) {
  const tr = inputEl.closest('tr');
  if (!tr) return;
  const aluguel = parseFloat(tr.querySelector('.valor-aluguel')?.value) || 0;
  const condominio = parseFloat(tr.querySelector('.valor-condominio')?.value) || 0;
  const multa = parseFloat(tr.querySelector('.valor-multa')?.value) || 0;
  const pago = tr.querySelector('.check-pago')?.checked || false;
  const isentar = tr.getAttribute('data-isentarmulta') === '1';
  const pctAtraso = parseFloat(tr.getAttribute('data-pctmultaatraso')) || 0;
  const diasAtraso = parseInt(tr.getAttribute('data-diasatraso'), 10) || 0;
  const baseNova = aluguel + condominio;
  let multaAtraso = parseFloat(tr.getAttribute('data-multaatraso')) || 0;

  if (!pago && !isentar && pctAtraso > 0 && baseNova > 0) {
    multaAtraso = Math.round(baseNova * (pctAtraso / 100) * 100) / 100;
    tr.setAttribute('data-multaatraso', String(multaAtraso));
    const badgeAtraso = tr.querySelector('.badge-multa-atraso-mini');
    if (badgeAtraso) {
      badgeAtraso.textContent = `+ Atraso ${pctAtraso}%: ${formatarMoeda(multaAtraso)}${diasAtraso > 0 ? ' (' + diasAtraso + 'd)' : ''}`;
    }
  }

  const totalInput = tr.querySelector('.valor-total');
  const val1Input = tr.querySelector('.valor-1');
  const modo1 = tr.querySelector('.modo-1')?.value || '';
  const modo2 = tr.querySelector('.modo-2')?.value || '';
  const usaPix = usaMetodoPix(modo1, modo2);
  const acrescAnt = parseFloat(tr.getAttribute('data-acrescimopix')) || 0;
  const baseParaPix = baseNova > 0
    ? baseNova
    : Math.max((parseFloat(totalInput?.value) || 0) - multa - multaAtraso - acrescAnt, 0);

  let acrescimoPix = acrescAnt;
  if (!pago) {
    acrescimoPix = usaPix ? calcularAcrescimoPix(baseParaPix) : 0;
    tr.setAttribute('data-acrescimopix', String(acrescimoPix));
  }
  atualizarBadgeAcrescimoPixLinha(tr, acrescimoPix, pago);

  if (baseParaPix > 0 || multa > 0 || multaAtraso > 0 || acrescimoPix > 0) {
    const soma = (baseParaPix + multa + multaAtraso + acrescimoPix).toFixed(2);
    const totalAnterior = totalInput.value;
    totalInput.value = soma;
    if (val1Input && !pago && (!val1Input.value || val1Input.value === totalAnterior)) {
      val1Input.value = soma;
    }
  }
}

function adicionarLinhaUnidade(agendar = true) {
  adicionarLinhaUnidadeComDados({});
  if (agendar) agendarSalvar();
}

function adicionarLinhaUnidadeComDados(item = {}) {
  const tabela = document.getElementById('tabelaCorpoUnidades');
  const tr = document.createElement('tr');

  const apt = item.apt || '';
  const morador = item.morador || '';
  const inscricaoIptu = item.inscricao_iptu || '';
  const valorAluguel = item.valor_aluguel ? item.valor_aluguel : '';
  const valorCondominio = item.valor_condominio ? item.valor_condominio : '';
  const valorMulta = item.valor_multa ? item.valor_multa : '';
  const valorTotal = item.valor !== undefined && item.valor !== null && item.valor !== 0 ? item.valor : (item.valor === 0 ? '0' : '');
  const valor1 = item.valor1 !== undefined && item.valor1 !== null && item.valor1 !== 0 ? item.valor1 : (item.valor1 === 0 ? '0' : '');
  const modo1 = item.modo1 || '';
  const valor2 = item.valor2 !== undefined && item.valor2 !== null && item.valor2 !== 0 ? item.valor2 : '';
  const modo2 = item.modo2 || '';
  const dataPagto = item.data_pagto || '';
  const pago = !!item.pago;
  const impresso = !!item.impresso;
  const nomePix1 = item.nome_pix1 || '';
  const nomePix2 = item.nome_pix2 || '';
  const url1 = item.comprovante_url1 || '';
  const url2 = item.comprovante_url2 || '';
  const statusPix = item.status_pix || 'pendente';
  const obsPix = item.obs_pix || '';

  if (pago) tr.classList.add('linha-paga');
  else if (statusPix === 'em_analise') tr.classList.add('linha-analise');

  tr.setAttribute('data-nomepix1', nomePix1);
  tr.setAttribute('data-nomepix2', nomePix2);
  tr.setAttribute('data-url1', url1);
  tr.setAttribute('data-url2', url2);
  const chaveMesLinha = ObterChaveAtual();
  const infoAtrasoLinha = (item.apt || item.valor_aluguel || item.valor_condominio || item.valor)
    ? calcularMultaAtrasoUnidade(item, chaveMesLinha, configVencimentoAtual)
    : { multaAtraso: 0, diasAtraso: 0, pctMulta: 0, isentar: false };
  const multaAtrasoSalva = pago ? (parseFloat(item.multa_atraso) || 0) : infoAtrasoLinha.multaAtraso;
  const pctAtrasoLinha = pago ? (parseFloat(item.pct_multa_atraso) || 0) : infoAtrasoLinha.pctMulta;
  const diasAtrasoLinha = pago ? (parseInt(item.dias_atraso, 10) || 0) : infoAtrasoLinha.diasAtraso;
  const isentarLinha = !!item.isentar_multa_atraso;
  const acrescimoPixSalvo = (pago || statusPix === 'em_analise')
    ? (parseFloat(item.acrescimo_pix) || 0)
    : infoAtrasoLinha.acrescimoPix;
  const valorTotalExibir = (!pago && (
    (!schemaMultaAtrasoDisponivel && multaAtrasoSalva > 0) ||
    (!infoAtrasoLinha.naVigencia && parseFloat(item.multa_atraso) > 0) ||
    (!schemaAcrescimoPixUnidadeDisponivel && statusPix !== 'em_analise' && acrescimoPixSalvo > 0)
  ))
    ? infoAtrasoLinha.totalAtualizado.toFixed(2)
    : valorTotal;
  const badgeAcrescimoPixHtml = acrescimoPixSalvo > 0
    ? `<div class="badge-acrescimo-pix-mini" title="Acréscimo automático aplicado por pagamento via Pix">${pago ? 'Pix pago' : '+ Acrésc. Pix'}: ${formatarMoeda(acrescimoPixSalvo)}</div>`
    : '';

  let badgeMultaAtrasoHtml = '';
  if (isentarLinha && !pago && infoAtrasoLinha.diasAtraso > 0) {
    badgeMultaAtrasoHtml = `<div class="badge-multa-atraso-mini is-isenta" title="Multa por atraso isenta pela administração">Atraso isento (${infoAtrasoLinha.diasAtraso}d)</div>`;
  } else if (multaAtrasoSalva > 0) {
    const cls20 = pctAtrasoLinha >= 20 ? ' is-20' : '';
    const pref = pago ? 'Atraso pago' : '+ Atraso';
    badgeMultaAtrasoHtml = `<div class="badge-multa-atraso-mini${cls20}" title="Multa automática por atraso após o dia ${configVencimentoAtual.diaVencimento}">${pref} ${pctAtrasoLinha}%: ${formatarMoeda(multaAtrasoSalva)}${diasAtrasoLinha > 0 ? ' (' + diasAtrasoLinha + 'd)' : ''}</div>`;
  }

  if (item.id !== undefined && item.id !== null && String(item.id) !== '') {
    tr.setAttribute('data-id', String(item.id));
    tr.setAttribute('data-dirty', '0');
  } else {
    tr.setAttribute('data-dirty', '1');
  }
  tr.setAttribute('data-atualizadoem', item.atualizado_em || '');
  tr.setAttribute('data-enviadoem', item.enviado_em || '');
  tr.setAttribute('data-pixacao', '0');
  tr.setAttribute('data-statuspix', statusPix);
  tr.setAttribute('data-obspix', obsPix);
  tr.setAttribute('data-multaatraso', String(multaAtrasoSalva));
  tr.setAttribute('data-pctmultaatraso', String(pctAtrasoLinha));
  tr.setAttribute('data-diasatraso', String(diasAtrasoLinha));
  tr.setAttribute('data-isentarmulta', isentarLinha ? '1' : '0');
  tr.setAttribute('data-acrescimopix', String(acrescimoPixSalvo));

  const opcoesModo = (selecionado) => `
    <option value="" ${selecionado === '' ? 'selected' : ''}>Nenhum</option>
    <option value="Dinheiro" ${selecionado === 'Dinheiro' ? 'selected' : ''}>Dinheiro</option>
    <option value="Pix" ${selecionado === 'Pix' ? 'selected' : ''}>Pix</option>
    <option value="Cheque" ${selecionado === 'Cheque' ? 'selected' : ''}>Cheque</option>
  `;

  tr.innerHTML = `
    <td><input type="text" placeholder="Apt 101" value="${escapeHtml(apt)}" oninput="agendarSalvar()"></td>
    <td><input type="text" placeholder="Nome" value="${escapeHtml(morador)}" oninput="agendarSalvar()"></td>
    <td><input type="text" class="inscricao-iptu" placeholder="Nº Inscrição" value="${escapeHtml(inscricaoIptu)}" oninput="agendarSalvar()"></td>
    <td><input type="number" step="0.01" class="valor-aluguel" placeholder="1500.00" value="${escapeHtml(valorAluguel)}" oninput="recalcularTotalLinhaUnidade(this); agendarSalvar(); calcularTotais();"></td>
    <td><input type="number" step="0.01" class="valor-condominio" placeholder="500.00" value="${escapeHtml(valorCondominio)}" oninput="recalcularTotalLinhaUnidade(this); agendarSalvar(); calcularTotais();"></td>
    <td>
      <input type="number" step="0.01" class="valor-multa" placeholder="0.00" value="${escapeHtml(valorMulta)}" style="${parseFloat(valorMulta) > 0 ? 'color:#c0392b; font-weight:bold; background:#fff5f5;' : ''}" oninput="recalcularTotalLinhaUnidade(this); agendarSalvar(); calcularTotais();">
      ${badgeMultaAtrasoHtml}
    </td>
    <td>
      <input type="number" step="0.01" class="valor-total" placeholder="2000.00" value="${escapeHtml(valorTotalExibir)}" oninput="agendarSalvar()">
      ${badgeAcrescimoPixHtml}
    </td>
    <td>
      <div style="margin-bottom: 6px; padding-bottom: 6px; border-bottom: 1px dashed #ccc;">
        <div style="display:flex; gap:4px; align-items:center;">
          <span style="font-size:10px; font-weight:bold;">1:</span>
          <input type="number" step="0.01" class="valor-1" placeholder="R$" value="${escapeHtml(valor1)}" oninput="agendarSalvar(); calcularTotais();" style="width: 72px;">
          <select class="modo-1" onchange="alterarModoPagamento(this, 1, true); agendarSalvar(); calcularTotais();" style="width: 82px;">
            ${opcoesModo(modo1)}
          </select>
        </div>
        <div class="pix-area-1"></div>
      </div>
      <div style="display:flex; gap:4px; align-items:center;">
        <span style="font-size:10px; font-weight:bold;">2:</span>
        <input type="number" step="0.01" class="valor-2" placeholder="R$" value="${escapeHtml(valor2)}" oninput="agendarSalvar(); calcularTotais();" style="width: 72px;">
        <select class="modo-2" onchange="alterarModoPagamento(this, 2, true); agendarSalvar(); calcularTotais();" style="width: 82px;">
          ${opcoesModo(modo2)}
        </select>
      </div>
      <div class="pix-area-2"></div>
    </td>
    <td><input type="date" value="${escapeHtml(dataPagto)}" onchange="agendarSalvar(); renderizarAbaComprovantes();"></td>
    <td>
      <div class="status-container">
        <input type="checkbox" class="check-pago" ${pago ? 'checked' : ''} onchange="atualizarStatusPago(this); agendarSalvar(); calcularTotais();">
        <span class="status-texto ${pago ? 'status-pago' : 'status-pendente'}">${pago ? 'Pago' : 'Pendente'}</span>
      </div>
    </td>
    <td>
      <div class="status-container">
        <input type="checkbox" class="check-impresso" ${impresso ? 'checked' : ''} onchange="atualizarStatusImpresso(this); agendarSalvar();">
        <span class="status-texto ${impresso ? 'status-pago' : 'status-pendente'}">${impresso ? 'Sim' : 'Não'}</span>
      </div>
    </td>
    <td class="no-print">
      <div class="acoes-cell">
        <button class="btn-recibo" onclick="gerarReciboLinha(this)">📜 Recibo</button>
        <button class="btn-danger" onclick="removerLinha(this)">Excluir</button>
      </div>
    </td>
  `;

  tabela.appendChild(tr);
  alterarModoPagamento(tr.querySelector('.modo-1'), 1);
  alterarModoPagamento(tr.querySelector('.modo-2'), 2);
}

function adicionarLinhaGasto(agendar = true) {
  adicionarLinhaGastoComDados('', '');
  if (agendar) agendarSalvar();
}

function adicionarLinhaGastoComDados(nome = '', valor = '', id = null) {
  const tabela = document.getElementById('tabelaCorpoGastos');
  const tr = document.createElement('tr');
  if (id !== undefined && id !== null && String(id) !== '') {
    tr.setAttribute('data-id', String(id));
    tr.setAttribute('data-dirty', '0');
  } else {
    tr.setAttribute('data-dirty', '1');
  }
  tr.innerHTML = `
    <td><input type="text" placeholder="Ex: Faxina, Manutenção" value="${escapeHtml(nome)}" oninput="agendarSalvar()"></td>
    <td><input type="number" step="0.01" class="gasto-valor" placeholder="250.00" value="${escapeHtml(valor)}" oninput="agendarSalvar(); calcularTotais();"></td>
    <td class="no-print"><button class="btn-danger" onclick="removerLinha(this)">Excluir</button></td>
  `;
  tabela.appendChild(tr);
}

function adicionarLinhaConta(agendar = true) {
  adicionarLinhaContaComDados('', '', '', false);
  if (agendar) agendarSalvar();
}

function adicionarLinhaContaComDados(nome = '', dataVencimento = '', valor = '', pago = false, id = null) {
  const tabela = document.getElementById('tabelaCorpoContas');
  const tr = document.createElement('tr');
  if (id !== undefined && id !== null && String(id) !== '') {
    tr.setAttribute('data-id', String(id));
    tr.setAttribute('data-dirty', '0');
  } else {
    tr.setAttribute('data-dirty', '1');
  }
  if (pago) tr.classList.add('linha-paga');

  tr.innerHTML = `
    <td><input type="text" placeholder="Ex: Conta de Água, Luz" value="${escapeHtml(nome)}" oninput="agendarSalvar()"></td>
    <td><input type="number" step="0.01" class="conta-valor" placeholder="150.00" value="${escapeHtml(valor)}" oninput="agendarSalvar()"></td>
    <td><input type="date" value="${escapeHtml(dataVencimento)}" onchange="agendarSalvar()"></td>
    <td>
      <div class="status-container">
        <input type="checkbox" class="check-conta-pago" ${pago ? 'checked' : ''} onchange="atualizarStatusConta(this); agendarSalvar();">
        <span class="status-texto ${pago ? 'status-pago' : 'status-pendente'}">${pago ? 'Pago' : 'Pendente'}</span>
      </div>
    </td>
    <td class="no-print"><button class="btn-danger" onclick="removerLinha(this)">Excluir</button></td>
  `;
  tabela.appendChild(tr);
}

function atualizarStatusConta(checkbox) {
  const tr = checkbox.closest('tr');
  if (tr) { tr.setAttribute('data-dirty', '1'); tr.setAttribute('data-pixacao', '1'); }
  const statusTexto = checkbox.nextElementSibling;
  if (checkbox.checked) {
    tr.classList.add('linha-paga');
    statusTexto.textContent = 'Pago';
    statusTexto.className = 'status-texto status-pago';
  } else {
    tr.classList.remove('linha-paga');
    statusTexto.textContent = 'Pendente';
    statusTexto.className = 'status-texto status-pendente';
  }
}

function atualizarStatusPago(checkbox) {
  const tr = checkbox.closest('tr');
  if (tr) { tr.setAttribute('data-dirty', '1'); tr.setAttribute('data-pixacao', '1'); }
  const statusTexto = checkbox.nextElementSibling;
  if (checkbox.checked) {
    tr.classList.remove('linha-analise');
    tr.classList.add('linha-paga');
    tr.setAttribute('data-statuspix', 'aprovado');
    statusTexto.textContent = 'Pago';
    statusTexto.className = 'status-texto status-pago';
  } else {
    tr.classList.remove('linha-paga');
    const temAnexo = !!(tr.getAttribute('data-url1') || tr.getAttribute('data-url2'));
    if (temAnexo) {
      tr.classList.add('linha-analise');
      tr.setAttribute('data-statuspix', 'em_analise');
    } else {
      tr.classList.remove('linha-analise');
      tr.setAttribute('data-statuspix', 'pendente');
    }
    statusTexto.textContent = 'Pendente';
    statusTexto.className = 'status-texto status-pendente';
  }
  renderizarAbaComprovantes();
}

function atualizarStatusImpresso(checkbox) {
  const statusTexto = checkbox.nextElementSibling;
  if (checkbox.checked) {
    statusTexto.textContent = 'Sim';
    statusTexto.className = 'status-texto status-pago';
  } else {
    statusTexto.textContent = 'Não';
    statusTexto.className = 'status-texto status-pendente';
  }
}

function alterarModoPagamento(selectElement, numParte, recalcular = false) {
  const td = selectElement.closest('td');
  const tr = selectElement.closest('tr');
  const pixArea = td.querySelector('.pix-area-' + numParte);
  const urlAnexo = tr.getAttribute('data-url' + numParte);
  const statusPix = tr.getAttribute('data-statuspix') || 'pendente';
  const pago = tr.querySelector('.check-pago')?.checked || false;

  if (selectElement.value === 'Pix') {
    if (urlAnexo) {
      pixArea.innerHTML = `<div class="pix-container">
        <a href="#" class="info-badge no-print" style="color: #16a085; font-weight: bold;" onclick="visualizarArquivoStorage('${escapeJsAttr(urlAnexo)}', 'Comprovante Pix - Parte ${numParte}'); return false;">
          📎 Ver Comprovante P${numParte}
        </a>
      </div>`;
    } else {
      pixArea.innerHTML = '<div class="pix-container"><span class="info-badge no-print" style="color: #7f8c8d;">Sem anexo</span></div>';
    }
  } else if (selectElement.value && !pago && statusPix === 'em_analise' && numParte === 1) {
    pixArea.innerHTML = `<div class="pix-container"><span class="info-badge no-print" style="color: #d68910; font-weight: bold;">⏳ Informado pelo morador (${escapeHtml(selectElement.value)})</span></div>`;
  } else {
    pixArea.innerHTML = '';
  }
  if (recalcular && tr && !pago) {
    tr.setAttribute('data-dirty', '1');
    tr.setAttribute('data-pixacao', '1');
    recalcularTotalLinhaUnidade(tr.querySelector('.valor-total') || selectElement);
  }
  renderizarAbaComprovantes();
}

function removerLinha(btn) {
  const tr = btn.closest('tr');
  if (!tr) return;
  const tbodyId = tr.parentElement?.id || '';
  const url1 = tr.getAttribute('data-url1') || '';
  const url2 = tr.getAttribute('data-url2') || '';
  const temAnexo = (tbodyId === 'tabelaCorpoUnidades') && (url1 || url2);

  const msgConf = temAnexo
    ? 'Deseja realmente excluir esta unidade? Os comprovantes Pix anexados a ela também serão removidos do Storage ao salvar.'
    : 'Deseja realmente excluir esta linha?';
  if (!confirm(msgConf)) return;

  const rowId = tr.getAttribute('data-id');
  if (rowId) {
    if (tbodyId === 'tabelaCorpoUnidades') idsUnidadesExcluidas.add(rowId);
    else if (tbodyId === 'tabelaCorpoGastos') idsGastosExcluidos.add(rowId);
    else if (tbodyId === 'tabelaCorpoContas') idsContasExcluidos.add(rowId);
  }
  if (temAnexo) {
    if (url1) arquivosComprovantesPendentesRemocao.add(url1);
    if (url2) arquivosComprovantesPendentesRemocao.add(url2);
  }

  tr.remove();
  agendarSalvar();
  calcularTotais();
  renderizarAbaComprovantes();
}

// =====================================================================
// ABA DE COMPROVANTES PIX
// =====================================================================

function atualizarNomePix(index, parte, novoNome) {
  const linhasUnidades = document.querySelectorAll('#tabelaCorpoUnidades tr');
  if (linhasUnidades[index]) {
    linhasUnidades[index].setAttribute('data-nomepix' + parte, novoNome);
    linhasUnidades[index].setAttribute('data-dirty', '1');
    linhasUnidades[index].setAttribute('data-pixacao', '1');
    agendarSalvar();
  }
}

function renderizarAbaComprovantes() {
  const tabela = document.getElementById('tabelaCorpoComprovantes');
  if (!tabela) return;
  tabela.innerHTML = '';

  const mesIndex = document.getElementById('mesSelect').value;
  const ano = document.getElementById('anoSelect').value;
  const nomeMes = nomesMeses[mesIndex];

  const linhasUnidades = document.querySelectorAll('#tabelaCorpoUnidades tr');
  let contadorEmAnalise = 0;
  let linhasComComprovante = 0;

  linhasUnidades.forEach((linha, index) => {
    const modo1 = linha.querySelector('.modo-1').value;
    const modo2 = linha.querySelector('.modo-2').value;
    const url1 = linha.getAttribute('data-url1') || '';
    const url2 = linha.getAttribute('data-url2') || '';
    const statusPix = linha.getAttribute('data-statuspix') || 'pendente';
    const pago = linha.querySelector('.check-pago').checked;

    // Exibe apenas unidades que realmente possuem comprovante anexado (P1 ou P2)
    if (url1 || url2) {
      linhasComComprovante++;
      if (!pago && statusPix === 'em_analise') contadorEmAnalise++;

      const inputsTexto = linha.querySelectorAll('input[type="text"]');
      const apt = inputsTexto[0].value || 'Unidade';
      const morador = inputsTexto[1].value || 'Morador';

      const dataPagto = linha.querySelector('input[type="date"]').value;
      const dataFormatada = formatarDataBR(dataPagto);
      const enviadoEmRaw = linha.getAttribute('data-enviadoem') || '';
      const atualizadoEmRaw = linha.getAttribute('data-atualizadoem') || '';
      const dataEnvioIso = extrairDataIsoSP(enviadoEmRaw || (statusPix === 'em_analise' ? atualizadoEmRaw : ''));
      const divergenciaData = !pago && statusPix === 'em_analise' && dataPagto && dataEnvioIso && dataPagto < dataEnvioIso;
      let dataColHtml = escapeHtml(dataFormatada);
      if (enviadoEmRaw && statusPix === 'em_analise') {
        dataColHtml += `<div style="font-size:10.5px; color:#555; margin-top:2px;">Envio: ${escapeHtml(formatarDataBR(dataEnvioIso))}</div>`;
      }
      if (divergenciaData) {
        dataColHtml += `<div class="badge-divergencia-data" title="A data digitada pelo morador (${escapeHtml(dataFormatada)}) é anterior à data real do envio no servidor (${escapeHtml(formatarDataBR(dataEnvioIso))}). Confira a data no comprovante bancário!">⚠️ Data ≠ envio</div>`;
      }

      let valorPixTotal = 0;
      if (modo1 === 'Pix') valorPixTotal += parseFloat(linha.querySelector('.valor-1').value) || 0;
      if (modo2 === 'Pix') valorPixTotal += parseFloat(linha.querySelector('.valor-2').value) || 0;

      let botoesAnexoHtml = '';
      if (url1) {
        botoesAnexoHtml += `<div style="display:inline-flex; gap:3px; align-items:center; margin:2px;">
          <button type="button" class="btn-copy" style="padding: 5px 9px; font-size: 11px;" onclick="visualizarArquivoStorage('${escapeJsAttr(url1)}', 'Comprovante P1 — ${escapeJsAttr(apt)} (${escapeJsAttr(morador)})')">👁️ Ver P1</button>
          <button type="button" class="btn-danger" style="padding: 5px 7px; font-size: 11px;" title="Excluir arquivo do Comprovante P1" onclick="excluirComprovantePix(${index}, 1)">🗑️</button>
        </div>`;
      }
      if (url2) {
        botoesAnexoHtml += `<div style="display:inline-flex; gap:3px; align-items:center; margin:2px;">
          <button type="button" class="btn-copy" style="padding: 5px 9px; font-size: 11px;" onclick="visualizarArquivoStorage('${escapeJsAttr(url2)}', 'Comprovante P2 — ${escapeJsAttr(apt)} (${escapeJsAttr(morador)})')">👁️ Ver P2</button>
          <button type="button" class="btn-danger" style="padding: 5px 7px; font-size: 11px;" title="Excluir arquivo do Comprovante P2" onclick="excluirComprovantePix(${index}, 2)">🗑️</button>
        </div>`;
      }


      let inputsHtml = '';
      if (modo1 === 'Pix' || url1) {
        let nome1 = linha.getAttribute('data-nomepix1');
        if (!nome1) nome1 = `[PIX-P1-${nomeMes}-${ano}]_${apt}_${morador}`;
        inputsHtml += `<input type="text" value="${escapeHtml(nome1)}" onchange="atualizarNomePix(${index}, 1, this.value)" style="width: 100%; margin-bottom: 4px; font-family: monospace; font-size: 11px;">`;
      }
      if (modo2 === 'Pix' || url2) {
        let nome2 = linha.getAttribute('data-nomepix2');
        if (!nome2) nome2 = `[PIX-P2-${nomeMes}-${ano}]_${apt}_${morador}`;
        inputsHtml += `<input type="text" value="${escapeHtml(nome2)}" onchange="atualizarNomePix(${index}, 2, this.value)" style="width: 100%; font-family: monospace; font-size: 11px;">`;
      }

      let conferenciaHtml = '';
      if (pago) {
        conferenciaHtml = `
          <div class="status-texto status-pago" style="margin-bottom:5px;">✅ Confirmado / Pago</div>
          <div style="display:flex; gap:4px; flex-wrap:wrap;">
            <button type="button" class="btn-warning" style="padding: 4px 8px; font-size: 11px;" title="Desfazer baixa e voltar para Pendente" onclick="desfazerPagamentoPix(${index})">↩️ Desfazer</button>
            ${(url1 || url2) ? `<button type="button" class="btn-danger" style="padding: 4px 8px; font-size: 11px;" title="Excluir arquivo(s) do Storage (e opcionalmente voltar para Pendente)" onclick="excluirComprovantePix(${index})">🗑️ Excluir</button>` : ''}
          </div>
        `;
      } else {
        conferenciaHtml = `
          <div style="display:flex; gap:4px; flex-wrap:wrap;">
            <button type="button" class="btn-add" style="padding: 5px 8px; font-size: 11px;" onclick="aprovarComprovantePix(${index})">✅ Confirmar</button>
            ${(url1 || url2) ? `<button type="button" class="btn-warning" style="padding: 5px 8px; font-size: 11px;" title="Recusar e pedir reenvio ao morador" onclick="recusarComprovantePix(${index})">↩️ Recusar</button>` : ''}
            ${(url1 || url2) ? `<button type="button" class="btn-danger" style="padding: 5px 8px; font-size: 11px;" title="Excluir arquivo(s) sem registrar recusa" onclick="excluirComprovantePix(${index})">🗑️ Excluir</button>` : ''}
          </div>
          ${statusPix === 'em_analise' ? '<div style="font-size:11px; color:#d68910; font-weight:bold; margin-top:3px;">⏳ Enviado pelo morador</div>' : ''}
        `;
      }

      const tr = document.createElement('tr');
      if (statusPix === 'em_analise' && !pago) tr.classList.add('linha-analise');

      tr.innerHTML = `
        <td><strong>${escapeHtml(apt)}</strong></td>
        <td>${escapeHtml(morador)}</td>
        <td>${dataColHtml}</td>
        <td style="font-weight: bold; color: #27ae60;">${formatarMoeda(valorPixTotal)}</td>
        <td>${botoesAnexoHtml}</td>
        <td>${inputsHtml}</td>
        <td class="no-print">${conferenciaHtml}</td>
      `;
      tabela.appendChild(tr);
    }
  });

  if (linhasComComprovante === 0) {
    tabela.innerHTML = '<tr><td colspan="7" style="text-align:center; color:#7f8c8d; padding:18px;">Nenhum comprovante Pix anexado neste mês.</td></tr>';
  }

  const pill = document.getElementById('badgePendentesPix');
  if (pill) {
    if (contadorEmAnalise > 0) {
      pill.textContent = contadorEmAnalise;
      pill.style.display = 'inline-block';
    } else {
      pill.style.display = 'none';
    }
  }

  let totalEmAnaliseMes = 0;
  linhasUnidades.forEach(linha => {
    const p = linha.querySelector('.check-pago')?.checked || false;
    const st = linha.getAttribute('data-statuspix') || 'pendente';
    if (!p && st === 'em_analise') totalEmAnaliseMes++;
  });
  const pillAlugueis = document.getElementById('badgePendentesAlugueis');
  if (pillAlugueis) {
    if (totalEmAnaliseMes > 0) {
      pillAlugueis.textContent = totalEmAnaliseMes;
      pillAlugueis.style.display = 'inline-block';
    } else {
      pillAlugueis.style.display = 'none';
    }
  }
}

async function aprovarComprovantePix(indexUnidade) {
  const linhasUnidades = document.querySelectorAll('#tabelaCorpoUnidades tr');
  const tr = linhasUnidades[indexUnidade];
  if (!tr) return;

  const checkPago = tr.querySelector('.check-pago');
  checkPago.checked = true;
  tr.setAttribute('data-statuspix', 'aprovado');
  tr.setAttribute('data-obspix', '');
  tr.setAttribute('data-dirty', '1');
  tr.setAttribute('data-pixacao', '1');

  const dateInput = tr.querySelector('input[type="date"]');
  if (!dateInput.value) {
    dateInput.value = obterDataHojeSP().iso;
  }

  atualizarStatusPago(checkPago);
  calcularTotais();
  await salvarEstadoImediato();
}

async function recusarComprovantePix(indexUnidade) {
  const motivo = prompt('Informe o motivo para o morador reenviar o comprovante (ex: Arquivo ilegível ou valor divergente):');
  if (motivo === null) return;

  const linhasUnidades = document.querySelectorAll('#tabelaCorpoUnidades tr');
  const tr = linhasUnidades[indexUnidade];
  if (!tr) return;

  const url1 = tr.getAttribute('data-url1') || '';
  const url2 = tr.getAttribute('data-url2') || '';
  const arquivosParaApagar = [url1, url2].filter(Boolean);

  arquivosParaApagar.forEach(p => arquivosComprovantesPendentesRemocao.add(p));

  tr.setAttribute('data-url1', '');
  tr.setAttribute('data-url2', '');
  tr.setAttribute('data-nomepix1', '');
  tr.setAttribute('data-nomepix2', '');
  tr.setAttribute('data-enviadoem', '');
  tr.classList.remove('linha-analise');
  tr.setAttribute('data-statuspix', 'recusado');
  tr.setAttribute('data-obspix', motivo || 'Comprovante recusado pela administração. Por favor, reenvie.');
  tr.setAttribute('data-dirty', '1');
  tr.setAttribute('data-pixacao', '1');

  const selectModo1 = tr.querySelector('.modo-1');
  const selectModo2 = tr.querySelector('.modo-2');
  if (selectModo1) alterarModoPagamento(selectModo1, 1);
  if (selectModo2) alterarModoPagamento(selectModo2, 2);

  renderizarAbaComprovantes();
  const salvouRecusa = await salvarEstadoImediato();
  if (!salvouRecusa) {
    mostrarToast('Erro ao salvar a recusa no banco de dados. Os arquivos não foram removidos do Storage.', 'error', 5500);
    return;
  }

  const aptLinha = tr.querySelectorAll('input[type="text"]')[0]?.value.trim() || '';
  const moradorLinha = tr.querySelectorAll('input[type="text"]')[1]?.value.trim() || '';
  const perfilDest = buscarPerfilMoradorPorApt(aptLinha);
  const motivoFinal = motivo || 'Comprovante recusado pela administração. Por favor, reenvie.';

  if (perfilDest && perfilDest.celular) {
    const desejaAvisar = confirm(
      `Comprovante recusado e arquivo apagado do banco de dados.\n\nDeseja enviar um aviso agora pelo WhatsApp para ${moradorLinha || perfilDest.morador || aptLinha} (${formatarTelefoneBR(perfilDest.celular)})?`
    );
    if (desejaAvisar) {
      const msgPix = `Olá${moradorLinha ? ' ' + moradorLinha : ''}! Sobre o pagamento da unidade ${aptLinha}: ${motivoFinal}. Por favor, acesse o Portal do Condomínio para anexar novamente o comprovante.`;
      window.open(montarLinkWhatsapp(perfilDest.celular, msgPix), '_blank', 'noopener,noreferrer');
    }
  } else {
    mostrarToast('Comprovante recusado e arquivo apagado do banco de dados. O morador poderá anexar um novo comprovante.');
  }
}

async function desfazerPagamentoPix(indexUnidade) {
  const linhasUnidades = document.querySelectorAll('#tabelaCorpoUnidades tr');
  const tr = linhasUnidades[indexUnidade];
  if (!tr) return;

  const inputsTexto = tr.querySelectorAll('input[type="text"]');
  const aptLinha = inputsTexto[0]?.value.trim() || 'Unidade';
  const moradorLinha = inputsTexto[1]?.value.trim() || '';
  const desc = moradorLinha ? `${aptLinha} (${moradorLinha})` : aptLinha;

  if (!confirm(`Desfazer a confirmação de pagamento de ${desc} e voltar o status para "Pendente"?`)) return;

  const checkPago = tr.querySelector('.check-pago');
  if (!checkPago) return;

  const prevPago = checkPago.checked;
  const prevStatusPix = tr.getAttribute('data-statuspix') || 'pendente';
  const prevClassName = tr.className;

  checkPago.checked = false;
  atualizarStatusPago(checkPago);
  calcularTotais();

  const salvou = await salvarEstadoImediato();
  if (!salvou) {
    checkPago.checked = prevPago;
    tr.setAttribute('data-statuspix', prevStatusPix);
    tr.className = prevClassName;
    const statusTexto = checkPago.nextElementSibling;
    if (statusTexto) {
      statusTexto.textContent = prevPago ? 'Pago' : 'Pendente';
      statusTexto.className = 'status-texto ' + (prevPago ? 'status-pago' : 'status-pendente');
    }
    calcularTotais();
    renderizarAbaComprovantes();
    return;
  }

  mostrarToast(`↩️ Pagamento de ${desc} voltou para "Pendente".`);
}

async function excluirComprovantePix(indexUnidade, parte = null) {
  const linhasUnidades = document.querySelectorAll('#tabelaCorpoUnidades tr');
  const tr = linhasUnidades[indexUnidade];
  if (!tr) return;

  const inputsTexto = tr.querySelectorAll('input[type="text"]');
  const aptLinha = inputsTexto[0]?.value.trim() || 'Unidade';
  const moradorLinha = inputsTexto[1]?.value.trim() || '';
  const desc = moradorLinha ? `${aptLinha} (${moradorLinha})` : aptLinha;

  const url1 = tr.getAttribute('data-url1') || '';
  const url2 = tr.getAttribute('data-url2') || '';

  const arquivosParaApagar = parte === 1
    ? [url1].filter(Boolean)
    : (parte === 2 ? [url2].filter(Boolean) : [url1, url2].filter(Boolean));

  if (arquivosParaApagar.length === 0) {
    mostrarToast('Nenhum arquivo anexado para excluir.', 'warning');
    return;
  }

  const labelParte = parte ? `o arquivo do Comprovante P${parte}` : 'o(s) arquivo(s) de comprovante Pix';
  if (!confirm(
    `Excluir permanentemente ${labelParte} de ${desc}?\n\n` +
    `O arquivo será removido do Storage e da ficha deste mês (sem enviar aviso de recusa ao morador).`
  )) return;

  const checkPago = tr.querySelector('.check-pago');
  const estavaPago = !!(checkPago && checkPago.checked);
  const vaiSobrarOutro = (parte === 1 && !!url2) || (parte === 2 && !!url1);
  let voltarPendente = false;

  if (estavaPago && !vaiSobrarOutro) {
    voltarPendente = confirm(
      `Esta unidade está marcada como "Pago".\n\n` +
      `Deseja também voltar para "Pendente" (limpando a baixa de teste)?\n\n` +
      `• OK = Apagar o arquivo e voltar para Pendente\n` +
      `• Cancelar = Apenas apagar o arquivo e manter como Pago`
    );
  }

  // Snapshot para rollback completo caso o salvamento no banco falhe
  const selectModo1 = tr.querySelector('.modo-1');
  const selectModo2 = tr.querySelector('.modo-2');
  const dateInput = tr.querySelector('input[type="date"]');
  const inputV1 = tr.querySelector('.valor-1');
  const inputV2 = tr.querySelector('.valor-2');
  const inputTotal = tr.querySelector('.valor-total');
  const statusTexto = checkPago ? checkPago.nextElementSibling : null;

  const snapshot = {
    url1,
    url2,
    nomePix1: tr.getAttribute('data-nomepix1') || '',
    nomePix2: tr.getAttribute('data-nomepix2') || '',
    enviadoEm: tr.getAttribute('data-enviadoem') || '',
    statusPix: tr.getAttribute('data-statuspix') || 'pendente',
    obsPix: tr.getAttribute('data-obspix') || '',
    dirty: tr.getAttribute('data-dirty') || '0',
    pixAcao: tr.getAttribute('data-pixacao') || '0',
    className: tr.className,
    pago: estavaPago,
    modo1: selectModo1 ? selectModo1.value : '',
    modo2: selectModo2 ? selectModo2.value : '',
    dataPagto: dateInput ? dateInput.value : '',
    valor1: inputV1 ? inputV1.value : '',
    valor2: inputV2 ? inputV2.value : '',
    valorTotal: inputTotal ? inputTotal.value : '',
    acrescimoPix: tr.getAttribute('data-acrescimopix') || '0'
  };

  const adicionadosNaFila = [];
  arquivosParaApagar.forEach(p => {
    if (!arquivosComprovantesPendentesRemocao.has(p)) {
      arquivosComprovantesPendentesRemocao.add(p);
      adicionadosNaFila.push(p);
    }
  });

  if (parte === 1 || parte === null) {
    tr.setAttribute('data-url1', '');
    tr.setAttribute('data-nomepix1', '');
  }
  if (parte === 2 || parte === null) {
    tr.setAttribute('data-url2', '');
    tr.setAttribute('data-nomepix2', '');
  }

  if (!vaiSobrarOutro) {
    tr.setAttribute('data-enviadoem', '');
    if (voltarPendente && checkPago) {
      checkPago.checked = false;
      tr.classList.remove('linha-paga', 'linha-analise');
      tr.setAttribute('data-statuspix', 'pendente');
      tr.setAttribute('data-obspix', '');
      if (statusTexto) {
        statusTexto.textContent = 'Pendente';
        statusTexto.className = 'status-texto status-pendente';
      }
      if (dateInput) dateInput.value = '';
      if (selectModo1) selectModo1.value = '';
      if (selectModo2) selectModo2.value = '';
      if (inputV2) inputV2.value = '';
      tr.setAttribute('data-acrescimopix', '0');
      atualizarBadgeAcrescimoPixLinha(tr, 0, false);
      const valAlug = parseFloat(tr.querySelector('.valor-aluguel')?.value) || 0;
      const valCond = parseFloat(tr.querySelector('.valor-condominio')?.value) || 0;
      const valMult = parseFloat(tr.querySelector('.valor-multa')?.value) || 0;
      const valMultAtr = parseFloat(tr.getAttribute('data-multaatraso')) || 0;
      const baseSemAcresc = (valAlug + valCond) > 0
        ? (valAlug + valCond + valMult + valMultAtr)
        : Math.max((parseFloat(snapshot.valorTotal) || 0) - (parseFloat(snapshot.acrescimoPix) || 0), 0);
      if (inputTotal && baseSemAcresc > 0) inputTotal.value = baseSemAcresc.toFixed(2);
      if (inputV1 && baseSemAcresc > 0) inputV1.value = baseSemAcresc.toFixed(2);
    } else if (!estavaPago) {
      tr.classList.remove('linha-analise');
      tr.setAttribute('data-statuspix', 'pendente');
      tr.setAttribute('data-obspix', '');
    }
  }

  tr.setAttribute('data-dirty', '1');
  tr.setAttribute('data-pixacao', '1');

  if (selectModo1) alterarModoPagamento(selectModo1, 1);
  if (selectModo2) alterarModoPagamento(selectModo2, 2);
  calcularTotais();
  renderizarAbaComprovantes();

  const salvou = await salvarEstadoImediato();
  if (!salvou) {
    // Reverte alterações na tela e remove da fila de exclusão do Storage
    adicionadosNaFila.forEach(p => arquivosComprovantesPendentesRemocao.delete(p));
    tr.setAttribute('data-url1', snapshot.url1);
    tr.setAttribute('data-url2', snapshot.url2);
    tr.setAttribute('data-nomepix1', snapshot.nomePix1);
    tr.setAttribute('data-nomepix2', snapshot.nomePix2);
    tr.setAttribute('data-enviadoem', snapshot.enviadoEm);
    tr.setAttribute('data-statuspix', snapshot.statusPix);
    tr.setAttribute('data-obspix', snapshot.obsPix);
    tr.setAttribute('data-dirty', snapshot.dirty);
    tr.setAttribute('data-pixacao', snapshot.pixAcao);
    tr.className = snapshot.className;
    if (checkPago) checkPago.checked = snapshot.pago;
    if (statusTexto) {
      statusTexto.textContent = snapshot.pago ? 'Pago' : 'Pendente';
      statusTexto.className = 'status-texto ' + (snapshot.pago ? 'status-pago' : 'status-pendente');
    }
    if (selectModo1) { selectModo1.value = snapshot.modo1; alterarModoPagamento(selectModo1, 1); }
    if (selectModo2) { selectModo2.value = snapshot.modo2; alterarModoPagamento(selectModo2, 2); }
    if (dateInput) dateInput.value = snapshot.dataPagto;
    if (inputV1) inputV1.value = snapshot.valor1;
    if (inputV2) inputV2.value = snapshot.valor2;
    if (inputTotal) inputTotal.value = snapshot.valorTotal;
    tr.setAttribute('data-acrescimopix', snapshot.acrescimoPix);
    atualizarBadgeAcrescimoPixLinha(tr, parseFloat(snapshot.acrescimoPix) || 0, snapshot.pago);
    calcularTotais();
    renderizarAbaComprovantes();
    mostrarToast('Erro ao atualizar o banco de dados. O arquivo foi mantido intacto no Storage.', 'error', 5500);
    return;
  }

  const faltouApagarStorage = arquivosParaApagar.some(p => arquivosComprovantesPendentesRemocao.has(p));
  if (faltouApagarStorage) {
    mostrarToast('⚠️ Vínculo removido da tabela, mas houve erro ao apagar o arquivo no Storage. Você pode removê-lo no painel do Supabase (Storage → comprovantes).', 'warning', 6500);
  } else if (voltarPendente) {
    mostrarToast(`✅ Comprovante excluído do Storage e ${desc} voltou para "Pendente"!`);
  } else {
    mostrarToast(`✅ Comprovante excluído do Storage e removido de ${desc}!`);
  }
}

// =====================================================================
// SALVAMENTO NO SUPABASE
// =====================================================================

async function salvarEstado() {
  if (!supabaseClient || !perfilAtual || perfilAtual.role !== 'admin') return false;

  if (salvandoEstadoAgora) {
    reexecutarSalvarAposAtual = true;
    return false;
  }

  salvandoEstadoAgora = true;
  const chave = ObterChaveAtual();
  setStatusSync('sync-saving', '⏳ Salvando na nuvem...');

  const linhasUnidadesDom = Array.from(document.querySelectorAll('#tabelaCorpoUnidades tr'));
  const aptsVistos = new Set();
  const registrosUnidades = [];
  let unidadeDuplicada = null;

  linhasUnidadesDom.forEach(linha => {
    const inputsTexto = linha.querySelectorAll('input[type="text"]');
    const apt = inputsTexto[0] ? inputsTexto[0].value.trim() : '';
    const morador = inputsTexto[1] ? inputsTexto[1].value.trim() : '';
    const inscricaoIptu = linha.querySelector('.inscricao-iptu')?.value.trim() || '';

    const valorAluguel = parseFloat(linha.querySelector('.valor-aluguel')?.value) || 0;
    const valorCondominio = parseFloat(linha.querySelector('.valor-condominio')?.value) || 0;
    const valorMulta = parseFloat(linha.querySelector('.valor-multa')?.value) || 0;
    const valorTotal = parseFloat(linha.querySelector('.valor-total')?.value) || (valorAluguel + valorCondominio + valorMulta);
    const valor1 = parseFloat(linha.querySelector('.valor-1')?.value) || 0;
    const modo1 = linha.querySelector('.modo-1')?.value || '';
    const valor2 = parseFloat(linha.querySelector('.valor-2')?.value) || 0;
    const modo2 = linha.querySelector('.modo-2')?.value || '';
    const dataPagto = linha.querySelector('input[type="date"]')?.value || '';

    const pago = linha.querySelector('.check-pago')?.checked || false;
    const impresso = linha.querySelector('.check-impresso')?.checked || false;
    const nomePix1 = linha.getAttribute('data-nomepix1') || '';
    const nomePix2 = linha.getAttribute('data-nomepix2') || '';
    const url1 = linha.getAttribute('data-url1') || '';
    const url2 = linha.getAttribute('data-url2') || '';
    const statusPix = pago ? 'aprovado' : (linha.getAttribute('data-statuspix') || 'pendente');
    const obsPix = linha.getAttribute('data-obspix') || '';
    const enviadoEm = linha.getAttribute('data-enviadoem') || null;
    const atualizadoEmLocal = linha.getAttribute('data-atualizadoem') || '';
    const rowId = linha.getAttribute('data-id') || '';
    const dirty = linha.getAttribute('data-dirty') === '1' || !rowId;
    const pixAcao = linha.getAttribute('data-pixacao') === '1';

    if (apt || morador || valorTotal || valorAluguel || valorCondominio || valor1 || valor2) {
      const aptEfetivo = apt || 'Sem_Nome';
      const aptNorm = aptEfetivo.toLowerCase();
      if (aptsVistos.has(aptNorm)) {
        unidadeDuplicada = aptEfetivo;
      }
      aptsVistos.add(aptNorm);

      const multaAtrasoLinha = parseFloat(linha.getAttribute('data-multaatraso')) || 0;
      const pctAtrasoLinha = parseFloat(linha.getAttribute('data-pctmultaatraso')) || 0;
      const diasAtrasoLinha = parseInt(linha.getAttribute('data-diasatraso'), 10) || 0;
      const isentarLinha = linha.getAttribute('data-isentarmulta') === '1';
      const acrescimoPixLinha = Math.round((parseFloat(linha.getAttribute('data-acrescimopix')) || 0) * 100) / 100;

      const payloadUnidade = {
        chave_mes: chave,
        apt: aptEfetivo,
        morador,
        inscricao_iptu: inscricaoIptu,
        valor_aluguel: valorAluguel,
        valor_condominio: valorCondominio,
        valor_multa: valorMulta,
        valor: schemaMultaAtrasoDisponivel
          ? valorTotal
          : ((valorAluguel + valorCondominio) > 0 ? (valorAluguel + valorCondominio + valorMulta) : valorTotal),
        valor1,
        modo1,
        valor2,
        modo2,
        data_pagto: dataPagto,
        pago,
        impresso,
        nome_pix1: nomePix1,
        nome_pix2: nomePix2,
        comprovante_url1: url1,
        comprovante_url2: url2,
        status_pix: statusPix,
        obs_pix: obsPix
      };
      if (schemaMultaAtrasoDisponivel) {
        payloadUnidade.multa_atraso = multaAtrasoLinha;
        payloadUnidade.pct_multa_atraso = pctAtrasoLinha;
        payloadUnidade.dias_atraso = diasAtrasoLinha;
        payloadUnidade.isentar_multa_atraso = isentarLinha;
      }
      if (schemaEnviadoEmDisponivel) {
        payloadUnidade.enviado_em = enviadoEm || null;
      }
      if (schemaAcrescimoPixUnidadeDisponivel) {
        payloadUnidade.acrescimo_pix = acrescimoPixLinha;
      }

      registrosUnidades.push({ linha, rowId, dirty, pixAcao, atualizadoEmLocal, payload: payloadUnidade });
    }
  });

  if (unidadeDuplicada) {
    salvandoEstadoAgora = false;
    setStatusSync('sync-err', `⚠️ Unidade duplicada: "${unidadeDuplicada}"`);
    mostrarToast(`Não foi possível salvar: existe mais de uma linha com a unidade "${unidadeDuplicada}". Corrija o nome para evitar perda de dados.`, 'error', 6500);
    return false;
  }

  const registrosGastos = [];
  document.querySelectorAll('#tabelaCorpoGastos tr').forEach(linha => {
    const nome = linha.querySelector('input[type="text"]')?.value.trim() || '';
    const valor = parseFloat(linha.querySelector('.gasto-valor')?.value) || 0;
    const rowId = linha.getAttribute('data-id') || '';
    const dirty = linha.getAttribute('data-dirty') === '1' || !rowId;
    if (nome || valor) {
      registrosGastos.push({ linha, rowId, dirty, payload: { chave_mes: chave, nome, valor } });
    }
  });

  const registrosContas = [];
  document.querySelectorAll('#tabelaCorpoContas tr').forEach(linha => {
    const nome = linha.querySelector('input[type="text"]')?.value.trim() || '';
    const valor = parseFloat(linha.querySelector('.conta-valor')?.value) || 0;
    const dataVencimento = linha.querySelector('input[type="date"]')?.value || '';
    const pago = linha.querySelector('.check-conta-pago')?.checked || false;
    const rowId = linha.getAttribute('data-id') || '';
    const dirty = linha.getAttribute('data-dirty') === '1' || !rowId;
    if (nome || dataVencimento || valor) {
      registrosContas.push({ linha, rowId, dirty, payload: { chave_mes: chave, nome, valor, data_vencimento: dataVencimento, pago } });
    }
  });

  const chavePix = document.getElementById('chavePixGlobal')?.value.trim() || '';
  const beneficiarioPix = document.getElementById('beneficiarioPixGlobal')?.value.trim() || '';
  const cpfDono = formatarCpfBR(document.getElementById('cpfDonoGlobal')?.value.trim() || '');
  const locadorNome = document.getElementById('locadorNomeGlobal')?.value.trim() || '';
  const locadorCpf = formatarCpfBR(document.getElementById('locadorCpfGlobal')?.value.trim() || '');
  const whatsappNome = document.getElementById('whatsappNomeGlobal')?.value.trim() || '';
  const whatsappNumero = limparNumeroTelefone(document.getElementById('whatsappNumeroGlobal')?.value.trim() || '');
  const acrescTipoForm = String(document.getElementById('acrescimoPixTipoGlobal')?.value || acrescimoPixTipoGlobal || 'fixo').toLowerCase() === 'percentual'
    ? 'percentual'
    : 'fixo';
  const acrescValorInputEl = document.getElementById('acrescimoPixValorGlobal');
  const acrescValorForm = acrescValorInputEl
    ? Math.round(Math.max(parseFloat(acrescValorInputEl.value) || 0, 0) * 100) / 100
    : acrescimoPixValorGlobal;
  const alterouAcrescimoPix = (acrescTipoForm !== acrescimoPixTipoGlobal) ||
    (Math.abs(acrescValorForm - acrescimoPixValorGlobal) >= 0.001);

  let houveConflitoMorador = false;
  let alterouUnidades = false;

  try {
    // 1. Exclusões explícitas (verificando erro antes de prosseguir!)
    if (idsUnidadesExcluidas.size > 0) {
      const arrIdsU = Array.from(idsUnidadesExcluidas);
      const { error: delErrU } = await supabaseClient.from('unidades_mensais').delete().in('id', arrIdsU);
      if (delErrU) throw delErrU;
      idsUnidadesExcluidas.clear();
      alterouUnidades = true;
    }
    if (idsGastosExcluidos.size > 0) {
      const arrIdsG = Array.from(idsGastosExcluidos);
      const { error: delErrG } = await supabaseClient.from('gastos_mensais').delete().in('id', arrIdsG);
      if (delErrG) throw delErrG;
      idsGastosExcluidos.clear();
    }
    if (idsContasExcluidos.size > 0) {
      const arrIdsC = Array.from(idsContasExcluidos);
      const { error: delErrC } = await supabaseClient.from('contas_mensais').delete().in('id', arrIdsC);
      if (delErrC) throw delErrC;
      idsContasExcluidos.clear();
    }

    // 2. Unidades: só envia linhas novas ou modificadas, preservando IDs e uploads paralelos de moradores!
    const unidadesParaAtualizar = registrosUnidades.filter(r => r.rowId && r.dirty);
    const unidadesNovas = registrosUnidades.filter(r => !r.rowId);

    if (unidadesParaAtualizar.length > 0) {
      const idsCheck = unidadesParaAtualizar.map(r => r.rowId);
      const { data: atuaisBanco, error: errFetchAtual } = await supabaseClient
        .from('unidades_mensais')
        .select('*')
        .in('id', idsCheck);
      if (errFetchAtual) throw errFetchAtual;
      const mapaBanco = new Map((atuaisBanco || []).map(row => [String(row.id), row]));

      for (const rec of unidadesParaAtualizar) {
        const atual = mapaBanco.get(String(rec.rowId));
        if (atual && !rec.pixAcao) {
          const tsBanco = atual.atualizado_em ? Date.parse(atual.atualizado_em) : 0;
          const tsLocal = rec.atualizadoEmLocal ? Date.parse(rec.atualizadoEmLocal) : 0;
          if (atual.status_pix === 'em_analise' && tsBanco > tsLocal) {
            // Morador enviou comprovante em paralelo enquanto o admin editava outra coluna:
            // preserva os dados de pagamento do morador para não perder o comprovante!
            rec.payload.valor1 = atual.valor1;
            rec.payload.modo1 = atual.modo1;
            rec.payload.valor2 = atual.valor2;
            rec.payload.modo2 = atual.modo2;
            rec.payload.data_pagto = atual.data_pagto;
            rec.payload.comprovante_url1 = atual.comprovante_url1;
            rec.payload.comprovante_url2 = atual.comprovante_url2;
            rec.payload.nome_pix1 = atual.nome_pix1;
            rec.payload.nome_pix2 = atual.nome_pix2;
            rec.payload.status_pix = atual.status_pix;
            if (schemaEnviadoEmDisponivel && atual.enviado_em) {
              rec.payload.enviado_em = atual.enviado_em;
            }
            if (schemaAcrescimoPixUnidadeDisponivel && atual.acrescimo_pix !== undefined) {
              rec.payload.acrescimo_pix = atual.acrescimo_pix;
            }
            houveConflitoMorador = true;
          }
        }

        if (atual) {
          const { data: updated, error: errUpd } = await supabaseClient
            .from('unidades_mensais')
            .update(rec.payload)
            .eq('id', rec.rowId)
            .select('*')
            .single();
          if (errUpd) throw errUpd;
          if (updated) {
            rec.linha.setAttribute('data-atualizadoem', updated.atualizado_em || '');
            rec.linha.setAttribute('data-enviadoem', updated.enviado_em || '');
          }
        } else {
          // Linha foi removida externamente; recria com upsert seguro por (chave_mes, apt)
          const { data: reinserted, error: errRe } = await supabaseClient
            .from('unidades_mensais')
            .upsert(rec.payload, { onConflict: 'chave_mes,apt' })
            .select('*')
            .single();
          if (errRe) throw errRe;
          if (reinserted) {
            rec.linha.setAttribute('data-id', String(reinserted.id));
            rec.linha.setAttribute('data-atualizadoem', reinserted.atualizado_em || '');
            rec.linha.setAttribute('data-enviadoem', reinserted.enviado_em || '');
          }
        }
        rec.linha.setAttribute('data-dirty', '0');
        rec.linha.setAttribute('data-pixacao', '0');
        alterouUnidades = true;
      }
    }

    if (unidadesNovas.length > 0) {
      const { data: insertedRows, error: errInsU } = await supabaseClient
        .from('unidades_mensais')
        .upsert(unidadesNovas.map(r => r.payload), { onConflict: 'chave_mes,apt' })
        .select('*');
      if (errInsU) throw errInsU;
      const mapaIns = new Map((insertedRows || []).map(row => [String(row.apt || '').trim().toLowerCase(), row]));
      unidadesNovas.forEach(rec => {
        const salvo = mapaIns.get(String(rec.payload.apt || '').trim().toLowerCase());
        if (salvo) {
          rec.linha.setAttribute('data-id', String(salvo.id));
          rec.linha.setAttribute('data-atualizadoem', salvo.atualizado_em || '');
          rec.linha.setAttribute('data-enviadoem', salvo.enviado_em || '');
        }
        rec.linha.setAttribute('data-dirty', '0');
        rec.linha.setAttribute('data-pixacao', '0');
      });
      alterouUnidades = true;
    }

    // Sincroniza Nº de Inscrição IPTU da unidade com o perfil do morador cadastrado
    for (const rec of registrosUnidades) {
      const u = rec.payload;
      if (u.apt && u.apt !== 'Sem_Nome' && rec.dirty) {
        const perf = buscarPerfilMoradorPorApt(u.apt);
        if (perf && (perf.inscricao_iptu || '') !== u.inscricao_iptu) {
          const { error: errPerfIptu } = await supabaseClient
            .from('perfis')
            .update({ inscricao_iptu: u.inscricao_iptu })
            .eq('id', perf.id);
          if (errPerfIptu) throw errPerfIptu;
          perf.inscricao_iptu = u.inscricao_iptu;
        }
      }
    }

    // 3. Gastos: update / insert incremental por id
    const gastosUpd = registrosGastos.filter(r => r.rowId && r.dirty);
    const gastosIns = registrosGastos.filter(r => !r.rowId);
    for (const rec of gastosUpd) {
      const { error: errGUpd } = await supabaseClient.from('gastos_mensais').update(rec.payload).eq('id', rec.rowId);
      if (errGUpd) throw errGUpd;
      rec.linha.setAttribute('data-dirty', '0');
    }
    if (gastosIns.length > 0) {
      const { data: gSalvos, error: errGIns } = await supabaseClient
        .from('gastos_mensais')
        .insert(gastosIns.map(r => r.payload))
        .select('*');
      if (errGIns) throw errGIns;
      gastosIns.forEach((rec, i) => {
        if (gSalvos && gSalvos[i]) rec.linha.setAttribute('data-id', String(gSalvos[i].id));
        rec.linha.setAttribute('data-dirty', '0');
      });
    }

    // 4. Contas: update / insert incremental por id
    const contasUpd = registrosContas.filter(r => r.rowId && r.dirty);
    const contasIns = registrosContas.filter(r => !r.rowId);
    for (const rec of contasUpd) {
      const { error: errCUpd } = await supabaseClient.from('contas_mensais').update(rec.payload).eq('id', rec.rowId);
      if (errCUpd) throw errCUpd;
      rec.linha.setAttribute('data-dirty', '0');
    }
    if (contasIns.length > 0) {
      const { data: cSalvas, error: errCIns } = await supabaseClient
        .from('contas_mensais')
        .insert(contasIns.map(r => r.payload))
        .select('*');
      if (errCIns) throw errCIns;
      contasIns.forEach((rec, i) => {
        if (cSalvas && cSalvas[i]) rec.linha.setAttribute('data-id', String(cSalvas[i].id));
        rec.linha.setAttribute('data-dirty', '0');
      });
    }

    // 5. Configurações globais e mensais (Pix, IPTU, Locador/Recibo, WhatsApp, Vencimento)
    chavePixAtualGlobal = chavePix;
    beneficiarioPixAtualGlobal = beneficiarioPix;
    locadorNomeAtualGlobal = locadorNome;
    locadorCpfAtualGlobal = locadorCpf;
    whatsappNomeAtualGlobal = whatsappNome || 'Administração';
    whatsappNumeroAtualGlobal = whatsappNumero;
    configReciboAtual = {
      locador: locadorNomeAtualGlobal || 'Administração',
      cpf: locadorCpfAtualGlobal,
      beneficiarioPix: beneficiarioPixAtualGlobal
    };

    const cfgRowMes = { chave_mes: chave, chave_pix: chavePix, beneficiario_pix: beneficiarioPix, cpf_dono: cpfDono };
    const cfgRowGlobal = { chave_mes: 'global', chave_pix: chavePix, beneficiario_pix: beneficiarioPix, cpf_dono: cpfDono };
    if (schemaConfigContatoDisponivel) {
      cfgRowMes.locador_nome = locadorNome;
      cfgRowMes.locador_cpf = locadorCpf;
      cfgRowMes.whatsapp_nome = whatsappNome;
      cfgRowMes.whatsapp_numero = whatsappNumero;
      cfgRowGlobal.locador_nome = locadorNome;
      cfgRowGlobal.locador_cpf = locadorCpf;
      cfgRowGlobal.whatsapp_nome = whatsappNome;
      cfgRowGlobal.whatsapp_numero = whatsappNumero;
    }
    if (schemaConfigVencimentoDisponivel) {
      cfgRowMes.dia_vencimento = configVencimentoAtual.diaVencimento;
      cfgRowMes.dia_inicio_aviso = configVencimentoAtual.diaInicioAviso;
      cfgRowGlobal.dia_vencimento = configVencimentoAtual.diaVencimento;
      cfgRowGlobal.dia_inicio_aviso = configVencimentoAtual.diaInicioAviso;
    }
    if (schemaVigenciaMultaDisponivel) {
      cfgRowMes.inicio_multa_ano = configVencimentoAtual.inicioMultaAno;
      cfgRowMes.inicio_multa_mes = configVencimentoAtual.inicioMultaMes;
      cfgRowGlobal.inicio_multa_ano = configVencimentoAtual.inicioMultaAno;
      cfgRowGlobal.inicio_multa_mes = configVencimentoAtual.inicioMultaMes;
    }
    acrescimoPixTipoGlobal = acrescTipoForm;
    acrescimoPixValorGlobal = acrescValorForm;
    try {
      localStorage.setItem(CHAVE_LOCAL_ACRESCIMO_PIX, JSON.stringify({
        tipo: acrescimoPixTipoGlobal,
        valor: acrescimoPixValorGlobal
      }));
    } catch (e) {}
    if (schemaAcrescimoPixConfigDisponivel) {
      cfgRowMes.acrescimo_pix_tipo = acrescimoPixTipoGlobal;
      cfgRowMes.acrescimo_pix_valor = acrescimoPixValorGlobal;
      cfgRowGlobal.acrescimo_pix_tipo = acrescimoPixTipoGlobal;
      cfgRowGlobal.acrescimo_pix_valor = acrescimoPixValorGlobal;
    }

    const { error: errCfg } = await supabaseClient.from('config_mensal').upsert([cfgRowMes, cfgRowGlobal]);
    if (errCfg) throw errCfg;
    atualizarPreviewAcrescimoPixAdmin();

    // 6. Só agora remove comprovantes substituídos/excluídos do Storage (zero perda em caso de erro no DB)
    if (arquivosComprovantesPendentesRemocao.size > 0) {
      const listaRemover = Array.from(arquivosComprovantesPendentesRemocao);
      const { error: errStor } = await supabaseClient.storage.from('comprovantes').remove(listaRemover);
      if (errStor) {
        console.warn('Aviso ao limpar arquivos no Storage:', errStor.message);
      } else {
        arquivosComprovantesPendentesRemocao.clear();
      }
    }

    if (schemaMultaAtrasoDisponivel && (alterouUnidades || alterouAcrescimoPix)) {
      await sincronizarMultasAtrasoNoBanco(alterouAcrescimoPix ? null : chave);
    }

    temAlteracoesPendentesSalvar = false;
    setStatusSync('sync-ok', '☁️ Salvo na nuvem (' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + ')');

    if (houveConflitoMorador) {
      mostrarToast('ℹ️ Um morador enviou comprovante Pix enquanto você editava. O comprovante dele foi preservado — clique em Atualizar para ver os dados novos.', 'info', 6000);
    }

    // Atualiza cache da aba Cobranças caso unidades tenham mudado (evita IDs desatualizados)
    if (alterouUnidades) {
      carregarCobrancasAdmin();
    }
    return true;
  } catch (err) {
    console.error(err);
    temAlteracoesPendentesSalvar = true;
    setStatusSync('sync-err', '⚠️ Erro ao salvar: ' + err.message);
    mostrarToast('Erro ao salvar alterações na nuvem: ' + err.message, 'error', 6000);
    return false;
  } finally {
    salvandoEstadoAgora = false;
    if (reexecutarSalvarAposAtual) {
      reexecutarSalvarAposAtual = false;
      salvarEstado();
    }
  }
}

// =====================================================================
// ABA 5: OBSERVAÇÕES, MULTAS, ADVERTÊNCIAS E CAMPOS PERSONALIZADOS
// =====================================================================

function normalizarTextoSimples(txt) {
  return (txt || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function isTipoMulta(tipo) {
  return normalizarTextoSimples(tipo) === 'multa';
}

function isTipoRestritoIndividual(tipo) {
  const norm = normalizarTextoSimples(tipo);
  return norm === 'multa' || norm === 'advertencia';
}

function inicializarSelectsOcorrenciaMesAno() {
  const selectAno = document.getElementById('ocorrAnoSelect');
  const selectMes = document.getElementById('ocorrMesSelect');
  if (!selectAno || !selectMes) return;

  if (selectAno.options.length === 0) {
    for (let ano = 2024; ano <= 2035; ano++) {
      const opt = document.createElement('option');
      opt.value = ano;
      opt.textContent = ano;
      selectAno.appendChild(opt);
    }
  }

  if (selectMes.options.length === 0) {
    nomesMeses.forEach((nome, idx) => {
      const opt = document.createElement('option');
      opt.value = idx;
      opt.textContent = nome;
      selectMes.appendChild(opt);
    });
  }
}

function sincronizarMesCobrancaOcorrencia() {
  inicializarSelectsOcorrenciaMesAno();
  const dataVal = document.getElementById('ocorrData')?.value;
  const selectAno = document.getElementById('ocorrAnoSelect');
  const selectMes = document.getElementById('ocorrMesSelect');
  if (!selectAno || !selectMes) return;

  if (dataVal && dataVal.includes('-')) {
    const partes = dataVal.split('-');
    if (partes.length === 3) {
      selectAno.value = String(parseInt(partes[0], 10));
      selectMes.value = String(parseInt(partes[1], 10) - 1);
      return;
    }
  }

  selectAno.value = document.getElementById('anoSelect')?.value || String(new Date().getFullYear());
  selectMes.value = document.getElementById('mesSelect')?.value || String(new Date().getMonth());
}

function formatarChaveMesLegivel(chaveMes) {
  if (!chaveMes || !chaveMes.includes('_')) return '-';
  const [ano, mesIdx] = chaveMes.split('_');
  const nome = nomesMeses[parseInt(mesIdx, 10)] || mesIdx;
  return `${nome}/${ano}`;
}

function chaveMesParaNumero(chaveMes) {
  if (!chaveMes || !chaveMes.includes('_')) return -1;
  const [ano, mes] = chaveMes.split('_').map(Number);
  if (isNaN(ano) || isNaN(mes)) return -1;
  return ano * 12 + mes;
}

function obterTiposOcorrenciaDisponiveis() {
  const padroes = ['Observação', 'Multa', 'Advertência'];
  const salvos = JSON.parse(localStorage.getItem('tipos_ocorrencia_custom')) || [];
  const doBanco = (listaOcorrenciasCache || []).map(o => o.tipo).filter(Boolean);
  const todos = [...padroes, ...salvos, ...doBanco];
  return Array.from(new Set(todos));
}

function atualizarSelectTiposOcorrencia(tipoSelecionar = null) {
  const select = document.getElementById('ocorrTipoSelect');
  const filtro = document.getElementById('filtroOcorrTipo');
  if (!select) return;

  const tipos = obterTiposOcorrenciaDisponiveis();
  const valorAtual = tipoSelecionar || select.value || 'Observação';

  select.innerHTML = '';
  tipos.forEach(t => {
    const opt = document.createElement('option');
    opt.value = t;
    opt.textContent = t;
    if (t === valorAtual) opt.selected = true;
    select.appendChild(opt);
  });

  if (filtro) {
    const filtroAtual = filtro.value;
    filtro.innerHTML = '<option value="">Todos os Tipos</option>';
    tipos.forEach(t => {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = t;
      if (t === filtroAtual) opt.selected = true;
      filtro.appendChild(opt);
    });
  }

  sincronizarRegrasOcorrencia('tipo');
}

function criarNovoTipoOcorrencia() {
  const novo = prompt('Digite o nome do novo campo / categoria (ex: Taxa Extra, Notificação, Acordo, Reparo):');
  if (!novo || !novo.trim()) return;
  const limpo = novo.trim();
  const salvos = JSON.parse(localStorage.getItem('tipos_ocorrencia_custom')) || [];
  if (!salvos.includes(limpo)) {
    salvos.push(limpo);
    localStorage.setItem('tipos_ocorrencia_custom', JSON.stringify(salvos));
  }
  atualizarSelectTiposOcorrencia(limpo);
}

function atualizarSelectUnidadesOcorrencia() {
  const select = document.getElementById('ocorrAptSelect');
  const filtro = document.getElementById('filtroOcorrUnidade');
  if (!select) return;

  // Apenas usuários cadastrados (que concluíram e-mail e senha na tabela perfis)
  const moradoresCadastrados = (listaPerfisCache || []).filter(p => p.role === 'morador' && p.apt);

  const valorAnterior = select.value;
  select.innerHTML = '<option value="TODOS">📢 TODAS AS UNIDADES (Aviso Geral)</option>';

  if (moradoresCadastrados.length === 0) {
    const optVazio = document.createElement('option');
    optVazio.value = '';
    optVazio.disabled = true;
    optVazio.textContent = '(Nenhum morador concluiu o cadastro com e-mail e senha ainda)';
    select.appendChild(optVazio);
  } else {
    moradoresCadastrados.forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.apt;
      const nomeExib = p.morador ? `${p.apt} — ${p.morador}` : p.apt;
      const telExib = p.celular ? ` • 📱 ${formatarTelefoneBR(p.celular)}` : '';
      opt.textContent = `${nomeExib} (${p.usuario})${telExib}`;
      if (p.apt === valorAnterior) opt.selected = true;
      select.appendChild(opt);
    });
  }

  if (filtro) {
    const filtroAnterior = filtro.value;
    filtro.innerHTML = '<option value="">Todas as Unidades</option><option value="TODOS">Aviso Geral (Todas)</option>';
    const unidadesFiltro = new Map();
    moradoresCadastrados.forEach(p => unidadesFiltro.set(p.apt, p.morador || ''));
    (listaOcorrenciasCache || []).forEach(o => {
      if (o.apt && o.apt !== 'TODOS' && !unidadesFiltro.has(o.apt)) {
        unidadesFiltro.set(o.apt, o.morador || '');
      }
    });
    unidadesFiltro.forEach((morador, apt) => {
      const opt = document.createElement('option');
      opt.value = apt;
      opt.textContent = morador ? `${apt} — ${morador}` : apt;
      if (apt === filtroAnterior) opt.selected = true;
      filtro.appendChild(opt);
    });
  }

  sincronizarRegrasOcorrencia('apt');
}

function sincronizarRegrasOcorrencia(origem = 'apt') {
  const selectApt = document.getElementById('ocorrAptSelect');
  const selectTipo = document.getElementById('ocorrTipoSelect');
  const avisoBox = document.getElementById('avisoRegraOcorrencia');
  if (!selectApt || !selectTipo) return;

  const optTodos = selectApt.querySelector('option[value="TODOS"]');
  const tipoAtual = selectTipo.value;
  const restrito = isTipoRestritoIndividual(tipoAtual);

  if (origem === 'tipo' && restrito) {
    // Multa e Advertência não podem ir para TODAS AS UNIDADES
    if (optTodos) optTodos.disabled = true;
    if (selectApt.value === 'TODOS') {
      const primeiraUnidadeValida = Array.from(selectApt.options).find(o => o.value && o.value !== 'TODOS' && !o.disabled);
      selectApt.value = primeiraUnidadeValida ? primeiraUnidadeValida.value : '';
    }
  } else if (origem === 'apt' && selectApt.value === 'TODOS') {
    // Se escolheu TODAS AS UNIDADES, volta o tipo para Observação caso estivesse em Multa/Advertência
    if (restrito) {
      selectTipo.value = 'Observação';
    }
  }

  const ehTodosAgora = selectApt.value === 'TODOS';
  const ehRestritoAgora = isTipoRestritoIndividual(selectTipo.value);

  if (optTodos) {
    optTodos.disabled = ehRestritoAgora;
  }

  Array.from(selectTipo.options).forEach(opt => {
    if (isTipoRestritoIndividual(opt.value)) {
      opt.disabled = ehTodosAgora;
    } else {
      opt.disabled = false;
    }
  });

  const ehMultaAgora = isTipoMulta(selectTipo.value);
  const checkSomar = document.getElementById('ocorrSomarMes');
  const textoSomar = document.getElementById('textoOcorrSomarMes');

  if (checkSomar) {
    if (ehMultaAgora) {
      checkSomar.checked = true;
      checkSomar.disabled = true;
      if (textoSomar) {
        textoSomar.innerHTML = '<strong>Automático para Multa:</strong> O valor da multa será somado automaticamente ao Total a Pagar da unidade no mês de cobrança.';
      }
    } else {
      checkSomar.disabled = false;
      if (textoSomar) {
        textoSomar.textContent = 'Somar este valor ao total a pagar da unidade no mês de cobrança';
      }
    }
  }

  if (avisoBox) {
    if (ehMultaAgora) {
      avisoBox.className = 'alert-box alert-error';
      avisoBox.innerHTML = '🔒💰 <strong>Multa Individual + Soma Automática:</strong> Aparece <strong>somente para o morador selecionado e para o administrador</strong>, e o valor é <strong>adicionado automaticamente ao Total a Pagar</strong> do mês de cobrança.';
    } else if (ehRestritoAgora) {
      avisoBox.className = 'alert-box alert-error';
      avisoBox.innerHTML = '🔒 <strong>Privacidade Garantida:</strong> <strong>Multa</strong> e <strong>Advertência</strong> são individuais e aparecem <strong>somente para o morador selecionado e para o administrador</strong>.';
    } else if (ehTodosAgora) {
      avisoBox.className = 'alert-box alert-warning';
      avisoBox.innerHTML = '📢 <strong>Aviso Geral:</strong> Será exibido para todos os moradores cadastrados (Multa e Advertência ficam bloqueadas neste modo).';
    } else {
      avisoBox.className = 'alert-box alert-warning';
      avisoBox.innerHTML = '👤 <strong>Registro Individual:</strong> Será exibido apenas no portal do morador cadastrado selecionado e no painel do administrador.';
    }
  }
}

async function carregarOcorrenciasAdmin() {
  const { data, error } = await supabaseClient
    .from('ocorrencias_unidades')
    .select('*')
    .order('criado_em', { ascending: false });

  if (!error) {
    listaOcorrenciasCache = data || [];
  }
  atualizarSelectTiposOcorrencia();
  atualizarSelectUnidadesOcorrencia();
  renderizarTabelaOcorrencias();
}

async function salvarNovaOcorrencia(event) {
  event.preventDefault();
  const apt = document.getElementById('ocorrAptSelect').value;
  const tipo = document.getElementById('ocorrTipoSelect').value;
  const titulo = document.getElementById('ocorrTitulo').value.trim();
  const valor = parseFloat(document.getElementById('ocorrValor').value) || 0;
  const dataRegistro = document.getElementById('ocorrData').value;
  const descricao = document.getElementById('ocorrDescricao').value.trim();
  const somarMes = document.getElementById('ocorrSomarMes').checked;
  const btn = document.getElementById('btnSalvarOcorrencia');

  if (!apt) {
    mostrarToast('Selecione um morador cadastrado (que já criou e-mail e senha) ou "Todas as Unidades" para aviso geral.');
    return;
  }

  if (apt === 'TODOS' && isTipoRestritoIndividual(tipo)) {
    mostrarToast('Multa e Advertência são restritas e não podem ser enviadas para Todas as Unidades. Selecione o morador específico.');
    return;
  }

  // Descobre o nome do morador cadastrado correspondente
  let morador = '';
  if (apt === 'TODOS') {
    morador = 'Todos os Condôminos';
  } else {
    const perfilMorador = (listaPerfisCache || []).find(
      p => p.role === 'morador' && p.apt.trim().toLowerCase() === apt.toLowerCase()
    );
    morador = perfilMorador?.morador || '';
    if (!morador) {
      document.querySelectorAll('#tabelaCorpoUnidades tr').forEach(tr => {
        const inputs = tr.querySelectorAll('input[type="text"]');
        if (inputs[0]?.value.trim().toLowerCase() === apt.toLowerCase()) {
          morador = inputs[1]?.value.trim() || '';
        }
      });
    }
  }

  btn.disabled = true;
  btn.textContent = '⏳ Salvando...';

  const anoCobranca = document.getElementById('ocorrAnoSelect')?.value || document.getElementById('anoSelect')?.value || String(new Date().getFullYear());
  const mesCobranca = document.getElementById('ocorrMesSelect')?.value || document.getElementById('mesSelect')?.value || String(new Date().getMonth());
  const chaveMesCobranca = `${anoCobranca}_${mesCobranca}`;
  const ehMulta = isTipoMulta(tipo);

  try {
    const { error } = await supabaseClient.from('ocorrencias_unidades').insert({
      chave_mes: chaveMesCobranca,
      apt,
      morador,
      tipo,
      titulo,
      descricao,
      valor,
      data_registro: dataRegistro,
      status: 'ativo'
    });

    if (error) throw error;

    // Se não for Multa (que já soma automaticamente via trigger do banco), mas o admin marcou somarMes
    if (!ehMulta && somarMes && valor > 0 && apt !== 'TODOS') {
      const { data: linhaAlvo } = await supabaseClient
        .from('unidades_mensais')
        .select('*')
        .eq('chave_mes', chaveMesCobranca)
        .ilike('apt', apt)
        .limit(1);

      if (linhaAlvo && linhaAlvo.length > 0) {
        const u = linhaAlvo[0];
        const novoTotal = (parseFloat(u.valor) || 0) + valor;
        const novoVal1 = (!u.pago && (parseFloat(u.valor2) || 0) === 0) ? novoTotal : u.valor1;
        await supabaseClient
          .from('unidades_mensais')
          .update({ valor: novoTotal, valor1: novoVal1 })
          .eq('id', u.id);
      }
    }

    document.getElementById('ocorrTitulo').value = '';
    document.getElementById('ocorrValor').value = '';
    document.getElementById('ocorrDescricao').value = '';
    if (!ehMulta) {
      document.getElementById('ocorrSomarMes').checked = false;
    }

    await carregarOcorrenciasAdmin();
    await carregarData();

    const perfilDest = apt === 'TODOS' ? null : buscarPerfilMoradorPorApt(apt);
    const celularDest = perfilDest?.celular || '';

    ultimaOcorrenciaRegistrada = {
      tipo,
      apt,
      morador,
      titulo,
      descricao,
      valor,
      chave_mes: chaveMesCobranca,
      data_registro: dataRegistro,
      celular: celularDest
    };

    const boxGerada = document.getElementById('boxOcorrenciaGerada');
    const txtGerada = document.getElementById('textoOcorrenciaGerada');
    const btnWpp = document.getElementById('btnEnviarOcorrenciaWhatsapp');

    const avisoSoma = (ehMulta && valor > 0)
      ? ` O valor de ${formatarMoeda(valor)} foi somado automaticamente ao Total a Pagar de ${formatarChaveMesLegivel(chaveMesCobranca)}.`
      : '';

    if (boxGerada && txtGerada && btnWpp) {
      boxGerada.style.display = 'block';
      if (apt === 'TODOS') {
        txtGerada.textContent = `✅ Aviso Geral registrado! Você pode compartilhar no WhatsApp se desejar:`;
        btnWpp.textContent = '📲 Compartilhar Aviso no WhatsApp';
      } else if (celularDest) {
        txtGerada.textContent = `✅ ${tipo} registrada para ${morador || apt}!${avisoSoma}`;
        btnWpp.textContent = `📲 Enviar no WhatsApp de ${morador || apt} (${formatarTelefoneBR(celularDest)})`;
      } else {
        txtGerada.textContent = `✅ ${tipo} registrada!${avisoSoma} (Este morador ainda não tem celular cadastrado na aba Moradores & Convites).`;
        btnWpp.textContent = '📲 Enviar no WhatsApp (Escolher Contato)';
      }
    }

    mostrarToast(`✅ ${tipo} registrada com sucesso!${avisoSoma}`);
  } catch (err) {
    mostrarToast('Erro ao salvar registro: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '➕ Registrar e Enviar ao Portal';
  }
}

function montarMensagemOcorrenciaWhatsapp(item) {
  const saudacao = item.apt === 'TODOS'
    ? 'Olá condôminos!'
    : `Olá${item.morador ? ' ' + item.morador : ''}!`;
  const refUnidade = item.apt === 'TODOS'
    ? 'Aviso Geral do Condomínio'
    : `Unidade ${item.apt}`;
  const valorNum = parseFloat(item.valor) || 0;
  const linhaValor = valorNum > 0
    ? `
💰 *Valor:* ${formatarMoeda(valorNum)} (Cobrança: ${formatarChaveMesLegivel(item.chave_mes)})`
    : '';
  const linhaDesc = item.descricao ? `
📝 *Detalhes:* ${item.descricao}` : '';

  return `${saudacao}

📢 *Notificação — ${item.tipo.toUpperCase()}* (${refUnidade})
*Assunto:* ${item.titulo}${linhaValor}${linhaDesc}

Acesse o Portal do Condomínio para visualizar e confirmar a leitura.`;
}

function enviarUltimaOcorrenciaWhatsApp() {
  if (!ultimaOcorrenciaRegistrada) return;
  const msg = montarMensagemOcorrenciaWhatsapp(ultimaOcorrenciaRegistrada);
  const url = montarLinkWhatsapp(ultimaOcorrenciaRegistrada.celular, msg);
  window.open(url, '_blank');
}

function enviarOcorrenciaTabelaWhatsApp(id) {
  const item = (listaOcorrenciasCache || []).find(o => o.id === id);
  if (!item) return;
  const perfilDest = item.apt === 'TODOS' ? null : buscarPerfilMoradorPorApt(item.apt);
  const celular = perfilDest?.celular || '';
  const msg = montarMensagemOcorrenciaWhatsapp(item);
  const url = montarLinkWhatsapp(celular, msg);
  window.open(url, '_blank');
}

function renderizarTabelaOcorrencias() {
  const tbody = document.getElementById('tabelaCorpoOcorrencias');
  if (!tbody) return;

  const filtroUnidade = document.getElementById('filtroOcorrUnidade')?.value || '';
  const filtroTipo = document.getElementById('filtroOcorrTipo')?.value || '';

  const filtrados = (listaOcorrenciasCache || []).filter(item => {
    if (filtroUnidade && item.apt !== filtroUnidade) return false;
    if (filtroTipo && item.tipo !== filtroTipo) return false;
    return true;
  });

  tbody.innerHTML = '';
  if (filtrados.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; color:#7f8c8d; padding:18px;">Nenhum registro encontrado.</td></tr>';
    return;
  }

  filtrados.forEach(item => {
    const tipoLower = (item.tipo || '').toLowerCase();
    let classeBadge = 'tipo-badge tipo-personalizado';
    if (tipoLower.includes('multa')) classeBadge = 'tipo-badge tipo-multa';
    else if (tipoLower.includes('advert')) classeBadge = 'tipo-badge tipo-advertencia';
    else if (tipoLower.includes('observ')) classeBadge = 'tipo-badge tipo-observacao';

    let statusHtml = '<span class="status-texto status-analise">🟡 Ativo / Pendente</span>';
    if (item.status === 'ciente') {
      statusHtml = '<span class="status-texto" style="color:#2980b9;">👁️ Lido pelo Morador</span>';
    } else if (item.status === 'resolvido') {
      statusHtml = '<span class="status-texto status-pago">✅ Resolvido</span>';
    }

    const tr = document.createElement('tr');
    if (item.status === 'resolvido') tr.classList.add('linha-paga');

    tr.innerHTML = `
      <td>${formatarDataBR(item.data_registro)}</td>
      <td><strong>${escapeHtml(formatarChaveMesLegivel(item.chave_mes))}</strong></td>
      <td><strong>${escapeHtml(item.apt)}</strong>${item.morador ? '<br><span style="font-size:11px;color:#666;">' + escapeHtml(item.morador) + '</span>' : ''}</td>
      <td><span class="${classeBadge}">${escapeHtml(item.tipo)}</span></td>
      <td>
        <strong>${escapeHtml(item.titulo)}</strong>
        ${item.descricao ? `<div style="font-size:12px; color:#555; margin-top:3px;">${escapeHtml(item.descricao)}</div>` : ''}
      </td>
      <td style="font-weight:bold; color:${(parseFloat(item.valor) || 0) > 0 ? '#c0392b' : '#7f8c8d'};">
        ${(parseFloat(item.valor) || 0) > 0 ? formatarMoeda(item.valor) : '-'}
      </td>
      <td>${statusHtml}</td>
      <td>
        <div class="acoes-cell">
          <button type="button" class="btn-copy" style="padding:5px 8px; font-size:11px;" title="Enviar notificação pelo WhatsApp" onclick="enviarOcorrenciaTabelaWhatsApp(${item.id})">📲 WhatsApp</button>
          ${item.status !== 'resolvido'
            ? `<button type="button" class="btn-add" style="padding:5px 8px; font-size:11px;" onclick="alterarStatusOcorrencia(${item.id}, 'resolvido')">✅ Resolver</button>`
            : `<button type="button" class="btn-warning" style="padding:5px 8px; font-size:11px;" onclick="alterarStatusOcorrencia(${item.id}, 'ativo')">↩️ Reabrir</button>`
          }
          <button type="button" class="btn-danger" style="padding:5px 8px; font-size:11px;" onclick="excluirOcorrencia(${item.id})">Excluir</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function alterarStatusOcorrencia(id, novoStatus) {
  const { error } = await supabaseClient
    .from('ocorrencias_unidades')
    .update({ status: novoStatus })
    .eq('id', id);
  if (!error) await carregarOcorrenciasAdmin();
}

async function excluirOcorrencia(id) {
  if (!confirm('Deseja excluir este registro? Se for uma multa, o valor será descontado automaticamente do Total a Pagar da unidade.')) return;
  const { error } = await supabaseClient
    .from('ocorrencias_unidades')
    .delete()
    .eq('id', id);
  if (!error) {
    await carregarOcorrenciasAdmin();
    await carregarData();
  }
}

// =====================================================================
// ABA 7: CONVITES COM LINK (ALUGUEL + CONDOMÍNIO) E USUÁRIOS
// =====================================================================

function atualizarSomaConvite() {
  const aluguel = parseFloat(document.getElementById('conviteAluguel')?.value) || 0;
  const condominio = parseFloat(document.getElementById('conviteCondominio')?.value) || 0;
  const somaEl = document.getElementById('conviteSomaPreview');
  if (somaEl) {
    somaEl.textContent = formatarMoeda(aluguel + condominio);
  }
}

async function gerarLinkConviteMorador(event) {
  event.preventDefault();
  const apt = document.getElementById('conviteApt').value.trim();
  const morador = document.getElementById('conviteMorador').value.trim();
  const celular = document.getElementById('conviteCelular').value.trim();
  const dataEntrada = document.getElementById('conviteDataEntrada')?.value || '';
  const inscricaoIptu = document.getElementById('conviteInscricaoIptu')?.value.trim() || '';
  const valorAluguel = parseFloat(document.getElementById('conviteAluguel').value) || 0;
  const valorCondominio = parseFloat(document.getElementById('conviteCondominio').value) || 0;
  const valorTotal = valorAluguel + valorCondominio;
  const lancarMesAtual = document.getElementById('conviteLancarMesAtual').checked;
  const btn = document.getElementById('btnGerarConvite');

  btn.disabled = true;
  btn.textContent = '⏳ Gerando link...';

  try {
    const token = gerarTokenAleatorio();
    const chaveMes = ObterChaveAtual();

    const diasExpRaw = parseInt(document.getElementById('conviteDiasExpiracao')?.value, 10) || 7;
    const diasExp = Math.min(Math.max(diasExpRaw, 1), 90);
    const expiraEm = new Date(Date.now() + diasExp * 86400000).toISOString();

    const payloadConvite = {
      token,
      apt,
      morador,
      celular,
      data_entrada: dataEntrada,
      inscricao_iptu: inscricaoIptu,
      valor_aluguel: valorAluguel,
      valor_condominio: valorCondominio,
      valor_total: valorTotal,
      chave_mes_inicial: chaveMes,
      usado: false
    };
    if (schemaConviteExpiraDisponivel) {
      payloadConvite.expira_em = expiraEm;
    }

    let { error } = await supabaseClient.from('convites_cadastro').insert(payloadConvite);
    if (error && String(error.message || '').toLowerCase().includes('expira_em')) {
      schemaConviteExpiraDisponivel = false;
      delete payloadConvite.expira_em;
      ({ error } = await supabaseClient.from('convites_cadastro').insert(payloadConvite));
    }

    if (error) throw error;

    // Se marcado, já lança ou atualiza a unidade na tabela do mês atual
    if (lancarMesAtual) {
      let encontrouNaTabela = false;
      document.querySelectorAll('#tabelaCorpoUnidades tr').forEach(tr => {
        const inputs = tr.querySelectorAll('input[type="text"]');
        if (inputs[0]?.value.trim().toLowerCase() === apt.toLowerCase()) {
          if (morador) inputs[1].value = morador;
          const inpIptu = tr.querySelector('.inscricao-iptu');
          if (inpIptu && inscricaoIptu) inpIptu.value = inscricaoIptu;
          tr.querySelector('.valor-aluguel').value = valorAluguel.toFixed(2);
          tr.querySelector('.valor-condominio').value = valorCondominio.toFixed(2);
          tr.querySelector('.valor-total').value = valorTotal.toFixed(2);
          const v1 = tr.querySelector('.valor-1');
          if (v1 && !tr.querySelector('.check-pago').checked) {
            v1.value = valorTotal.toFixed(2);
          }
          encontrouNaTabela = true;
        }
      });

      if (!encontrouNaTabela) {
        adicionarLinhaUnidadeComDados({
          apt,
          morador,
          inscricao_iptu: inscricaoIptu,
          valor_aluguel: valorAluguel,
          valor_condominio: valorCondominio,
          valor: valorTotal,
          valor1: valorTotal
        });
      }

      calcularTotais();
      await salvarEstadoImediato();
    }

    const linkCompleto = montarUrlConvite(token);
    ultimoConviteGerado = { link: linkCompleto, apt, morador, celular };

    document.getElementById('inputLinkGerado').value = linkCompleto;
    document.getElementById('boxLinkGerado').style.display = 'block';

    document.getElementById('conviteApt').value = '';
    document.getElementById('conviteMorador').value = '';
    document.getElementById('conviteCelular').value = '';
    if (document.getElementById('conviteDataEntrada')) document.getElementById('conviteDataEntrada').value = '';
    if (document.getElementById('conviteInscricaoIptu')) document.getElementById('conviteInscricaoIptu').value = '';
    document.getElementById('conviteAluguel').value = '';
    document.getElementById('conviteCondominio').value = '';
    atualizarSomaConvite();

    await carregarConvitesAdmin();
    atualizarSelectUnidadesOcorrencia();
  } catch (err) {
    mostrarToast('Erro ao gerar link de convite: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '🔗 Gerar Link de Cadastro';
  }
}

function copiarTextoLink(url) {
  navigator.clipboard.writeText(url).then(() => {
    mostrarToast('📋 Link copiado! Agora é só enviar para o morador cadastrar o e-mail e a senha dele:\n\n' + url);
  });
}

function enviarConviteWhatsApp(linkCustom = null, celularCustom = null, moradorCustom = null, aptCustom = null) {
  const link = linkCustom || ultimoConviteGerado?.link || document.getElementById('inputLinkGerado')?.value;
  if (!link) return;

  const celular = celularCustom !== null ? celularCustom : (ultimoConviteGerado?.celular || '');
  const morador = moradorCustom !== null ? moradorCustom : (ultimoConviteGerado?.morador || '');
  const apt = aptCustom !== null ? aptCustom : (ultimoConviteGerado?.apt || '');

  const saudacao = morador ? `Olá ${morador}!` : 'Olá!';
  const refApt = apt ? ` (Unidade ${apt})` : '';
  const texto = `${saudacao} Segue o link exclusivo${refApt} para você cadastrar seu e-mail e senha de acesso ao Portal do Condomínio e anexar seus comprovantes Pix:\n\n${link}`;
  window.open(montarLinkWhatsapp(celular, texto), '_blank');
}

async function carregarConvitesAdmin() {
  const tbody = document.getElementById('tabelaCorpoConvites');
  if (!tbody) return;

  const { data: convites, error } = await supabaseClient
    .from('convites_cadastro')
    .select('*')
    .order('criado_em', { ascending: false });

  if (error) return;

  if ((convites || []).some(c => 'expira_em' in c)) {
    schemaConviteExpiraDisponivel = true;
  }

  tbody.innerHTML = '';
  if (!convites || convites.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:#7f8c8d; padding:15px;">Nenhum link de convite gerado ainda.</td></tr>';
    return;
  }

  convites.forEach(c => {
    const link = montarUrlConvite(c.token);
    const expirado = !c.usado && !!c.expira_em && (Date.parse(c.expira_em) < Date.now());
    const validadeTxt = c.usado
      ? '-'
      : (c.expira_em
        ? `${new Date(c.expira_em).toLocaleDateString('pt-BR')}${expirado ? ' (expirado)' : ''}`
        : 'Sem prazo');

    const tr = document.createElement('tr');
    if (c.usado) tr.classList.add('linha-paga');

    const statusHtml = c.usado
      ? `<span class="status-texto status-pago">🟢 Ativado (${escapeHtml(c.email_cadastrado)})</span>`
      : (expirado
        ? `<span class="badge-convite-expirado">⌛ Expirado</span>`
        : `<span class="status-texto status-analise">🟡 Aguardando Cadastro</span>`);

    tr.innerHTML = `
      <td><strong>${escapeHtml(c.apt)}</strong></td>
      <td>${escapeHtml(c.morador || '-')}</td>
      <td>${c.celular ? escapeHtml(formatarTelefoneBR(c.celular)) : '<span style="color:#95a5a6;">-</span>'}</td>
      <td>
        ${formatarMoeda(c.valor_aluguel)} + ${formatarMoeda(c.valor_condominio)} = 
        <strong style="color:#1e8449;">${formatarMoeda(c.valor_total)}</strong>
      </td>
      <td style="font-size:12px; color:${expirado ? '#922b21' : '#555'};">${escapeHtml(validadeTxt)}</td>
      <td>${statusHtml}</td>
      <td>
        <div class="acoes-cell">
          ${(!c.usado && !expirado) ? `<button type="button" class="btn-copy" style="padding:5px 9px; font-size:11px;" onclick="copiarTextoLink('${escapeJsAttr(link)}')">📋 Copiar</button>` : ''}
          ${(!c.usado && !expirado) ? `<button type="button" class="btn-add" style="padding:5px 9px; font-size:11px;" onclick="enviarConviteWhatsApp('${escapeJsAttr(link)}', '${escapeJsAttr(c.celular || '')}', '${escapeJsAttr(c.morador || '')}', '${escapeJsAttr(c.apt || '')}')">📲 WhatsApp</button>` : ''}
          ${(expirado && schemaConviteExpiraDisponivel) ? `<button type="button" class="btn-warning" style="padding:5px 9px; font-size:11px;" onclick="renovarConvite(${c.id})">🔄 +7 dias</button>` : ''}
          <button type="button" class="btn-danger" style="padding:5px 9px; font-size:11px;" onclick="excluirConvite(${c.id})">Excluir</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function excluirConvite(id) {
  if (!confirm('Deseja excluir este link de convite?')) return;
  const { error } = await supabaseClient.from('convites_cadastro').delete().eq('id', id);
  if (!error) await carregarConvitesAdmin();
}

async function renovarConvite(id) {
  if (!schemaConviteExpiraDisponivel) return;
  const novaValidade = new Date(Date.now() + 7 * 86400000).toISOString();
  const { error } = await supabaseClient
    .from('convites_cadastro')
    .update({ expira_em: novaValidade })
    .eq('id', id);
  if (error) {
    mostrarToast('Erro ao renovar convite: ' + error.message, 'error');
    return;
  }
  mostrarToast('✅ Validade do convite renovada por mais 7 dias!');
  await carregarConvitesAdmin();
}

async function carregarListaPerfis() {
  const tbody = document.getElementById('tabelaCorpoPerfis');
  if (!tbody) return;

  const { data: perfis, error } = await supabaseClient
    .from('perfis')
    .select('*')
    .order('apt', { ascending: true });

  if (error) return;
  listaPerfisCache = perfis || [];

  tbody.innerHTML = '';
  listaPerfisCache.forEach(p => {
    const tr = document.createElement('tr');
    const isAdmin = p.role === 'admin';
    const telFormatado = formatarTelefoneBR(p.celular || '');
    const alug = parseFloat(p.valor_aluguel) || 0;
    const cond = parseFloat(p.valor_condominio) || 0;
    const tot = alug + cond;

    const celulaValores = isAdmin
      ? '<span style="color:#95a5a6;">-</span>'
      : `${formatarMoeda(alug)} + ${formatarMoeda(cond)} = <strong style="color:#1e8449;">${formatarMoeda(tot)}</strong>`;

    const celulaDataEntrada = isAdmin
      ? '<span style="color:#95a5a6;">-</span>'
      : `<input type="date" id="perfilEntrada_${p.id}" value="${escapeHtml(p.data_entrada || '')}" style="min-width: 125px; padding: 6px 7px; font-size: 12px;">`;

    const celulaIptu = isAdmin
      ? '<span style="color:#95a5a6;">-</span>'
      : `<input type="text" id="perfilIptu_${p.id}" value="${escapeHtml(p.inscricao_iptu || '')}" placeholder="Nº Inscrição" style="min-width: 135px; padding: 6px 8px; font-size: 12px;">`;

    const celulaTelefone = isAdmin
      ? '<span style="color:#95a5a6;">-</span>'
      : `<div style="display:flex; gap:5px; align-items:center;">
          <input type="tel" id="perfilCelular_${p.id}" value="${escapeHtml(telFormatado)}" placeholder="(DD) 90000-0000" style="min-width: 125px; padding: 6px 8px; font-size: 12px;">
          ${p.celular ? `<a href="${montarLinkWhatsapp(p.celular, `Olá${p.morador ? ' ' + p.morador : ''}!`)}" target="_blank" rel="noopener noreferrer" class="btn-copy" style="padding: 6px 9px; font-size: 11px; text-decoration: none;" title="Abrir conversa no WhatsApp">📲</a>` : ''}
        </div>`;

    tr.innerHTML = `
      <td><strong>${escapeHtml(p.usuario)}</strong></td>
      <td>${escapeHtml(p.apt)}</td>
      <td>${escapeHtml(p.morador || '-')}</td>
      <td>${celulaValores}</td>
      <td>${celulaDataEntrada}</td>
      <td>${celulaIptu}</td>
      <td>${celulaTelefone}</td>
      <td>${isAdmin ? '🛡️ Administrador' : '🏠 Condômino'}</td>
      <td>
        ${!isAdmin ? `<div class="acoes-cell">
          <button type="button" class="btn-add" style="padding:5px 9px; font-size:11px;" title="Salvar Data de Entrada, Inscrição IPTU e Celular" onclick="salvarDadosPerfil('${p.id}')">💾 Salvar</button>
          <button type="button" class="btn-copy" style="padding:5px 9px; font-size:11px;" onclick="selecionarUnidadeParaReajuste('${escapeJsAttr(p.apt)}')">📈 Reajustar</button>
          <button class="btn-danger" style="padding:5px 9px; font-size:11px;" onclick="removerPerfilMorador('${escapeJsAttr(p.id)}', '${escapeJsAttr(p.usuario)}')">Remover</button>
        </div>` : '-'}
      </td>
    `;
    tbody.appendChild(tr);
  });

  atualizarSelectUnidadesOcorrencia();
  atualizarSelectUnidadesReajuste();
  renderizarTabelaOcorrencias();
}

// =====================================================================
// REAJUSTE DE VALOR DE ALUGUEL E CONDOMÍNIO
// =====================================================================

function irParaReajusteValores(aptOpcional = null) {
  const btnAba = document.querySelector('button[onclick*="abaAcessos"]');
  if (btnAba) {
    abrirAba('abaAcessos', btnAba);
  }
  atualizarSelectUnidadesReajuste();
  if (aptOpcional) {
    selecionarUnidadeParaReajuste(aptOpcional);
  } else {
    const card = document.getElementById('cardReajusteValores');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function selecionarUnidadeParaReajuste(apt) {
  const select = document.getElementById('reajusteUnidadeSelect');
  if (!select) return;
  atualizarSelectUnidadesReajuste();

  const alvo = apt.trim().toLowerCase();
  const opt = Array.from(select.options).find(o => o.value && o.value.trim().toLowerCase() === alvo);
  if (opt) {
    select.value = opt.value;
    aoMudarUnidadeReajuste();
  }
  const card = document.getElementById('cardReajusteValores');
  if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function obterMapaUnidadesParaReajuste() {
  const mapa = new Map();

  // Primeiro pega os moradores cadastrados (perfis)
  (listaPerfisCache || []).forEach(p => {
    if (p.role === 'morador' && p.apt) {
      mapa.set(p.apt.trim().toLowerCase(), {
        apt: p.apt.trim(),
        morador: p.morador || '',
        valor_aluguel: parseFloat(p.valor_aluguel) || 0,
        valor_condominio: parseFloat(p.valor_condominio) || 0,
        perfilId: p.id
      });
    }
  });

  // Complementa com unidades presentes na tabela do mês atual (caso ainda não tenham perfil)
  document.querySelectorAll('#tabelaCorpoUnidades tr').forEach(tr => {
    const inputs = tr.querySelectorAll('input[type="text"]');
    const apt = inputs[0]?.value.trim();
    if (!apt) return;
    const key = apt.toLowerCase();
    if (!mapa.has(key)) {
      mapa.set(key, {
        apt,
        morador: inputs[1]?.value.trim() || '',
        valor_aluguel: parseFloat(tr.querySelector('.valor-aluguel')?.value) || 0,
        valor_condominio: parseFloat(tr.querySelector('.valor-condominio')?.value) || 0,
        perfilId: null
      });
    }
  });

  return mapa;
}

function atualizarSelectUnidadesReajuste() {
  const select = document.getElementById('reajusteUnidadeSelect');
  if (!select) return;

  const mapa = obterMapaUnidadesParaReajuste();
  const valorAnterior = select.value;

  select.innerHTML = '';
  if (mapa.size === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '(Nenhuma unidade cadastrada)';
    select.appendChild(opt);
  } else {
    mapa.forEach(item => {
      const opt = document.createElement('option');
      opt.value = item.apt;
      const tot = item.valor_aluguel + item.valor_condominio;
      opt.textContent = `${item.apt}${item.morador ? ' — ' + item.morador : ''} (Atual: ${formatarMoeda(tot)})`;
      select.appendChild(opt);
    });

    const optTodos = document.createElement('option');
    optTodos.value = 'TODOS';
    optTodos.textContent = '📢 TODAS AS UNIDADES (Reajuste em %)';
    select.appendChild(optTodos);
  }

  // Sincroniza mês/ano inicial com o mês/ano selecionado no topo do painel
  const mesReaj = document.getElementById('reajusteMesSelect');
  const anoReaj = document.getElementById('reajusteAnoSelect');
  const mesTopo = document.getElementById('mesSelect');
  const anoTopo = document.getElementById('anoSelect');
  if (mesReaj && mesTopo && !mesReaj.dataset.iniciado) {
    mesReaj.value = mesTopo.value;
    mesReaj.dataset.iniciado = '1';
  }
  if (anoReaj && anoTopo && !anoReaj.dataset.iniciado) {
    anoReaj.value = anoTopo.value;
    anoReaj.dataset.iniciado = '1';
  }

  if (valorAnterior && Array.from(select.options).some(o => o.value === valorAnterior)) {
    select.value = valorAnterior;
  }

  aoMudarUnidadeReajuste();
}

function aoMudarUnidadeReajuste() {
  const select = document.getElementById('reajusteUnidadeSelect');
  const modoSelect = document.getElementById('reajusteModoSelect');
  if (!select || !modoSelect) return;

  const optValor = modoSelect.querySelector('option[value="valor"]');
  if (select.value === 'TODOS') {
    modoSelect.value = 'percentual';
    if (optValor) optValor.disabled = true;
  } else {
    if (optValor) optValor.disabled = false;
    const mapa = obterMapaUnidadesParaReajuste();
    const dados = mapa.get(select.value.trim().toLowerCase());
    if (dados) {
      const inAlug = document.getElementById('reajusteNovoAluguel');
      const inCond = document.getElementById('reajusteNovoCondominio');
      if (inAlug) inAlug.value = dados.valor_aluguel.toFixed(2);
      if (inCond) inCond.value = dados.valor_condominio.toFixed(2);
    }
  }

  aoMudarModoReajuste();
}

function aoMudarModoReajuste() {
  const modo = document.getElementById('reajusteModoSelect')?.value || 'valor';
  const blocoValor = document.getElementById('reajusteBlocoValor');
  const blocoPerc = document.getElementById('reajusteBlocoPercentual');

  if (blocoValor) blocoValor.style.display = modo === 'valor' ? 'flex' : 'none';
  if (blocoPerc) blocoPerc.style.display = modo === 'percentual' ? 'flex' : 'none';

  atualizarPreviewReajuste();
}

function atualizarPreviewReajuste() {
  const previewBox = document.getElementById('reajustePreviewBox');
  const apt = document.getElementById('reajusteUnidadeSelect')?.value;
  const modo = document.getElementById('reajusteModoSelect')?.value || 'valor';
  if (!previewBox) return;

  if (!apt) {
    previewBox.innerHTML = '<span style="font-size:12px; color:#555;">Nenhuma unidade selecionada.</span>';
    return;
  }

  if (apt === 'TODOS') {
    const pAlug = parseFloat(document.getElementById('reajustePercAluguel')?.value) || 0;
    const pCond = parseFloat(document.getElementById('reajustePercCondominio')?.value) || 0;
    previewBox.innerHTML = `
      <div style="font-size:13px;">
        <strong>Reajuste Coletivo:</strong> Aluguel <strong>${pAlug >= 0 ? '+' : ''}${pAlug}%</strong> | Condomínio <strong>${pCond >= 0 ? '+' : ''}${pCond}%</strong>
      </div>
      <div style="font-size:12px; color:#555;">Será aplicado a todas as unidades cadastradas nos meses em aberto a partir da data escolhida.</div>
    `;
    return;
  }

  const mapa = obterMapaUnidadesParaReajuste();
  const dados = mapa.get(apt.trim().toLowerCase());
  if (!dados) return;

  let novoAlug = dados.valor_aluguel;
  let novoCond = dados.valor_condominio;

  if (modo === 'valor') {
    novoAlug = parseFloat(document.getElementById('reajusteNovoAluguel')?.value) || 0;
    novoCond = parseFloat(document.getElementById('reajusteNovoCondominio')?.value) || 0;
  } else {
    const pAlug = parseFloat(document.getElementById('reajustePercAluguel')?.value) || 0;
    const pCond = parseFloat(document.getElementById('reajustePercCondominio')?.value) || 0;
    novoAlug = Math.round(dados.valor_aluguel * (1 + pAlug / 100) * 100) / 100;
    novoCond = Math.round(dados.valor_condominio * (1 + pCond / 100) * 100) / 100;
  }

  const totalAnt = dados.valor_aluguel + dados.valor_condominio;
  const totalNovo = novoAlug + novoCond;

  previewBox.innerHTML = `
    <div style="font-size:12px; color:#555;">
      <strong>Atual (${escapeHtml(dados.apt)}):</strong> Aluguel ${formatarMoeda(dados.valor_aluguel)} + Condomínio ${formatarMoeda(dados.valor_condominio)} = <strong>${formatarMoeda(totalAnt)}</strong>
    </div>
    <div style="font-size:13px; color:#1e8449;">
      <strong>Novo Valor:</strong> Aluguel ${formatarMoeda(novoAlug)} + Condomínio ${formatarMoeda(novoCond)} = <strong>${formatarMoeda(totalNovo)}</strong>
    </div>
  `;
}

async function aplicarReajusteAluguelCondominio(event) {
  event.preventDefault();
  const apt = document.getElementById('reajusteUnidadeSelect')?.value;
  const modo = document.getElementById('reajusteModoSelect')?.value || 'valor';
  const mesInicio = document.getElementById('reajusteMesSelect')?.value;
  const anoInicio = document.getElementById('reajusteAnoSelect')?.value;
  const btn = document.getElementById('btnAplicarReajuste');

  if (!apt) {
    mostrarToast('Selecione uma unidade para reajustar.');
    return;
  }

  const chaveInicio = `${anoInicio}_${mesInicio}`;
  const numChaveInicio = chaveMesParaNumero(chaveInicio);
  const mapa = obterMapaUnidadesParaReajuste();

  const alvos = [];
  if (apt === 'TODOS') {
    const pAlug = parseFloat(document.getElementById('reajustePercAluguel')?.value) || 0;
    const pCond = parseFloat(document.getElementById('reajustePercCondominio')?.value) || 0;
    if (pAlug === 0 && pCond === 0) {
      mostrarToast('Informe o percentual de reajuste para Aluguel e/ou Condomínio.');
      return;
    }
    mapa.forEach(item => {
      alvos.push({
        ...item,
        novoAluguel: Math.round(item.valor_aluguel * (1 + pAlug / 100) * 100) / 100,
        novoCondominio: Math.round(item.valor_condominio * (1 + pCond / 100) * 100) / 100
      });
    });
  } else {
    const item = mapa.get(apt.trim().toLowerCase());
    if (!item) return;

    let novoAlug = item.valor_aluguel;
    let novoCond = item.valor_condominio;
    if (modo === 'valor') {
      novoAlug = parseFloat(document.getElementById('reajusteNovoAluguel')?.value) || 0;
      novoCond = parseFloat(document.getElementById('reajusteNovoCondominio')?.value) || 0;
    } else {
      const pAlug = parseFloat(document.getElementById('reajustePercAluguel')?.value) || 0;
      const pCond = parseFloat(document.getElementById('reajustePercCondominio')?.value) || 0;
      novoAlug = Math.round(item.valor_aluguel * (1 + pAlug / 100) * 100) / 100;
      novoCond = Math.round(item.valor_condominio * (1 + pCond / 100) * 100) / 100;
    }
    alvos.push({
      ...item,
      novoAluguel: novoAlug,
      novoCondominio: novoCond
    });
  }

  const resumoConfirm = apt === 'TODOS'
    ? `Aplicar o reajuste percentual para todas as ${alvos.length} unidades a partir de ${formatarChaveMesLegivel(chaveInicio)}?`
    : `Confirmar reajuste da unidade ${alvos[0].apt} para:
Aluguel: ${formatarMoeda(alvos[0].novoAluguel)}
Condomínio: ${formatarMoeda(alvos[0].novoCondominio)}
Total Mensal: ${formatarMoeda(alvos[0].novoAluguel + alvos[0].novoCondominio)}

A partir de ${formatarChaveMesLegivel(chaveInicio)}?`;

  if (!confirm(resumoConfirm)) return;

  btn.disabled = true;
  btn.textContent = '⏳ Aplicando reajuste...';

  try {
    const { data: todasUnidades } = await supabaseClient
      .from('unidades_mensais')
      .select('*');

    for (const alvo of alvos) {
      const novoBaseTotal = alvo.novoAluguel + alvo.novoCondominio;

      // 1. Atualiza o cadastro fixo do morador (perfis) para futuros meses
      if (alvo.perfilId) {
        await supabaseClient
          .from('perfis')
          .update({
            valor_aluguel: alvo.novoAluguel,
            valor_condominio: alvo.novoCondominio
          })
          .eq('id', alvo.perfilId);
      }

      // 2. Atualiza convite pendente (caso o morador ainda não tenha ativado o link)
      await supabaseClient
        .from('convites_cadastro')
        .update({
          valor_aluguel: alvo.novoAluguel,
          valor_condominio: alvo.novoCondominio,
          valor_total: novoBaseTotal
        })
        .ilike('apt', alvo.apt)
        .eq('usado', false);

      // 3. Atualiza lançamentos em aberto (pago = false) a partir do mês escolhido
      const linhasUnidade = (todasUnidades || []).filter(
        u => u.apt && u.apt.trim().toLowerCase() === alvo.apt.toLowerCase() &&
             chaveMesParaNumero(u.chave_mes) >= numChaveInicio
      );

      let existeNoMesInicio = false;
      for (const u of linhasUnidade) {
        if (u.chave_mes === chaveInicio) existeNoMesInicio = true;
        if (!u.pago) {
          const multaAtual = parseFloat(u.valor_multa) || 0;
          const multaAtrasoAtual = parseFloat(u.multa_atraso) || 0;
          const acrescimoPixAtual = u.status_pix === 'em_analise'
            ? (parseFloat(u.acrescimo_pix) || 0)
            : (usaMetodoPix(u.modo1, u.modo2) ? calcularAcrescimoPix(novoBaseTotal) : 0);
          const novoTotalComMulta = novoBaseTotal + multaAtual + multaAtrasoAtual + acrescimoPixAtual;
          const novoValor1 = (u.status_pix !== 'em_analise' && (parseFloat(u.valor2) || 0) === 0) ? novoTotalComMulta : u.valor1;

          const payloadReaj = {
            valor_aluguel: alvo.novoAluguel,
            valor_condominio: alvo.novoCondominio,
            valor: novoTotalComMulta,
            valor1: novoValor1
          };
          if (schemaAcrescimoPixUnidadeDisponivel) {
            payloadReaj.acrescimo_pix = acrescimoPixAtual;
          }
          await supabaseClient
            .from('unidades_mensais')
            .update(payloadReaj)
            .eq('id', u.id);
        }
      }

      // 4. Se o mês de início ainda não tiver linha na tabela, cria automaticamente
      if (!existeNoMesInicio) {
        await supabaseClient
          .from('unidades_mensais')
          .insert({
            chave_mes: chaveInicio,
            apt: alvo.apt,
            morador: alvo.morador || '',
            valor_aluguel: alvo.novoAluguel,
            valor_condominio: alvo.novoCondominio,
            valor_multa: 0,
            valor: novoBaseTotal,
            valor1: novoBaseTotal,
            modo1: '',
            pago: false,
            status_pix: 'pendente'
          });
      }
    }

    await sincronizarMultasAtrasoNoBanco(null);
    await carregarListaPerfis();
    await carregarConvitesAdmin();
    await carregarData();
    await carregarCobrancasAdmin();

    mostrarToast('✅ Reajuste aplicado com sucesso! Os valores foram atualizados para o administrador e para o portal do condômino.');
  } catch (err) {
    mostrarToast('Erro ao aplicar reajuste: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '💾 Salvar Reajuste de Valores';
  }
}

async function salvarDadosPerfil(id) {
  const inputCel = document.getElementById('perfilCelular_' + id);
  const inputEnt = document.getElementById('perfilEntrada_' + id);
  const inputIptu = document.getElementById('perfilIptu_' + id);
  if (!inputCel) return;

  const novoCelular = inputCel.value.trim();
  const novaEntrada = inputEnt ? inputEnt.value : '';
  const novaIptu = inputIptu ? inputIptu.value.trim() : '';

  const { error } = await supabaseClient
    .from('perfis')
    .update({
      celular: novoCelular,
      data_entrada: novaEntrada,
      inscricao_iptu: novaIptu
    })
    .eq('id', id);

  if (error) {
    mostrarToast('Erro ao salvar dados do morador/imóvel: ' + error.message);
    return;
  }

  // Sincroniza também na tabela do mês atual se a unidade estiver carregada
  const perf = (listaPerfisCache || []).find(p => p.id === id);
  if (perf && perf.apt) {
    document.querySelectorAll('#tabelaCorpoUnidades tr').forEach(tr => {
      const aptVal = tr.querySelectorAll('input[type="text"]')[0]?.value.trim().toLowerCase();
      if (aptVal === perf.apt.trim().toLowerCase()) {
        const inpRowIptu = tr.querySelector('.inscricao-iptu');
        if (inpRowIptu) inpRowIptu.value = novaIptu;
      }
    });
    const { error: errSyncIptu } = await supabaseClient
      .from('unidades_mensais')
      .update({ inscricao_iptu: novaIptu })
      .ilike('apt', perf.apt.trim());
    if (errSyncIptu) {
      mostrarToast('Perfil salvo, mas aviso ao sincronizar IPTU nos lançamentos: ' + errSyncIptu.message, 'warning');
      await carregarListaPerfis();
      return;
    }
  }

  mostrarToast('✅ Dados do morador e do imóvel (Data de Entrada, Inscrição IPTU e Celular) salvos com sucesso!');
  await carregarListaPerfis();
}

async function removerPerfilMorador(id, usuario) {
  if (!confirm(`Remover permanentemente o acesso e a conta de login de "${usuario}"?`)) return;
  try {
    const { data, error } = await supabaseClient.rpc('excluir_morador_completo', { p_user_id: id });
    if (error) {
      const msg = String(error.message || '').toLowerCase();
      if (msg.includes('could not find the function') || msg.includes('excluir_morador_completo') || error.code === '42883') {
        const fallback = await supabaseClient.from('perfis').delete().eq('id', id);
        if (fallback.error) throw fallback.error;
        mostrarToast('⚠️ Perfil removido, mas o login ainda existe em Auth. Execute sql_seguranca_integridade.sql para habilitar exclusão completa.', 'warning', 6500);
        await carregarListaPerfis();
        return;
      }
      throw error;
    }
    if (data && data.sucesso === false) {
      throw new Error(data.erro || 'Não foi possível excluir o usuário.');
    }
    mostrarToast(`✅ Conta "${usuario}" removida completamente (perfis + Auth)!`);
    await carregarListaPerfis();
  } catch (err) {
    mostrarToast('Erro ao remover usuário: ' + err.message, 'error');
  }
}

async function importarDadosJsonParaSupabase() {
  const fileInput = document.getElementById('arquivoImportarJson');
  const file = fileInput.files[0];
  if (!file) {
    mostrarToast('Selecione o arquivo dados.json primeiro!');
    return;
  }

  try {
    const texto = await file.text();
    const json = JSON.parse(texto);
    const chaves = Object.keys(json);

    if (chaves.length === 0) {
      mostrarToast('O arquivo JSON está vazio.');
      return;
    }

    if (!confirm(`Foram encontrados ${chaves.length} períodos no arquivo. Deseja importar tudo para o Supabase?`)) return;

    setStatusSync('sync-saving', '⏳ Importando histórico...');

    for (const chave of chaves) {
      if (chave.startsWith('_')) continue;
      const bloco = json[chave] || {};

      if (Array.isArray(bloco.unidades) && bloco.unidades.length > 0) {
        await supabaseClient.from('unidades_mensais').delete().eq('chave_mes', chave);
        const rowsU = bloco.unidades.map(u => ({
          chave_mes: chave,
          apt: (u.apt || '').trim(),
          morador: u.morador || '',
          valor_aluguel: parseFloat(u.valorAluguel) || 0,
          valor_condominio: parseFloat(u.valorCondominio) || 0,
          valor: parseFloat(u.valor) || 0,
          valor1: parseFloat(u.valor1 !== undefined ? u.valor1 : u.valor) || 0,
          modo1: u.modo1 !== undefined ? u.modo1 : (u.modo || ''),
          valor2: parseFloat(u.valor2) || 0,
          modo2: u.modo2 || '',
          data_pagto: u.dataPagto || '',
          pago: !!u.pago,
          impresso: !!u.impresso,
          nome_pix1: u.nomePix1 || '',
          nome_pix2: u.nomePix2 || '',
          status_pix: u.pago ? 'aprovado' : 'pendente'
        }));
        await supabaseClient.from('unidades_mensais').insert(rowsU);
      }

      if (Array.isArray(bloco.gastos) && bloco.gastos.length > 0) {
        await supabaseClient.from('gastos_mensais').delete().eq('chave_mes', chave);
        const rowsG = bloco.gastos.map(g => ({
          chave_mes: chave,
          nome: g.nome || '',
          valor: parseFloat(g.valor) || 0
        }));
        await supabaseClient.from('gastos_mensais').insert(rowsG);
      }

      if (Array.isArray(bloco.contas) && bloco.contas.length > 0) {
        await supabaseClient.from('contas_mensais').delete().eq('chave_mes', chave);
        const rowsC = bloco.contas.map(c => ({
          chave_mes: chave,
          nome: c.nome || '',
          valor: parseFloat(c.valor) || 0,
          data_vencimento: c.dataVencimento || '',
          pago: !!c.pago
        }));
        await supabaseClient.from('contas_mensais').insert(rowsC);
      }

    }

    mostrarToast('✅ Histórico importado com sucesso!');
    await carregarData();
  } catch (err) {
    mostrarToast('Erro ao importar JSON: ' + err.message);
    setStatusSync('sync-err', '⚠️ Erro na importação');
  }
}

async function exportarBackupJson() {
  const [resU, resG, resC] = await Promise.all([
    supabaseClient.from('unidades_mensais').select('*'),
    supabaseClient.from('gastos_mensais').select('*'),
    supabaseClient.from('contas_mensais').select('*')
  ]);

  const backup = {};
  const garantirChave = (k) => {
    if (!backup[k]) backup[k] = { unidades: [], gastos: [], contas: [] };
  };

  (resU.data || []).forEach(u => {
    garantirChave(u.chave_mes);
    backup[u.chave_mes].unidades.push({
      apt: u.apt, morador: u.morador,
      valorAluguel: String(u.valor_aluguel || ''), valorCondominio: String(u.valor_condominio || ''),
      valor: String(u.valor),
      valor1: String(u.valor1), modo1: u.modo1, valor2: String(u.valor2 || ''), modo2: u.modo2,
      dataPagto: u.data_pagto, modo: u.modo1, pago: u.pago, impresso: u.impresso,
      nomePix1: u.nome_pix1, nomePix2: u.nome_pix2,
      acrescimoPix: String(u.acrescimo_pix || '')
    });
  });

  (resG.data || []).forEach(g => {
    garantirChave(g.chave_mes);
    backup[g.chave_mes].gastos.push({ nome: g.nome, valor: String(g.valor) });
  });

  (resC.data || []).forEach(c => {
    garantirChave(c.chave_mes);
    backup[c.chave_mes].contas.push({
      nome: c.nome, valor: c.valor ? String(c.valor) : '', dataVencimento: c.data_vencimento, pago: c.pago
    });
  });

  try {
    const [resCaixaMov, resCaixaObs] = await Promise.all([
      supabaseClient.from('caixa_admin_movimentos').select('*').order('id', { ascending: true }),
      supabaseClient.from('caixa_admin_observacoes').select('*')
    ]);
    if (!resCaixaMov.error || !resCaixaObs.error) {
      backup._caixa_admin = {
        movimentos: resCaixaMov.data || [],
        observacoes: resCaixaObs.data || []
      };
    }
  } catch (e) {
    console.warn('Backup caixa opcional ignorado:', e);
  }

  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `backup_condominio_${obterDataHojeSP().iso}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

// =====================================================================
// CÁLCULOS, GRÁFICOS, RECIBOS E DUPLICAÇÃO DE MESES
// =====================================================================

function calcularTotais() {
  let totalDinheiro = 0, totalPix = 0, totalCheque = 0, totalReceitaPaga = 0, totalGastos = 0;

  document.querySelectorAll('#tabelaCorpoUnidades tr').forEach(linha => {
    const pago = linha.querySelector('.check-pago')?.checked || false;
    const v1 = parseFloat(linha.querySelector('.valor-1')?.value) || 0;
    const m1 = linha.querySelector('.modo-1')?.value || '';
    const v2 = parseFloat(linha.querySelector('.valor-2')?.value) || 0;
    const m2 = linha.querySelector('.modo-2')?.value || '';

    if (pago) {
      totalReceitaPaga += (v1 + v2);
      if (m1 === 'Dinheiro') totalDinheiro += v1;
      else if (m1 === 'Pix') totalPix += v1;
      else if (m1 === 'Cheque') totalCheque += v1;

      if (m2 === 'Dinheiro') totalDinheiro += v2;
      else if (m2 === 'Pix') totalPix += v2;
      else if (m2 === 'Cheque') totalCheque += v2;
    }
  });

  document.querySelectorAll('#tabelaCorpoGastos tr').forEach(linha => {
    const valor = parseFloat(linha.querySelector('.gasto-valor')?.value) || 0;
    totalGastos += valor;
  });

  const saldoFinal = totalReceitaPaga - totalGastos;
  const dinheiroQueSobrou = totalDinheiro - totalGastos;

  document.getElementById('resumoDinheiro').textContent = formatarMoeda(totalDinheiro);
  document.getElementById('resumoPix').textContent = formatarMoeda(totalPix);
  const elCheque = document.getElementById('resumoCheque');
  if (elCheque) elCheque.textContent = formatarMoeda(totalCheque);
  document.getElementById('resumoReceita').textContent = formatarMoeda(totalReceitaPaga);
  document.getElementById('resumoGastos').textContent = formatarMoeda(totalGastos);

  const elDinheiroSobrou = document.getElementById('resumoDinheiroSobrou');
  elDinheiroSobrou.textContent = formatarMoeda(dinheiroQueSobrou);
  elDinheiroSobrou.style.color = dinheiroQueSobrou < 0 ? '#e74c3c' : '#16a085';

  const elSaldo = document.getElementById('resumoSaldo');
  elSaldo.textContent = formatarMoeda(saldoFinal);
  elSaldo.style.color = saldoFinal < 0 ? '#e74c3c' : '#27ae60';

  dinheiroRecebidoMesAtualCache = totalDinheiro;
  gastosMesAtualCache = totalGastos;
  dinheiroSobrouMesAtualCache = dinheiroQueSobrou;
  atualizarResumoCardsCaixa();

  atualizarGraficoPizza(totalDinheiro, totalPix, totalCheque, totalGastos);
}

function atualizarGraficoPizza(dinheiro, pix, cheque, gastos) {
  const canvas = document.getElementById('graficoPizza');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (meuGrafico) meuGrafico.destroy();

  meuGrafico = new Chart(ctx, {
    type: 'pie',
    data: {
      labels: ['Dinheiro', 'Pix', 'Cheque', 'Gastos'],
      datasets: [{
        data: [dinheiro, pix, cheque, gastos],
        backgroundColor: ['#f1c40f', '#3498db', '#e67e22', '#e74c3c'],
        borderWidth: 1
      }]
    },
    options: {
      responsive: true,
      plugins: { legend: { position: 'bottom' }, title: { display: true, text: 'Distribuição Financeira' } }
    }
  });
}

function numeroParaExtenso(valor) {
  if (!valor || valor <= 0) return "zero reais";
  const unidades = ["", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove"];
  const especiais = ["dez", "onze", "doze", "treze", "quatorze", "quinze", "dezesseis", "dezessete", "dezoito", "dezenove"];
  const dezenas = ["", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta", "setenta", "oitenta", "noventa"];
  const centenas = ["", "cento", "duzentos", "trezentos", "quatrocentos", "quinhentos", "seiscentos", "setecentos", "oitocentos", "novecentos"];

  function converterBloco(n) {
    if (n === 100) return "cem";
    let c = Math.floor(n / 100);
    let d = Math.floor((n % 100) / 10);
    let u = n % 10;
    let str = "";
    if (c > 0) str += centenas[c];
    if (d === 1) str += (str ? " e " : "") + especiais[u];
    else {
      if (d > 0) str += (str ? " e " : "") + dezenas[d];
      if (u > 0) str += (str ? " e " : "") + unidades[u];
    }
    return str;
  }

  let formatado = parseFloat(valor).toFixed(2).split('.');
  let inteiro = Number(formatado[0]);
  let centavos = formatado[1] ? Number(formatado[1]) : 0;
  let res = "";

  if (inteiro > 0) {
    let mil = Math.floor(inteiro / 1000);
    let resto = inteiro % 1000;
    if (mil > 0) res += (mil === 1 ? "um mil" : converterBloco(mil) + " mil");
    if (resto > 0) res += (res ? " e " : "") + converterBloco(resto);
    res += (inteiro === 1 ? " real" : " reais");
  }

  if (centavos > 0) {
    let textCentavos = converterBloco(centavos) + (centavos === 1 ? " centavo" : " centavos");
    res += (res ? " e " : "") + textCentavos;
  }
  return res;
}

function gerarCodigoAutenticacaoRecibo(semente) {
  const texto = String(semente || '');
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < texto.length; i++) {
    const ch = texto.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const parteA = (h1 >>> 0).toString(16).toUpperCase().padStart(8, '0').slice(0, 6);
  const parteB = (h2 >>> 0).toString(16).toUpperCase().padStart(8, '0').slice(0, 4);
  return `${parteA}-${parteB}`;
}

function abrirJanelaRecibo(nomeApt, morador, valorTotal, dataInput, nomeMes, anoSelect, valAluguel = 0, valCond = 0, valMulta = 0, extras = {}) {
  if (!extras || extras.pago !== true) {
    mostrarToast('Recibo de quitação bloqueado: confirme o pagamento ("Pago") antes de emitir.', 'warning', 4800);
    return false;
  }
  const valorNum = parseFloat(valorTotal) || 0;
  if (valorNum <= 0) {
    mostrarToast('Informe um valor pago maior que zero antes de emitir o recibo.', 'warning', 4800);
    return false;
  }
  valorTotal = valorNum;
  const valorFormatado = formatarMoeda(valorTotal);
  const valorExtenso = numeroParaExtenso(valorTotal);
  const dataFormatada = dataInput ? formatarDataBR(dataInput) : formatarDataBR(obterDataHojeSP().iso);
  const moradorExibicao = (morador || '').trim() || 'Condômino / Locatário';
  const aptExibicao = (nomeApt || '').trim() || 'Unidade Residencial';

  const locadorNome = (extras.locador || locadorNomeAtualGlobal || 'Administração').trim();
  const cpfLocadorFmt = formatarCpfBR(extras.cpfLocador || locadorCpfAtualGlobal || '');
  const favPixNome = (extras.beneficiarioPix || beneficiarioPixAtualGlobal || configReciboAtual.beneficiarioPix || '').trim();

  // Formas de pagamento detalhadas
  const partesPagto = [];
  const m1 = (extras.modo1 || '').trim();
  const m2 = (extras.modo2 || '').trim();
  const v1 = parseFloat(extras.valor1) || 0;
  const v2 = parseFloat(extras.valor2) || 0;
  const pagouViaPix = (m1 === 'Pix' || m2 === 'Pix');
  if (m1 && v1 > 0) {
    partesPagto.push(`${escapeHtml(m1)} (${formatarMoeda(v1)})`);
  } else if (m1) {
    partesPagto.push(escapeHtml(m1));
  }
  if (m2 && v2 > 0) {
    partesPagto.push(`${escapeHtml(m2)} (${formatarMoeda(v2)})`);
  }
  let formaPagamentoTexto = partesPagto.length > 0 ? partesPagto.join(' + ') : 'Quitado / Confirmado';
  if (pagouViaPix && favPixNome) {
    formaPagamentoTexto += `<br><span style="font-size:11px; font-weight:500; color:#475569;">Favorecida Pix: ${escapeHtml(favPixNome)}</span>`;
  }

  // Linhas da tabela de discriminação de valores
  const valMultaAtraso = parseFloat(extras.multaAtraso) || 0;
  const pctMultaAtraso = parseFloat(extras.pctMultaAtraso) || 0;
  const diasAtrasoRec = parseInt(extras.diasAtraso, 10) || 0;
  const valAcrescimoPix = parseFloat(extras.acrescimoPix) || 0;
  let linhasTabelaHtml = '';
  const somaComponentes = (parseFloat(valAluguel) || 0) + (parseFloat(valCond) || 0) + (parseFloat(valMulta) || 0) + valMultaAtraso + valAcrescimoPix;
  if (somaComponentes > 0) {
    if ((parseFloat(valAluguel) || 0) > 0) {
      linhasTabelaHtml += `<tr><td>Aluguel Mensal (${escapeHtml(nomeMes)}/${escapeHtml(anoSelect)})</td><td class="val-col">${formatarMoeda(valAluguel)}</td></tr>`;
    }
    if ((parseFloat(valCond) || 0) > 0) {
      linhasTabelaHtml += `<tr><td>Taxa de Condomínio (${escapeHtml(nomeMes)}/${escapeHtml(anoSelect)})</td><td class="val-col">${formatarMoeda(valCond)}</td></tr>`;
    }
    if ((parseFloat(valMulta) || 0) > 0) {
      linhasTabelaHtml += `<tr><td>Multas / Encargos</td><td class="val-col">${formatarMoeda(valMulta)}</td></tr>`;
    }
    if (valMultaAtraso > 0) {
      const descAtraso = pctMultaAtraso > 0
        ? `Multa por Atraso (${pctMultaAtraso.toFixed(2).replace('.', ',')}%${diasAtrasoRec > 0 ? ' — ' + diasAtrasoRec + ' dia(s) após venc.' : ''})`
        : 'Multa por Atraso';
      linhasTabelaHtml += `<tr><td>${escapeHtml(descAtraso)}</td><td class="val-col">${formatarMoeda(valMultaAtraso)}</td></tr>`;
    }
    if (valAcrescimoPix > 0) {
      linhasTabelaHtml += `<tr><td>Acréscimo — Pagamento via Pix</td><td class="val-col">${formatarMoeda(valAcrescimoPix)}</td></tr>`;
    }
    const diferenca = Math.round((valorTotal - somaComponentes) * 100) / 100;
    if (Math.abs(diferenca) >= 0.01) {
      linhasTabelaHtml += `<tr><td>${diferenca > 0 ? 'Acréscimos / Ajustes' : 'Desconto Concedido'}</td><td class="val-col">${formatarMoeda(diferenca)}</td></tr>`;
    }
  } else {
    linhasTabelaHtml += `<tr><td>Pagamento de Aluguel e Condomínio (${escapeHtml(nomeMes)}/${escapeHtml(anoSelect)})</td><td class="val-col">${valorFormatado}</td></tr>`;
  }

  // Código único de autenticação eletrônica e data/hora de validação
  const sementeHash = `${aptExibicao}|${moradorExibicao}|${nomeMes}|${anoSelect}|${valorTotal.toFixed(2)}|${dataInput || ''}|${locadorNome}`;
  const hashVerificacao = gerarCodigoAutenticacaoRecibo(sementeHash);
  const aptLimpoCod = aptExibicao.replace(/[^a-zA-Z0-9]/g, '').toUpperCase() || 'UNID';
  const numeroRecibo = `REC-${anoSelect}-${aptLimpoCod}-${hashVerificacao}`;

  let dataValidacaoTexto = '';
  if (extras.atualizadoEm) {
    const dt = new Date(extras.atualizadoEm);
    if (!isNaN(dt.getTime())) {
      dataValidacaoTexto = dt.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    }
  }
  if (!dataValidacaoTexto) {
    dataValidacaoTexto = new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  }

  const nomeMesCod = String(nomeMes || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const anoCod = String(anoSelect || '').replace(/[^0-9]/g, '');
  const nomeArquivoPdf = `Recibo_${aptLimpoCod}_${nomeMesCod}_${anoCod}.pdf`;

  const janelaRecibo = window.open('', '_blank', 'width=880,height=780');
  if (!janelaRecibo) {
    mostrarToast('O navegador bloqueou a janela do recibo. Permita pop-ups para este site e tente novamente.', 'warning');
    return false;
  }

  const htmlRecibo = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Recibo de Quitação — ${escapeHtml(aptExibicao)} (${escapeHtml(nomeMes)}/${escapeHtml(anoSelect)})</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Great+Vibes&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <script src="https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js"><\/script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
      background: #eef2f5;
      color: #1f2937;
      padding: 24px 14px 40px 14px;
    }
    .toolbar-acoes {
      max-width: 760px;
      margin: 0 auto 16px auto;
      display: flex;
      gap: 10px;
      justify-content: flex-end;
      flex-wrap: wrap;
    }
    .btn-acao {
      border: none;
      border-radius: 6px;
      padding: 11px 18px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      color: #fff;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      box-shadow: 0 2px 6px rgba(0,0,0,0.12);
    }
    .btn-pdf { background: #1e8449; }
    .btn-pdf:hover { background: #196f3d; }
    .btn-print { background: #2874a6; }
    .btn-print:hover { background: #1f618d; }
    .btn-close { background: #64748b; }
    .btn-close:hover { background: #475569; }

    .recibo-sheet {
      max-width: 760px;
      margin: 0 auto;
      background: #ffffff;
      border-radius: 10px;
      border: 1px solid #cbd5e1;
      box-shadow: 0 10px 28px rgba(15, 23, 42, 0.08);
      overflow: hidden;
    }
    .recibo-topo {
      background: linear-gradient(135deg, #1e293b 0%, #334155 100%);
      color: #ffffff;
      padding: 22px 28px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 12px;
      border-bottom: 4px solid #27ae60;
    }
    .recibo-topo h1 {
      font-size: 19px;
      letter-spacing: 0.6px;
      text-transform: uppercase;
      font-weight: 700;
    }
    .recibo-sub {
      font-size: 12px;
      color: #cbd5e1;
      margin-top: 4px;
    }
    .status-selo-topo {
      background: #dcfce7;
      color: #166534;
      border: 1px solid #86efac;
      padding: 7px 14px;
      border-radius: 20px;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.4px;
      white-space: nowrap;
    }

    .recibo-corpo {
      padding: 26px 28px;
    }

    .partes-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 14px;
      margin-bottom: 20px;
    }
    .parte-card {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-left: 4px solid #334155;
      border-radius: 6px;
      padding: 12px 14px;
    }
    .parte-card.inquilino {
      border-left-color: #27ae60;
    }
    .parte-label {
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.7px;
      color: #64748b;
      font-weight: 700;
      margin-bottom: 4px;
    }
    .parte-nome {
      font-size: 15px;
      font-weight: 700;
      color: #0f172a;
    }
    .parte-detalhe {
      font-size: 12.5px;
      color: #475569;
      margin-top: 3px;
    }

    .declaracao-box {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 16px 18px;
      font-size: 14.5px;
      line-height: 1.7;
      color: #1e293b;
      text-align: justify;
      margin-bottom: 20px;
    }

    .tabela-valores {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 18px;
      font-size: 13.5px;
    }
    .tabela-valores th {
      background: #f1f5f9;
      color: #334155;
      text-align: left;
      padding: 10px 12px;
      border-bottom: 2px solid #cbd5e1;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.4px;
    }
    .tabela-valores th.val-col,
    .tabela-valores td.val-col {
      text-align: right;
      font-variant-numeric: tabular-nums;
    }
    .tabela-valores td {
      padding: 10px 12px;
      border-bottom: 1px solid #e2e8f0;
      color: #1e293b;
    }
    .tabela-valores tr.total-row td {
      background: #ecfdf5;
      color: #065f46;
      font-weight: 700;
      font-size: 15px;
      border-top: 2px solid #6ee7b7;
      border-bottom: 2px solid #6ee7b7;
    }

    .meta-pagto {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 10px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 12px 14px;
      margin-bottom: 22px;
      font-size: 13px;
    }
    .meta-item span {
      display: block;
      font-size: 11px;
      color: #64748b;
      text-transform: uppercase;
      font-weight: 600;
    }
    .meta-item strong {
      color: #0f172a;
      font-size: 13.5px;
    }

    .validacao-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 18px;
      align-items: center;
      border-top: 1px dashed #cbd5e1;
      padding-top: 20px;
    }
    .assinatura-digital-box {
      text-align: center;
      padding: 10px 12px;
    }
    .assinatura-caligrafica {
      font-family: 'Great Vibes', 'Brush Script MT', 'Segoe Script', cursive;
      font-size: 32px;
      color: #1e3a8a;
      line-height: 1.1;
      margin-bottom: 4px;
      user-select: none;
    }
    .linha-assinatura-pronta {
      border-top: 1px solid #475569;
      padding-top: 6px;
      font-size: 12.5px;
      font-weight: 700;
      color: #0f172a;
    }
    .cargo-assinatura {
      font-size: 11.5px;
      color: #64748b;
      margin-top: 2px;
    }

    .selo-autenticidade {
      background: #f0fdf4;
      border: 1px solid #86efac;
      border-radius: 8px;
      padding: 12px 14px;
      font-size: 11.5px;
      color: #14532d;
      line-height: 1.45;
    }
    .selo-titulo {
      font-weight: 700;
      font-size: 12px;
      color: #15803d;
      margin-bottom: 4px;
      display: flex;
      align-items: center;
      gap: 5px;
    }
    .codigo-hash {
      font-family: monospace;
      background: #ffffff;
      border: 1px solid #bbf7d0;
      padding: 3px 7px;
      border-radius: 4px;
      font-weight: 700;
      color: #0f172a;
      display: inline-block;
      margin: 4px 0;
    }

    @media print {
      body { background: #fff; padding: 0; }
      .toolbar-acoes { display: none !important; }
      .recibo-sheet { box-shadow: none; border: 1px solid #94a3b8; max-width: 100%; }
    }
  </style>
</head>
<body>

  <div class="toolbar-acoes">
    <button type="button" class="btn-acao btn-pdf" id="btnBaixarPdfRecibo" onclick="baixarPdfDireto()">⬇️ Baixar PDF</button>
    <button type="button" class="btn-acao btn-print" onclick="window.print()">🖨️ Imprimir</button>
    <button type="button" class="btn-acao btn-close" onclick="window.close()">✖ Fechar</button>
  </div>

  <div class="recibo-sheet" id="documentoRecibo">
    <div class="recibo-topo">
      <div>
        <h1>Recibo de Quitação</h1>
        <div class="recibo-sub">Aluguel e Condomínio • <strong>${escapeHtml(numeroRecibo)}</strong></div>
      </div>
      <div class="status-selo-topo">✅ PAGO / QUITADO</div>
    </div>

    <div class="recibo-corpo">
      <div class="partes-grid">
        <div class="parte-card">
          <div class="parte-label">Locador / Administração</div>
          <div class="parte-nome">${escapeHtml(locadorNome)}</div>
          ${cpfLocadorFmt ? `<div class="parte-detalhe">CPF: <strong>${escapeHtml(cpfLocadorFmt)}</strong></div>` : '<div class="parte-detalhe">Administração do Condomínio</div>'}
        </div>

        <div class="parte-card inquilino">
          <div class="parte-label">Locatário(a) / Pagador</div>
          <div class="parte-nome">${escapeHtml(moradorExibicao)}</div>
          <div class="parte-detalhe">Imóvel / Unidade: <strong>${escapeHtml(aptExibicao)}</strong></div>
        </div>
      </div>

      <div class="declaracao-box">
        Recebi(emos) de <strong>${escapeHtml(moradorExibicao)}</strong> a importância de <strong>${valorFormatado} (${escapeHtml(valorExtenso)})</strong>, referente à quitação integral das obrigações de aluguel e condomínio da unidade <strong>${escapeHtml(aptExibicao)}</strong>, correspondente ao mês de <strong>${escapeHtml(nomeMes)} / ${escapeHtml(anoSelect)}</strong>, dando-lhe plena e irrevogável quitação pelo valor discriminado abaixo.
      </div>

      <table class="tabela-valores">
        <thead>
          <tr>
            <th>Discriminação do Lançamento</th>
            <th class="val-col">Valor</th>
          </tr>
        </thead>
        <tbody>
          ${linhasTabelaHtml}
          <tr class="total-row">
            <td>TOTAL PAGO E QUITADO</td>
            <td class="val-col">${valorFormatado}</td>
          </tr>
        </tbody>
      </table>

      <div class="meta-pagto">
        <div class="meta-item">
          <span>Competência</span>
          <strong>${escapeHtml(nomeMes)} / ${escapeHtml(anoSelect)}</strong>
        </div>
        <div class="meta-item">
          <span>Data do Pagamento</span>
          <strong>${escapeHtml(dataFormatada)}</strong>
        </div>
        <div class="meta-item">
          <span>Forma de Pagamento</span>
          <strong>${formaPagamentoTexto}</strong>
        </div>
      </div>

      <div class="validacao-grid">
        <div class="assinatura-digital-box">
          <div class="assinatura-caligrafica">${escapeHtml(locadorNome)}</div>
          <div class="linha-assinatura-pronta">${escapeHtml(locadorNome)}</div>
          ${cpfLocadorFmt ? `<div class="cargo-assinatura">CPF: ${escapeHtml(cpfLocadorFmt)} • Locador / Administração</div>` : '<div class="cargo-assinatura">Locador / Administração do Condomínio</div>'}
        </div>

        <div class="selo-autenticidade">
          <div class="selo-titulo">🛡️ DOCUMENTO VALIDADO ELETRONICAMENTE</div>
          <div>Código de Autenticidade:</div>
          <div class="codigo-hash">${escapeHtml(numeroRecibo)}</div>
          <div>Confirmado em: <strong>${escapeHtml(dataValidacaoTexto)}</strong></div>
          <div style="margin-top: 4px; color: #166534;">
            Recibo emitido automaticamente pelo Portal do Condomínio após conferência e baixa do pagamento pela administração, dispensando assinatura física.
          </div>
        </div>
      </div>
    </div>
  </div>

  <script>
    function baixarPdfDireto() {
      var btn = document.getElementById('btnBaixarPdfRecibo');
      var el = document.getElementById('documentoRecibo');
      if (typeof html2pdf === 'undefined') {
        window.print();
        return;
      }
      btn.disabled = true;
      btn.textContent = '⏳ Gerando PDF...';
      html2pdf().set({
        margin: [10, 10, 10, 10],
        filename: ${JSON.stringify(nomeArquivoPdf)},
        image: { type: 'jpeg', quality: 0.98 },
        html2canvas: { scale: 2, useCORS: true },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
      }).from(el).save().then(function() {
        btn.disabled = false;
        btn.textContent = '⬇️ Baixar PDF';
      }).catch(function() {
        btn.disabled = false;
        btn.textContent = '⬇️ Baixar PDF';
        window.print();
      });
    }
  <\/script>
</body>
</html>`;

  janelaRecibo.document.write(htmlRecibo);
  janelaRecibo.document.close();
  return true;
}

async function gerarReciboLinha(btn) {
  const tr = btn.closest('tr');
  if (!tr) return;
  const pago = tr.querySelector('.check-pago')?.checked || false;
  if (!pago) {
    mostrarToast('Marque a unidade como "Pago" antes de emitir o recibo de quitação.', 'warning', 4800);
    return;
  }

  const inputsTexto = tr.querySelectorAll('input[type="text"]');
  const nomeApt = inputsTexto[0].value.trim();
  const morador = inputsTexto[1].value.trim();

  const valAluguel = parseFloat(tr.querySelector('.valor-aluguel')?.value) || 0;
  const valCond = parseFloat(tr.querySelector('.valor-condominio')?.value) || 0;
  const valMulta = parseFloat(tr.querySelector('.valor-multa')?.value) || 0;
  const v1 = parseFloat(tr.querySelector('.valor-1').value) || 0;
  const m1 = tr.querySelector('.modo-1')?.value || '';
  const v2 = parseFloat(tr.querySelector('.valor-2').value) || 0;
  const m2 = tr.querySelector('.modo-2')?.value || '';
  const vTotal = parseFloat(tr.querySelector('.valor-total').value) || 0;
  const somaPagto = Math.round((v1 + v2) * 100) / 100;
  const valorTotalParaRecibo = somaPagto > 0 ? somaPagto : vTotal;

  if (valorTotalParaRecibo <= 0) {
    mostrarToast('Informe um valor pago maior que zero antes de emitir o recibo.', 'warning', 4800);
    return;
  }

  const dataInput = tr.querySelector('input[type="date"]').value;
  if (!dataInput) {
    mostrarToast('Preencha a Data de Pagamento antes de emitir o recibo de quitação.', 'warning', 4800);
    return;
  }

  if (vTotal > 0 && somaPagto > 0 && (somaPagto + 0.01) < vTotal) {
    const prosseguirParcial = confirm(
      `Atenção: o valor pago informado (${formatarMoeda(somaPagto)}) é MENOR que o Total da unidade (${formatarMoeda(vTotal)}).\n\n` +
      `Deseja emitir o recibo mesmo assim com o valor de ${formatarMoeda(somaPagto)}?`
    );
    if (!prosseguirParcial) return;
  }

  // Se houver alteração ainda não gravada (ex.: marcou "Pago?" agora), salva no Supabase antes de emitir
  if (tr.getAttribute('data-dirty') === '1' || !tr.getAttribute('data-id') || timerAutoSave) {
    const salvou = await salvarEstadoImediato();
    if (!salvou) {
      mostrarToast('Não foi possível emitir o recibo porque houve erro ao salvar as alterações na nuvem.', 'error', 5500);
      return;
    }
  }

  const mesIndex = document.getElementById('mesSelect').value;
  const anoSelect = document.getElementById('anoSelect').value;

  const benefPixAdmin = document.getElementById('beneficiarioPixGlobal')?.value.trim() || beneficiarioPixAtualGlobal || '';
  const locNomeAdmin = document.getElementById('locadorNomeGlobal')?.value.trim() || locadorNomeAtualGlobal || 'Administração';
  const locCpfAdmin = formatarCpfBR(document.getElementById('locadorCpfGlobal')?.value.trim() || locadorCpfAtualGlobal || '');

  const abriu = abrirJanelaRecibo(
    nomeApt, morador, valorTotalParaRecibo, dataInput, nomesMeses[mesIndex], anoSelect,
    valAluguel, valCond, valMulta,
    {
      pago: true,
      modo1: m1,
      valor1: v1,
      modo2: m2,
      valor2: v2,
      locador: locNomeAdmin,
      cpfLocador: locCpfAdmin,
      beneficiarioPix: benefPixAdmin,
      atualizadoEm: tr.getAttribute('data-atualizadoem') || '',
      multaAtraso: parseFloat(tr.getAttribute('data-multaatraso')) || 0,
      pctMultaAtraso: parseFloat(tr.getAttribute('data-pctmultaatraso')) || 0,
      diasAtraso: parseInt(tr.getAttribute('data-diasatraso'), 10) || 0,
      acrescimoPix: parseFloat(tr.getAttribute('data-acrescimopix')) || 0
    }
  );

  if (!abriu) return;

  const checkImpresso = tr.querySelector('.check-impresso');
  if (checkImpresso && !checkImpresso.checked) {
    checkImpresso.checked = true;
    tr.setAttribute('data-dirty', '1');
    atualizarStatusImpresso(checkImpresso);
    agendarSalvar();
  }
}

async function duplicarParaMesesSeguintes() {
  const ano = parseInt(document.getElementById('anoSelect').value, 10);
  const mesIndex = parseInt(document.getElementById('mesSelect').value, 10);
  const salvouOrigem = await salvarEstadoImediato();
  if (!salvouOrigem) {
    mostrarToast('Corrija e salve as alterações do mês atual antes de copiar para os próximos meses.', 'warning', 5500);
    return;
  }

  const chaveAtual = ObterChaveAtual();
  const [resU, resC] = await Promise.all([
    supabaseClient.from('unidades_mensais').select('*').eq('chave_mes', chaveAtual),
    supabaseClient.from('contas_mensais').select('*').eq('chave_mes', chaveAtual)
  ]);
  if (resU.error) { mostrarToast('Erro ao ler unidades do mês: ' + resU.error.message, 'error'); return; }
  if (resC.error) { mostrarToast('Erro ao ler contas do mês: ' + resC.error.message, 'error'); return; }

  const unidadesOrigem = resU.data || [];
  const contasOrigem = resC.data || [];

  if (unidadesOrigem.length === 0) {
    mostrarToast("Não há imóveis cadastrados neste mês para copiar.", 'warning');
    return;
  }

  const destinos = [];
  if (mesIndex === 11) {
    destinos.push({ ano: ano + 1, mesIdx: 0, offsetMeses: 1 });
  } else {
    for (let m = mesIndex + 1; m < 12; m++) {
      destinos.push({ ano, mesIdx: m, offsetMeses: m - mesIndex });
    }
  }

  const nomeMesAtual = nomesMeses[mesIndex];
  const textoDestino = mesIndex === 11
    ? `Janeiro de ${ano + 1}`
    : `os meses SEGUINTES de ${ano} (${nomesMeses[mesIndex + 1]} a Dezembro)`;

  if (!confirm(
    `Copiar imóveis e contas de ${nomeMesAtual}/${ano} para ${textoDestino}?\n\n` +
    `Segurança ativada: unidades ou contas que JÁ existem (pagas, em análise ou editadas) NÃO serão apagadas nem sobrescritas.`
  )) return;

  setStatusSync('sync-saving', '⏳ Copiando com segurança...');

  let unidadesCriadas = 0;
  let unidadesPreservadas = 0;
  let contasCriadas = 0;
  let contasPreservadas = 0;

  try {
    for (const dest of destinos) {
      const chaveDestino = `${dest.ano}_${dest.mesIdx}`;

      const [resExistU, resExistC] = await Promise.all([
        supabaseClient.from('unidades_mensais').select('apt').eq('chave_mes', chaveDestino),
        supabaseClient.from('contas_mensais').select('nome').eq('chave_mes', chaveDestino)
      ]);
      if (resExistU.error) throw resExistU.error;
      if (resExistC.error) throw resExistC.error;

      const aptsExistentes = new Set((resExistU.data || []).map(r => String(r.apt || '').trim().toLowerCase()));
      const contasExistentes = new Set((resExistC.data || []).map(r => String(r.nome || '').trim().toLowerCase()));

      const novasUnidades = [];
      unidadesOrigem.forEach(item => {
        const keyApt = String(item.apt || '').trim().toLowerCase();
        if (!keyApt || keyApt === 'sem_nome') return;
        if (aptsExistentes.has(keyApt)) {
          unidadesPreservadas++;
          return;
        }
        aptsExistentes.add(keyApt);
        const baseSemMulta = ((parseFloat(item.valor_aluguel) || 0) + (parseFloat(item.valor_condominio) || 0)) > 0
          ? ((parseFloat(item.valor_aluguel) || 0) + (parseFloat(item.valor_condominio) || 0))
          : Math.max((parseFloat(item.valor) || 0) - (parseFloat(item.valor_multa) || 0) - (parseFloat(item.multa_atraso) || 0) - (parseFloat(item.acrescimo_pix) || 0), 0);

        const row = {
          chave_mes: chaveDestino,
          apt: item.apt,
          morador: item.morador,
          inscricao_iptu: item.inscricao_iptu || '',
          valor_aluguel: item.valor_aluguel || 0,
          valor_condominio: item.valor_condominio || 0,
          valor_multa: 0,
          valor: baseSemMulta,
          valor1: baseSemMulta,
          modo1: '',
          valor2: 0,
          modo2: '',
          data_pagto: '',
          pago: false,
          impresso: false,
          nome_pix1: '',
          nome_pix2: '',
          comprovante_url1: '',
          comprovante_url2: '',
          status_pix: 'pendente',
          obs_pix: ''
        };
        if (schemaMultaAtrasoDisponivel) {
          row.multa_atraso = 0;
          row.pct_multa_atraso = 0;
          row.dias_atraso = 0;
          row.isentar_multa_atraso = false;
        }
        if (schemaEnviadoEmDisponivel) {
          row.enviado_em = null;
        }
        if (schemaAcrescimoPixUnidadeDisponivel) {
          row.acrescimo_pix = 0;
        }
        novasUnidades.push(row);
      });

      if (novasUnidades.length > 0) {
        const { error: errInsU } = await supabaseClient
          .from('unidades_mensais')
          .upsert(novasUnidades, { onConflict: 'chave_mes,apt', ignoreDuplicates: true });
        if (errInsU) throw errInsU;
        unidadesCriadas += novasUnidades.length;
      }

      if (contasOrigem.length > 0) {
        const novasContas = [];
        contasOrigem.forEach(item => {
          const keyNome = String(item.nome || '').trim().toLowerCase();
          if (!keyNome) return;
          if (contasExistentes.has(keyNome)) {
            contasPreservadas++;
            return;
          }
          contasExistentes.add(keyNome);
          let novaData = '';
          if (item.data_vencimento) {
            const partes = item.data_vencimento.split('-');
            if (partes.length === 3) {
              const anoOrig = parseInt(partes[0], 10);
              const mesOrig = parseInt(partes[1], 10);
              const diaOrig = parseInt(partes[2], 10);
              let novoMes = mesOrig + dest.offsetMeses;
              let novoAno = anoOrig;
              while (novoMes > 12) { novoMes -= 12; novoAno += 1; }
              const ultimoDia = new Date(novoAno, novoMes, 0).getDate();
              const diaDest = diaOrig > ultimoDia ? ultimoDia : diaOrig;
              novaData = `${novoAno}-${String(novoMes).padStart(2, '0')}-${String(diaDest).padStart(2, '0')}`;
            }
          }
          novasContas.push({ chave_mes: chaveDestino, nome: item.nome, valor: 0, data_vencimento: novaData, pago: false });
        });

        if (novasContas.length > 0) {
          const { error: errInsC } = await supabaseClient.from('contas_mensais').insert(novasContas);
          if (errInsC) throw errInsC;
          contasCriadas += novasContas.length;
        }
      }
    }

    setStatusSync('sync-ok', '☁️ Copiado com segurança!');
    mostrarToast(
      `✅ Cópia concluída sem apagar dados existentes!\n` +
      `Imóveis adicionados: ${unidadesCriadas} (preservados: ${unidadesPreservadas})\n` +
      `Contas adicionadas: ${contasCriadas} (preservadas: ${contasPreservadas})`,
      'success',
      6000
    );
  } catch (err) {
    setStatusSync('sync-err', '⚠️ Erro ao copiar');
    mostrarToast('Erro ao copiar: ' + err.message, 'error', 6000);
  }
}

function imprimirRelatorioPix() {
  const mesIndex = document.getElementById('mesSelect').value;
  const ano = document.getElementById('anoSelect').value;
  const nomeMes = nomesMeses[mesIndex];
  const linhas = Array.from(document.querySelectorAll('#tabelaCorpoComprovantes tr')).filter(tr => tr.querySelectorAll('td').length >= 4);

  if (linhas.length === 0) {
    mostrarToast('Não há comprovantes Pix anexados neste mês.');
    return;
  }

  const janelaRelatorio = window.open('', '_blank', 'width=900,height=700');
  if (!janelaRelatorio) {
    mostrarToast('O navegador bloqueou a janela de impressão. Permita pop-ups para este site.', 'warning');
    return;
  }
  let html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Relatório Pix - ${nomeMes}/${ano}</title>
    <style>
      body { font-family: Arial, sans-serif; padding: 20px; color: #333; }
      h2 { text-align: center; color: #2c3e50; }
      table { width: 100%; border-collapse: collapse; margin-top: 20px; }
      th, td { border: 1px solid #ccc; padding: 10px; text-align: left; font-size: 14px; }
      th { background-color: #34495e; color: white; }
      tr:nth-child(even) { background-color: #f9f9f9; }
      @media print { button { display: none; } }
    </style></head><body>
    <h2>Relatório de Comprovantes Pix - ${nomeMes} / ${ano}</h2>
    <table><thead><tr><th>Unidade</th><th>Morador</th><th>Data</th><th>Valor Pix</th></tr></thead><tbody>`;

  let totalPixRelatorio = 0;
  linhas.forEach(linha => {
    const colunas = linha.querySelectorAll('td');
    const apt = colunas[0].innerText;
    const morador = colunas[1].innerText;
    const data = colunas[2].innerText;
    const valorTexto = colunas[3].innerText;
    const valorNum = parseFloat(valorTexto.replace(/[^\d,-]/g, '').replace(',', '.')) || 0;
    totalPixRelatorio += valorNum;

    html += `<tr><td>${escapeHtml(apt)}</td><td>${escapeHtml(morador)}</td><td>${escapeHtml(data)}</td><td style="font-weight:bold;color:#27ae60;">${escapeHtml(valorTexto)}</td></tr>`;
  });

  html += `</tbody><tfoot><tr><td colspan="3" style="text-align:right;font-weight:bold;">TOTAL EM PIX:</td>
    <td style="font-weight:bold;color:#27ae60;">${formatarMoeda(totalPixRelatorio)}</td></tr></tfoot></table>
    <div style="text-align:center;margin-top:20px;"><button onclick="window.print()" style="padding:10px 20px;font-size:16px;cursor:pointer;background:#27ae60;color:#fff;border:none;border-radius:4px;">🖨️ Imprimir / Salvar PDF</button></div></body></html>`;

  janelaRelatorio.document.write(html);
  janelaRelatorio.document.close();
}

function exportarResumoPDF() {
  const mesIndex = document.getElementById('mesSelect').value;
  const ano = document.getElementById('anoSelect').value;
  const nomeMes = nomesMeses[mesIndex];
  const elemento = document.getElementById('abaResumo');
  const titulo = document.getElementById('tituloResumo');
  const botao = document.getElementById('btnExportarResumo');

  const tituloOriginal = titulo.textContent;
  titulo.textContent = `Balanço Financeiro - ${nomeMes} / ${ano}`;
  botao.style.display = 'none';

  html2pdf().set({
    margin: [10, 10, 10, 10],
    filename: `Balanco_Financeiro_${nomeMes}_${ano}.pdf`,
    image: { type: 'jpeg', quality: 0.98 },
    html2canvas: { scale: 2 },
    jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
  }).from(elemento).save().then(() => {
    titulo.textContent = tituloOriginal;
    botao.style.display = 'inline-block';
  });
}

function gerarPDF() {
  const mesIndex = document.getElementById('mesSelect').value;
  const ano = document.getElementById('anoSelect').value;
  const nomeMes = nomesMeses[mesIndex];

  const conteudos = ['abaAlugueis', 'abaGastos', 'abaContas', 'abaComprovantes', 'abaResumo'];
  conteudos.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'block';
  });

  html2pdf().set({
    margin: [10, 10, 10, 10],
    filename: `Relatorio_Aluguel_${nomeMes}_${ano}.pdf`,
    image: { type: 'jpeg', quality: 0.98 },
    html2canvas: { scale: 2 },
    jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
  }).from(document.getElementById('areaRelatorio')).save().then(() => {
    conteudos.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = '';
    });
    const abaAtiva = document.querySelector('.tab-button.active');
    if (abaAtiva) {
      const matchResult = abaAtiva.getAttribute('onclick').match(/'([^']+)'/);
      if (matchResult) abrirAba(matchResult[1], abaAtiva);
    }
  });
}


// =====================================================================
// CONTRATOS POR APARTAMENTO E REGIMENTO INTERNO
// =====================================================================

const MAX_TAMANHO_DOCUMENTO_MB = 10;
let listaDocumentosCache = [];

function atualizarSelectUnidadesContrato() {
  const select = document.getElementById('contratoAptSelect');
  if (!select) return;

  const mapa = new Map();

  (listaPerfisCache || []).forEach(p => {
    if (p.role === 'morador' && p.apt) {
      mapa.set(p.apt.trim().toLowerCase(), { apt: p.apt.trim(), morador: p.morador || '' });
    }
  });

  document.querySelectorAll('#tabelaCorpoUnidades tr').forEach(tr => {
    const inputs = tr.querySelectorAll('input[type="text"]');
    const apt = inputs[0]?.value.trim();
    const morador = inputs[1]?.value.trim() || '';
    if (apt && !mapa.has(apt.toLowerCase())) {
      mapa.set(apt.toLowerCase(), { apt, morador });
    }
  });

  const anterior = select.value;
  select.innerHTML = '';

  if (mapa.size === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '(Nenhuma unidade cadastrada)';
    select.appendChild(opt);
    return;
  }

  mapa.forEach(item => {
    const opt = document.createElement('option');
    opt.value = item.apt;
    opt.textContent = item.morador ? `${item.apt} — ${item.morador}` : item.apt;
    if (item.apt === anterior) opt.selected = true;
    select.appendChild(opt);
  });
}

async function carregarDocumentosAdmin() {
  const { data, error } = await supabaseClient
    .from('documentos_condominio')
    .select('*')
    .order('apt', { ascending: true });

  if (!error) {
    listaDocumentosCache = data || [];
  }

  atualizarSelectUnidadesContrato();
  renderizarDocumentosAdmin();
}

function renderizarDocumentosAdmin() {
  const boxReg = document.getElementById('adminStatusRegimento');
  const tbody = document.getElementById('tabelaCorpoContratos');

  const regimento = (listaDocumentosCache || []).find(d => d.tipo === 'regimento');
  if (boxReg) {
    if (regimento) {
      const dataFmt = regimento.atualizado_em
        ? new Date(regimento.atualizado_em).toLocaleDateString('pt-BR')
        : '-';
      boxReg.innerHTML = `
        <div style="color: #1e8449; font-weight: bold; margin-bottom: 8px;">
          ✅ Regimento Interno ativo (atualizado em ${dataFmt})
        </div>
        <div class="acoes-cell">
          <button type="button" class="btn-copy" style="padding: 6px 12px; font-size: 12px;"
            onclick="visualizarArquivoStorage('${escapeJsAttr(regimento.arquivo_url)}', 'Regimento Interno do Condomínio', 'documentos')">
            👁️ Visualizar Regimento
          </button>
          <button type="button" class="btn-danger" style="padding: 6px 12px; font-size: 12px;"
            onclick="excluirDocumentoCondominio(${regimento.id})">
            Excluir
          </button>
        </div>
      `;
    } else {
      boxReg.innerHTML = '<span style="color: #7f8c8d;">Nenhum regimento interno anexado ainda.</span>';
    }
  }

  if (!tbody) return;
  const contratos = (listaDocumentosCache || []).filter(d => d.tipo === 'contrato');
  tbody.innerHTML = '';

  if (contratos.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color:#7f8c8d; padding:16px;">Nenhum contrato anexado ainda.</td></tr>';
    return;
  }

  contratos.forEach(c => {
    const perf = buscarPerfilMoradorPorApt(c.apt);
    const nomeMorador = perf?.morador || '-';
    const dataFmt = c.atualizado_em
      ? new Date(c.atualizado_em).toLocaleDateString('pt-BR')
      : '-';

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${escapeHtml(c.apt)}</strong></td>
      <td>${escapeHtml(nomeMorador)}</td>
      <td>${escapeHtml(c.titulo || 'Contrato de Locação')}</td>
      <td>${dataFmt}</td>
      <td>
        <div class="acoes-cell">
          <button type="button" class="btn-copy" style="padding: 5px 10px; font-size: 11px;"
            onclick="visualizarArquivoStorage('${escapeJsAttr(c.arquivo_url)}', 'Contrato — Unidade ${escapeJsAttr(c.apt)}', 'documentos')">
            👁️ Ver Contrato
          </button>
          <button type="button" class="btn-danger" style="padding: 5px 10px; font-size: 11px;"
            onclick="excluirDocumentoCondominio(${c.id})">
            Excluir
          </button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function salvarRegimentoInterno(event) {
  event.preventDefault();
  const input = document.getElementById('arquivoRegimentoInput');
  const file = input?.files?.[0];
  const btn = document.getElementById('btnSalvarRegimento');
  if (!file) return;

  if (file.size > MAX_TAMANHO_DOCUMENTO_MB * 1024 * 1024) {
    mostrarToast(`Arquivo muito grande. O limite máximo é de ${MAX_TAMANHO_DOCUMENTO_MB} MB.`);
    return;
  }

  btn.disabled = true;
  btn.textContent = '⏳ Enviando Regimento...';

  try {
    const anterior = (listaDocumentosCache || []).find(d => d.tipo === 'regimento');
    const ext = file.name.split('.').pop();
    const caminho = `regimento/regimento_interno_${Date.now()}.${ext}`;

    const { error: upErr } = await supabaseClient.storage
      .from('documentos')
      .upload(caminho, file, { upsert: true });
    if (upErr) throw upErr;

    const { error: dbErr } = await supabaseClient
      .from('documentos_condominio')
      .upsert(
        {
          tipo: 'regimento',
          apt: 'TODOS',
          titulo: 'Regimento Interno do Condomínio',
          arquivo_url: caminho,
          atualizado_em: new Date().toISOString()
        },
        { onConflict: 'tipo,apt' }
      );
    if (dbErr) throw dbErr;

    if (anterior && anterior.arquivo_url && anterior.arquivo_url !== caminho) {
      await supabaseClient.storage.from('documentos').remove([anterior.arquivo_url]);
    }

    limparDropzone(input.id);
    await carregarDocumentosAdmin();
    mostrarToast('✅ Regimento Interno salvo! Já está disponível para todos os inquilinos.');
  } catch (err) {
    mostrarToast('Erro ao salvar Regimento Interno: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '📤 Anexar / Atualizar Regimento Interno';
  }
}

async function salvarContratoUnidade(event) {
  event.preventDefault();
  const apt = document.getElementById('contratoAptSelect')?.value.trim();
  const titulo = document.getElementById('contratoTituloInput')?.value.trim() || `Contrato de Locação — ${apt}`;
  const input = document.getElementById('arquivoContratoInput');
  const file = input?.files?.[0];
  const btn = document.getElementById('btnSalvarContrato');

  if (!apt || !file) {
    mostrarToast('Selecione o apartamento e o arquivo do contrato.');
    return;
  }

  if (file.size > MAX_TAMANHO_DOCUMENTO_MB * 1024 * 1024) {
    mostrarToast(`Arquivo muito grande. O limite máximo é de ${MAX_TAMANHO_DOCUMENTO_MB} MB.`);
    return;
  }

  btn.disabled = true;
  btn.textContent = '⏳ Salvando contrato...';

  try {
    const anterior = (listaDocumentosCache || []).find(
      d => d.tipo === 'contrato' && d.apt.trim().toLowerCase() === apt.toLowerCase()
    );
    const ext = file.name.split('.').pop();
    const caminho = `${apt}/contrato_${Date.now()}.${ext}`;

    const { error: upErr } = await supabaseClient.storage
      .from('documentos')
      .upload(caminho, file, { upsert: true });
    if (upErr) throw upErr;

    const { error: dbErr } = await supabaseClient
      .from('documentos_condominio')
      .upsert(
        {
          tipo: 'contrato',
          apt,
          titulo,
          arquivo_url: caminho,
          atualizado_em: new Date().toISOString()
        },
        { onConflict: 'tipo,apt' }
      );
    if (dbErr) throw dbErr;

    if (anterior && anterior.arquivo_url && anterior.arquivo_url !== caminho) {
      await supabaseClient.storage.from('documentos').remove([anterior.arquivo_url]);
    }

    document.getElementById('contratoTituloInput').value = '';
    limparDropzone(input.id);
    await carregarDocumentosAdmin();
    mostrarToast(`✅ Contrato da unidade ${apt} salvo com sucesso! Somente o inquilino desta unidade poderá visualizá-lo.`);
  } catch (err) {
    mostrarToast('Erro ao salvar contrato: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '📤 Salvar Contrato da Unidade';
  }
}

async function excluirDocumentoCondominio(id) {
  if (!confirm('Deseja excluir este documento permanentemente?')) return;

  const doc = (listaDocumentosCache || []).find(d => d.id === id);
  if (doc && doc.arquivo_url) {
    await supabaseClient.storage.from('documentos').remove([doc.arquivo_url]);
  }

  const { error } = await supabaseClient
    .from('documentos_condominio')
    .delete()
    .eq('id', id);

  if (!error) {
    await carregarDocumentosAdmin();
  }
}

async function carregarDocumentosMorador() {
  const boxReg = document.getElementById('moradorBoxRegimento');
  const boxCon = document.getElementById('moradorBoxContrato');
  if (!boxReg || !boxCon) return;

  const { data, error } = await supabaseClient
    .from('documentos_condominio')
    .select('*');

  if (error) {
    boxReg.innerHTML = '<span style="color:#c0392b; font-size:13px;">Erro ao carregar documentos.</span>';
    boxCon.innerHTML = '';
    return;
  }

  const docs = data || [];
  const regimento = docs.find(d => d.tipo === 'regimento');
  const contrato = docs.find(d => d.tipo === 'contrato');

  if (regimento && regimento.arquivo_url) {
    boxReg.innerHTML = `
      <button type="button" class="btn-copy" style="padding: 11px 18px; font-size: 14px;"
        onclick="visualizarArquivoStorage('${escapeJsAttr(regimento.arquivo_url)}', 'Regimento Interno do Condomínio', 'documentos')">
        👁️ Visualizar / Baixar Regimento Interno
      </button>
    `;
  } else {
    boxReg.innerHTML = '<span style="color: #7f8c8d; font-size: 13px;">A administração ainda não anexou o regimento interno.</span>';
  }

  if (contrato && contrato.arquivo_url) {
    boxCon.innerHTML = `
      <div style="font-size: 13px; color: #2c3e50; margin-bottom: 10px;">
        <strong>${escapeHtml(contrato.titulo || 'Contrato de Locação')}</strong> (Unidade ${escapeHtml(contrato.apt)})
      </div>
      <button type="button" class="btn-add" style="padding: 11px 18px; font-size: 14px;"
        onclick="visualizarArquivoStorage('${escapeJsAttr(contrato.arquivo_url)}', 'Meu Contrato — Unidade ${escapeJsAttr(contrato.apt)}', 'documentos')">
        👁️ Visualizar / Baixar Meu Contrato
      </button>
    `;
  } else {
    boxCon.innerHTML = '<span style="color: #7f8c8d; font-size: 13px;">Nenhum contrato anexado para sua unidade ainda.</span>';
  }
}




// =====================================================================
// REGRA AUTOMÁTICA DE VENCIMENTO, MULTA (10% / 20%), AVISO E WHATSAPP
// =====================================================================

const TEMPLATES_WPP_PADRAO = {
  perto: `Olá {nome}! Tudo bem?

Lembrete amigável: o pagamento da unidade *{unidade}* referente a *{mes}* vence em *{vencimento}* ({prazo}).

💰 *Valor:* {base}{extras_bloco}
🔑 *Pix:* {pix} ({favorecido})

Conforme regra contratual, após o vencimento incide multa:
• Até 5 dias de atraso (até {limite10}): *10,00%* (Total: {total10})
• Superior a 5 dias (a partir de {inicio20}): *20,00%* (Total: {total20})

Você pode informar o pagamento e enviar o comprovante pelo portal:
{link}`,

  hoje: `Olá {nome}! Tudo bem?

Passando para lembrar que o pagamento da unidade *{unidade}* referente a *{mes}* *vence HOJE ({vencimento})*.

💰 *Valor:* {base}{extras_bloco}
🔑 *Pix:* {pix} ({favorecido})

Evite acréscimos após o vencimento:
• Até 5 dias de atraso (até {limite10}): multa de *10,00%* (Total: {total10})
• Superior a 5 dias (a partir de {inicio20}): multa de *20,00%* (Total: {total20})

Envie o comprovante pelo portal:
{link}`,

  atraso10: `Olá {nome}! Tudo bem?

Identificamos que o pagamento da unidade *{unidade}* referente a *{mes}* (vencimento em {vencimento}) está em atraso há *{dias} dia(s)*.

Conforme cláusula contratual (atraso de até 5 dias — multa de *10,00%*):
• Valor base (Alug. + Cond.): {base}{extras_linha}
• Multa por atraso (10,00%): *{multa}*
• *Total atualizado: {total}*

⚠️ Atenção: para atraso superior a 5 dias (a partir de {inicio20}), a multa passa para *20,00%* (Total: {total20}).

🔑 *Pix:* {pix} ({favorecido})
Envie o comprovante pelo portal:
{link}`,

  atraso20: `Olá {nome}!

Consta em aberto o pagamento da unidade *{unidade}* referente a *{mes}* (vencimento em {vencimento}), com *{dias} dia(s)* de atraso.

Conforme cláusula contratual (atraso superior a 5 dias — multa de *20,00%*):
• Valor base (Alug. + Cond.): {base}{extras_linha}
• Multa por atraso (20,00%): *{multa}*
• *Total atualizado: {total}*

🔑 *Pix:* {pix} ({favorecido})
Regularize e anexe o comprovante pelo portal:
{link}`
};

function obterTemplatesWhatsappCobranca() {
  try {
    const salvos = JSON.parse(localStorage.getItem(CHAVE_LOCAL_TEMPLATES_WPP) || '{}') || {};
    return {
      perto: (salvos.perto || '').trim() || TEMPLATES_WPP_PADRAO.perto,
      hoje: (salvos.hoje || '').trim() || TEMPLATES_WPP_PADRAO.hoje,
      atraso10: (salvos.atraso10 || '').trim() || TEMPLATES_WPP_PADRAO.atraso10,
      atraso20: (salvos.atraso20 || '').trim() || TEMPLATES_WPP_PADRAO.atraso20
    };
  } catch (e) {
    return { ...TEMPLATES_WPP_PADRAO };
  }
}

function preencherCamposModelosWhatsappCobranca() {
  const t = obterTemplatesWhatsappCobranca();
  const elP = document.getElementById('tplMsgPerto');
  const elH = document.getElementById('tplMsgHoje');
  const el10 = document.getElementById('tplMsg10');
  const el20 = document.getElementById('tplMsg20');
  if (elP) elP.value = t.perto;
  if (elH) elH.value = t.hoje;
  if (el10) el10.value = t.atraso10;
  if (el20) el20.value = t.atraso20;
}

function salvarModelosWhatsappCobranca() {
  const obj = {
    perto: document.getElementById('tplMsgPerto')?.value.trim() || TEMPLATES_WPP_PADRAO.perto,
    hoje: document.getElementById('tplMsgHoje')?.value.trim() || TEMPLATES_WPP_PADRAO.hoje,
    atraso10: document.getElementById('tplMsg10')?.value.trim() || TEMPLATES_WPP_PADRAO.atraso10,
    atraso20: document.getElementById('tplMsg20')?.value.trim() || TEMPLATES_WPP_PADRAO.atraso20
  };
  localStorage.setItem(CHAVE_LOCAL_TEMPLATES_WPP, JSON.stringify(obj));
  mostrarToast('✅ Textos personalizados do WhatsApp salvos!');
}

function restaurarModelosWhatsappCobranca() {
  localStorage.removeItem(CHAVE_LOCAL_TEMPLATES_WPP);
  preencherCamposModelosWhatsappCobranca();
  mostrarToast('↩️ Textos padrão restaurados!', 'info');
}

function obterDataHojeSP() {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric', month: '2-digit', day: '2-digit'
    });
    const parts = fmt.formatToParts(new Date());
    const ano = Number(parts.find(p => p.type === 'year').value);
    const mesIdx = Number(parts.find(p => p.type === 'month').value) - 1;
    const dia = Number(parts.find(p => p.type === 'day').value);
    return {
      ano,
      mesIdx,
      dia,
      iso: `${ano}-${String(mesIdx + 1).padStart(2, '0')}-${String(dia).padStart(2, '0')}`,
      dataBR: `${String(dia).padStart(2, '0')}/${String(mesIdx + 1).padStart(2, '0')}/${ano}`
    };
  } catch (e) {
    const n = new Date();
    const ano = n.getFullYear();
    const mesIdx = n.getMonth();
    const dia = n.getDate();
    return {
      ano,
      mesIdx,
      dia,
      iso: `${ano}-${String(mesIdx + 1).padStart(2, '0')}-${String(dia).padStart(2, '0')}`,
      dataBR: `${String(dia).padStart(2, '0')}/${String(mesIdx + 1).padStart(2, '0')}/${ano}`
    };
  }
}

function obterChaveMesHojeSP() {
  const h = obterDataHojeSP();
  return `${h.ano}_${h.mesIdx}`;
}

function diffDiasIso(dataIsoA, dataIsoB) {
  const pA = String(dataIsoA || '').split('-').map(Number);
  const pB = String(dataIsoB || '').split('-').map(Number);
  if (pA.length !== 3 || pB.length !== 3 || pA.some(isNaN) || pB.some(isNaN)) return 0;
  const utcA = Date.UTC(pA[0], pA[1] - 1, pA[2]);
  const utcB = Date.UTC(pB[0], pB[1] - 1, pB[2]);
  return Math.round((utcA - utcB) / 86400000);
}

function somarDiasIso(dataIso, dias) {
  const p = String(dataIso || '').split('-').map(Number);
  if (p.length !== 3 || p.some(isNaN)) return dataIso;
  const dt = new Date(Date.UTC(p[0], p[1] - 1, p[2] + dias));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function atualizarCamposConfigVencimentoUI() {
  const elDv = document.getElementById('cobrancaDiaVencimento');
  const elDa = document.getElementById('cobrancaDiaInicioAviso');
  const elIm = document.getElementById('cobrancaInicioMes');
  const elIa = document.getElementById('cobrancaInicioAno');
  const elResumo = document.getElementById('cobrancaResumoVigencia');
  if (elDv) elDv.value = configVencimentoAtual.diaVencimento;
  if (elDa) elDa.value = configVencimentoAtual.diaInicioAviso;
  if (elIm) elIm.value = String(normalizarMesIdx(configVencimentoAtual.inicioMultaMes, INICIO_MULTA_MES_PADRAO));
  if (elIa) elIa.value = String(configVencimentoAtual.inicioMultaAno || INICIO_MULTA_ANO_PADRAO);
  if (elResumo) elResumo.textContent = formatarInicioVigenciaMulta(configVencimentoAtual);
}

function atualizarConfigVencimentoAPartirBanco(cfgGlobal = {}, cfgMes = {}) {
  const temColuna = ('dia_vencimento' in cfgGlobal) || ('dia_vencimento' in cfgMes);
  const temVigencia = ('inicio_multa_ano' in cfgGlobal) || ('inicio_multa_ano' in cfgMes);
  if (temColuna) {
    schemaConfigVencimentoDisponivel = true;
    const dv = Math.min(Math.max(parseInt(cfgGlobal.dia_vencimento || cfgMes.dia_vencimento, 10) || DIA_VENCIMENTO_PADRAO, 1), 31);
    const da = Math.min(Math.max(parseInt(cfgGlobal.dia_inicio_aviso || cfgMes.dia_inicio_aviso, 10) || DIA_INICIO_AVISO_PADRAO, 1), dv);
    let ia = configVencimentoAtual.inicioMultaAno;
    let im = configVencimentoAtual.inicioMultaMes;
    if (temVigencia) {
      schemaVigenciaMultaDisponivel = true;
      ia = Math.min(Math.max(parseInt(cfgGlobal.inicio_multa_ano || cfgMes.inicio_multa_ano, 10) || INICIO_MULTA_ANO_PADRAO, 2024), 2100);
      const mesBanco = cfgGlobal.inicio_multa_mes !== undefined && cfgGlobal.inicio_multa_mes !== null
        ? cfgGlobal.inicio_multa_mes
        : cfgMes.inicio_multa_mes;
      im = normalizarMesIdx(mesBanco, INICIO_MULTA_MES_PADRAO);
    }
    configVencimentoAtual = { diaVencimento: dv, diaInicioAviso: da, inicioMultaAno: ia, inicioMultaMes: im };
    localStorage.setItem(CHAVE_LOCAL_CONFIG_VENC, JSON.stringify(configVencimentoAtual));
  }

  atualizarCamposConfigVencimentoUI();
}

function calcularMultaAtrasoUnidade(u = {}, chaveMes = '', cfg = configVencimentoAtual) {
  const chave = String(chaveMes || u.chave_mes || obterChaveMesHojeSP());
  const partesChave = chave.split('_').map(Number);
  const ano = partesChave[0] || obterDataHojeSP().ano;
  const mesIdx = (partesChave[1] !== undefined && !isNaN(partesChave[1])) ? partesChave[1] : obterDataHojeSP().mesIdx;
  const ultimoDia = new Date(ano, mesIdx + 1, 0).getDate();

  const diaVencCfg = Math.min(Math.max(parseInt(cfg.diaVencimento, 10) || DIA_VENCIMENTO_PADRAO, 1), 31);
  const diaAvisoCfg = Math.min(Math.max(parseInt(cfg.diaInicioAviso, 10) || DIA_INICIO_AVISO_PADRAO, 1), diaVencCfg);

  const diaVenc = Math.min(diaVencCfg, ultimoDia);
  const diaAviso = Math.min(diaAvisoCfg, diaVenc);

  const mm = String(mesIdx + 1).padStart(2, '0');
  const ddV = String(diaVenc).padStart(2, '0');
  const ddA = String(diaAviso).padStart(2, '0');
  const dataVencIso = `${ano}-${mm}-${ddV}`;
  const dataInicioAvisoIso = `${ano}-${mm}-${ddA}`;
  const dataVencBR = formatarDataBR(dataVencIso);

  const dataLimite10Iso = somarDiasIso(dataVencIso, 5);
  const dataInicio20Iso = somarDiasIso(dataVencIso, 6);
  const dataLimite10BR = formatarDataBR(dataLimite10Iso);
  const dataInicio20BR = formatarDataBR(dataInicio20Iso);

  const hoje = obterDataHojeSP();
  const statusPix = u.status_pix || 'pendente';
  const pago = !!u.pago;
  const isEmAnalise = !pago && statusPix === 'em_analise';
  const isentar = !!u.isentar_multa_atraso;

  // Em análise: usa data REAL do envio no servidor (enviado_em) para impedir data retroativa.
  // Se o comprovante bancário provar pagamento no prazo, o admin pode isentar manualmente.
  const dataPagtoInformadaIso = /^\d{4}-\d{2}-\d{2}$/.test(String(u.data_pagto || '').trim())
    ? String(u.data_pagto).trim()
    : '';
  const dataEnvioIso = isEmAnalise
    ? (extrairDataIsoSP(u.enviado_em || u.atualizado_em) || hoje.iso)
    : '';
  const divergenciaData = !!(isEmAnalise && dataPagtoInformadaIso && dataEnvioIso && dataPagtoInformadaIso < dataEnvioIso);

  let dataRef = hoje.iso;
  if (isEmAnalise) {
    dataRef = dataEnvioIso || hoje.iso;
  }

  const naVigencia = isMesNaVigenciaMulta(chave, cfg);
  const inicioVigenciaLabel = formatarInicioVigenciaMulta(cfg);

  const diff = diffDiasIso(dataRef, dataVencIso); // >0 atrasado, 0 vence hoje, <0 faltam dias
  const diasAtraso = (naVigencia && diff > 0) ? diff : 0;
  const diasParaVencimento = diff < 0 ? Math.abs(diff) : 0;

  const valAlug = parseFloat(u.valor_aluguel) || 0;
  const valCond = parseFloat(u.valor_condominio) || 0;
  const multasManuais = parseFloat(u.valor_multa) || 0;
  const multaAtrasoAtualSalva = parseFloat(u.multa_atraso) || 0;
  const acrescimoPixSalvo = parseFloat(u.acrescimo_pix) || 0;
  const baseValor = (valAlug + valCond) > 0
    ? (valAlug + valCond)
    : Math.max((parseFloat(u.valor) || 0) - multasManuais - multaAtrasoAtualSalva - acrescimoPixSalvo, 0);

  const usaPix = usaMetodoPix(u.modo1, u.modo2);
  const acrescimoPix = (pago || isEmAnalise)
    ? acrescimoPixSalvo
    : (usaPix ? calcularAcrescimoPix(baseValor) : 0);

  const multa10Simulada = Math.round(baseValor * (MULTA_ATE_5_DIAS_PCT / 100) * 100) / 100;
  const multa20Simulada = Math.round(baseValor * (MULTA_ACIMA_5_DIAS_PCT / 100) * 100) / 100;

  let pctMulta = 0;
  let multaAtraso = 0;
  if (!pago && naVigencia && !isentar && diasAtraso > 0 && baseValor > 0) {
    if (diasAtraso <= 5) {
      pctMulta = MULTA_ATE_5_DIAS_PCT;
      multaAtraso = multa10Simulada;
    } else {
      pctMulta = MULTA_ACIMA_5_DIAS_PCT;
      multaAtraso = multa20Simulada;
    }
  } else if (pago) {
    pctMulta = parseFloat(u.pct_multa_atraso) || 0;
    multaAtraso = multaAtrasoAtualSalva;
  }

  const totalAtualizado = Math.round((baseValor + multasManuais + multaAtraso + acrescimoPix) * 100) / 100;
  const totalCom10 = Math.round((baseValor + multasManuais + multa10Simulada + acrescimoPix) * 100) / 100;
  const totalCom20 = Math.round((baseValor + multasManuais + multa20Simulada + acrescimoPix) * 100) / 100;

  let categoria = 'no_prazo';
  let tituloStatus = `No prazo (venc. ${dataVencBR})`;
  let badgeClasse = 'badge-venc badge-venc-prazo';
  let urgente = false;

  if (pago) {
    categoria = 'pago';
    tituloStatus = 'Pago';
    badgeClasse = 'badge-venc badge-venc-isenta';
  } else if (isEmAnalise) {
    categoria = 'em_analise';
    tituloStatus = (naVigencia && diasAtraso > 0)
      ? `Em análise (pago +${diasAtraso}d)`
      : 'Em análise';
    badgeClasse = 'badge-venc badge-venc-analise';
  } else if (!naVigencia) {
    categoria = 'antes_vigencia';
    tituloStatus = `Sem multa (regra em ${inicioVigenciaLabel})`;
    badgeClasse = 'badge-venc badge-venc-prazo';
    urgente = false;
  } else if (isentar && diasAtraso > 0) {
    categoria = 'isenta';
    tituloStatus = `Atraso ${diasAtraso}d (Isenta)`;
    badgeClasse = 'badge-venc badge-venc-isenta';
    urgente = true;
  } else if (diasAtraso > 5) {
    categoria = 'atrasado_20';
    tituloStatus = `${diasAtraso}d atraso (20%)`;
    badgeClasse = 'badge-venc badge-venc-20';
    urgente = true;
  } else if (diasAtraso >= 1) {
    categoria = 'atrasado_10';
    tituloStatus = `${diasAtraso}d atraso (10%)`;
    badgeClasse = 'badge-venc badge-venc-10';
    urgente = true;
  } else if (diff === 0) {
    categoria = 'vence_hoje';
    tituloStatus = 'Vence HOJE!';
    badgeClasse = 'badge-venc badge-venc-hoje';
    urgente = true;
  } else if (hoje.iso >= dataInicioAvisoIso) {
    categoria = 'perto_vencimento';
    tituloStatus = diasParaVencimento === 1 ? 'Vence amanhã!' : `Faltam ${diasParaVencimento} dias`;
    badgeClasse = 'badge-venc badge-venc-perto';
    urgente = true;
  }

  return {
    chaveMes: chave,
    nomeMesAno: `${nomesMeses[mesIdx]}/${ano}`,
    naVigencia,
    inicioVigenciaLabel,
    diaVencimento: diaVenc,
    diaInicioAviso: diaAviso,
    dataVencIso,
    dataVencBR,
    dataInicioAvisoIso,
    dataLimite10Iso,
    dataLimite10BR,
    dataInicio20Iso,
    dataInicio20BR,
    pago,
    statusPix,
    isEmAnalise,
    isentar,
    diasAtraso,
    diasParaVencimento,
    pctMulta,
    baseValor,
    multasManuais,
    multaAtraso,
    usaPix,
    acrescimoPix,
    multa10Simulada,
    multa20Simulada,
    totalAtualizado,
    totalCom10,
    totalCom20,
    categoria,
    urgente,
    tituloStatus,
    badgeClasse,
    dataReferenciaUsada: dataRef,
    dataPagtoInformadaIso,
    dataEnvioIso,
    divergenciaData
  };
}

async function sincronizarMultasAtrasoNoBanco(chaveMes = null) {
  if (!supabaseClient || !perfilAtual) return false;
  try {
    const { data, error } = await supabaseClient.rpc('sincronizar_multas_atraso', {
      p_chave_mes: chaveMes || null
    });
    if (error) {
      const msg = String(error.message || '').toLowerCase();
      if (msg.includes('could not find the function') || msg.includes('sincronizar_multas_atraso') || error.code === '42883') {
        schemaMultaAtrasoDisponivel = false;
        return false;
      }
      console.warn('Aviso ao sincronizar multas de atraso:', error.message);
      return false;
    }
    schemaMultaAtrasoDisponivel = true;
    if (data && data.dia_vencimento) {
      schemaConfigVencimentoDisponivel = true;
      let ia = configVencimentoAtual.inicioMultaAno;
      let im = configVencimentoAtual.inicioMultaMes;
      if (data.inicio_multa_ano !== undefined && data.inicio_multa_ano !== null) {
        schemaVigenciaMultaDisponivel = true;
        ia = Math.min(Math.max(parseInt(data.inicio_multa_ano, 10) || INICIO_MULTA_ANO_PADRAO, 2024), 2100);
        im = normalizarMesIdx(data.inicio_multa_mes, INICIO_MULTA_MES_PADRAO);
      }
      configVencimentoAtual = {
        diaVencimento: Math.min(Math.max(parseInt(data.dia_vencimento, 10) || DIA_VENCIMENTO_PADRAO, 1), 31),
        diaInicioAviso: Math.min(Math.max(parseInt(data.dia_inicio_aviso, 10) || DIA_INICIO_AVISO_PADRAO, 1), 31),
        inicioMultaAno: ia,
        inicioMultaMes: im
      };
      atualizarCamposConfigVencimentoUI();
    }
    if (data && data.acrescimo_pix_valor !== undefined && data.acrescimo_pix_valor !== null) {
      schemaAcrescimoPixConfigDisponivel = true;
      acrescimoPixTipoGlobal = String(data.acrescimo_pix_tipo || 'fixo').toLowerCase() === 'percentual'
        ? 'percentual'
        : 'fixo';
      acrescimoPixValorGlobal = Math.max(parseFloat(data.acrescimo_pix_valor) || 0, 0);
      try {
        localStorage.setItem(CHAVE_LOCAL_ACRESCIMO_PIX, JSON.stringify({
          tipo: acrescimoPixTipoGlobal,
          valor: acrescimoPixValorGlobal
        }));
      } catch (e) {}
      const elT = document.getElementById('acrescimoPixTipoGlobal');
      const elV = document.getElementById('acrescimoPixValorGlobal');
      const elAv = document.getElementById('avisoSchemaAcrescimoPixSql');
      if (elT && document.activeElement !== elT) elT.value = acrescimoPixTipoGlobal;
      if (elV && document.activeElement !== elV) elV.value = acrescimoPixValorGlobal > 0 ? acrescimoPixValorGlobal.toFixed(2) : '';
      if (elAv) elAv.style.display = 'none';
      atualizarPreviewAcrescimoPixAdmin();
    }
    return true;
  } catch (e) {
    return false;
  }
}

function renderizarBannerVencimentoMorador(info) {
  const banner = document.getElementById('moradorBannerVencimento');
  if (!banner) return;

  if (!info || info.pago || info.categoria === 'antes_vigencia') {
    banner.style.display = 'none';
    return;
  }

  let classe = 'vencimento-banner';
  let titulo = '';
  let corpo = '';

  if (info.isEmAnalise) {
    classe += ' is-analise';
    const dataInfoBR = info.dataEnvioIso ? formatarDataBR(info.dataEnvioIso) : (info.dataReferenciaUsada ? formatarDataBR(info.dataReferenciaUsada) : '-');
    const notaDiv = info.divergenciaData
      ? ` <em>(Data informada: ${formatarDataBR(info.dataPagtoInformadaIso)} — a administração confirmará a data no comprovante bancário.)</em>`
      : '';
    titulo = `⏳ Pagamento em conferência — ${info.nomeMesAno}`;
    corpo = (info.naVigencia && info.diasAtraso > 0)
      ? `Seu envio foi registrado em <strong>${dataInfoBR}</strong> (${info.diasAtraso} dia(s) após o vencimento ${info.dataVencBR}, sujeito à multa de ${info.pctMulta}% = <strong>${formatarMoeda(info.multaAtraso)}</strong>).${notaDiv} Aguarde a confirmação da administração.`
      : `Seu pagamento de <strong>${info.nomeMesAno}</strong> (enviado em ${dataInfoBR}) está aguardando conferência da administração.${notaDiv}`;
  } else if (info.categoria === 'isenta') {
    classe += ' is-isenta';
    titulo = `🛡️ Multa por atraso isenta — ${info.nomeMesAno}`;
    corpo = `O vencimento foi em <strong>${info.dataVencBR}</strong> (${info.diasAtraso} dia(s) atrás), mas a administração isentou a multa por atraso deste mês. Total a pagar: <strong>${formatarMoeda(info.totalAtualizado)}</strong>.`;
  } else if (info.categoria === 'atrasado_20') {
    classe += ' is-atraso-20';
    titulo = `🚨 PAGAMENTO ATRASADO (${info.diasAtraso} dias) — Multa de 20,00% aplicada`;
    corpo = `O vencimento de <strong>${info.nomeMesAno}</strong> foi em <strong>${info.dataVencBR}</strong>. Como o atraso é superior a 5 dias, foi aplicada a multa contratual de <strong>20,00% (+ ${formatarMoeda(info.multaAtraso)})</strong> sobre o valor base de ${formatarMoeda(info.baseValor)}. <strong>Total atualizado: ${formatarMoeda(info.totalAtualizado)}</strong>.`;
  } else if (info.categoria === 'atrasado_10') {
    classe += ' is-atraso-10';
    titulo = `⚠️ PAGAMENTO ATRASADO (${info.diasAtraso} ${info.diasAtraso === 1 ? 'dia' : 'dias'}) — Multa de 10,00% aplicada`;
    corpo = `O vencimento de <strong>${info.nomeMesAno}</strong> foi em <strong>${info.dataVencBR}</strong>. Foi aplicada multa contratual de <strong>10,00% (+ ${formatarMoeda(info.multaAtraso)})</strong>. <strong>Total atualizado: ${formatarMoeda(info.totalAtualizado)}</strong>. Regularize até <strong>${info.dataLimite10BR}</strong> para evitar que a multa suba para <strong>20,00%</strong> (total: <strong>${formatarMoeda(info.totalCom20)}</strong>) a partir de ${info.dataInicio20BR}.`;
  } else if (info.categoria === 'vence_hoje') {
    classe += ' is-hoje';
    titulo = `📅 VENCE HOJE (${info.dataVencBR}) — ${info.nomeMesAno}`;
    corpo = `Pague hoje para manter o valor sem multa: <strong>${formatarMoeda(info.totalAtualizado)}</strong>.`;
  } else if (info.categoria === 'perto_vencimento') {
    classe += ' is-perto';
    const prazoTxt = info.diasParaVencimento === 1 ? 'vence AMANHÃ' : `faltam ${info.diasParaVencimento} dias para o vencimento`;
    titulo = `⏰ Lembrete: ${prazoTxt} (${info.dataVencBR})`;
    corpo = `O pagamento de <strong>${info.nomeMesAno}</strong> no valor de <strong>${formatarMoeda(info.totalAtualizado)}</strong> está próximo do vencimento.`;
  } else {
    banner.style.display = 'none';
    return;
  }

  const regraHtml = (!info.isEmAnalise && info.categoria !== 'isenta' && info.categoria !== 'atrasado_20')
    ? `<div class="vencimento-banner-regra">
        <strong>📌 Regra contratual de atraso:</strong>
        Até <strong>${info.dataVencBR}</strong>: sem multa (${formatarMoeda(info.baseValor + info.multasManuais)}) •
        Até 5 dias após (até <strong>${info.dataLimite10BR}</strong>): multa de <strong>10,00%</strong> (${formatarMoeda(info.totalCom10)}) •
        Superior a 5 dias (a partir de <strong>${info.dataInicio20BR}</strong>): multa de <strong>20,00%</strong> (${formatarMoeda(info.totalCom20)}).
      </div>`
    : '';

  banner.className = classe;
  banner.innerHTML = `
    <div class="vencimento-banner-titulo"><span>${titulo}</span></div>
    <div style="font-size: 13px;">${corpo}</div>
    ${regraHtml}
  `;
  banner.style.display = 'block';
}

async function verificarAvisoVencimentoMorador(forcarExibicao = false) {
  if (!supabaseClient || !perfilAtual || perfilAtual.role !== 'morador') return;
  if (!forcarExibicao && modalAvisoVencimentoJaExibidoNaSessao) return;

  try {
    const hoje = obterDataHojeSP();
    const chaveHoje = `${hoje.ano}_${hoje.mesIdx}`;

    // Só dispara garantia automática e aviso a partir da vigência (padrão: Janeiro/2027)
    if (isMesNaVigenciaMulta(chaveHoje, configVencimentoAtual) && hoje.dia >= configVencimentoAtual.diaInicioAviso) {
      await supabaseClient.rpc('garantir_lancamento_morador', { p_chave_mes: chaveHoje });
    }

    await sincronizarMultasAtrasoNoBanco(null);

    const { data: naoPagos, error } = await supabaseClient
      .from('unidades_mensais')
      .select('*')
      .eq('pago', false)
      .ilike('apt', perfilAtual.apt.trim());

    if (error || !naoPagos || naoPagos.length === 0) return;

    const urgentes = naoPagos
      .map(u => ({ u, info: calcularMultaAtrasoUnidade(u, u.chave_mes, configVencimentoAtual) }))
      .filter(x => x.info.naVigencia && x.info.urgente && !x.info.isEmAnalise)
      .sort((a, b) => chaveMesParaNumero(a.u.chave_mes) - chaveMesParaNumero(b.u.chave_mes));

    if (urgentes.length === 0) return;

    abrirModalAvisoVencimentoMorador(urgentes);
    modalAvisoVencimentoJaExibidoNaSessao = true;
  } catch (err) {
    console.warn('Aviso ao verificar vencimentos do morador:', err);
  }
}

function abrirModalAvisoVencimentoMorador(urgentes) {
  const modal = document.getElementById('modalAvisoVencimento');
  const header = document.getElementById('modalAvisoVencHeader');
  const titulo = document.getElementById('modalAvisoVencTitulo');
  const body = document.getElementById('modalAvisoVencBody');
  const btnIr = document.getElementById('btnModalAvisoIrPagamento');
  if (!modal || !header || !titulo || !body) return;

  const tem20 = urgentes.some(x => x.info.categoria === 'atrasado_20');
  const tem10 = urgentes.some(x => x.info.categoria === 'atrasado_10');
  const temHoje = urgentes.some(x => x.info.categoria === 'vence_hoje');

  header.className = 'aviso-venc-header';
  if (tem20) {
    header.classList.add('nivel-20');
    titulo.textContent = '🚨 Atenção: Pagamento em Atraso (Multa de 20%)';
  } else if (tem10) {
    header.classList.add('nivel-10');
    titulo.textContent = '⚠️ Atenção: Pagamento em Atraso (Multa de 10%)';
  } else if (temHoje) {
    header.classList.add('nivel-hoje');
    titulo.textContent = '📅 Seu Aluguel e Condomínio Vence Hoje!';
  } else {
    titulo.textContent = `⏰ Lembrete de Vencimento (Dia ${configVencimentoAtual.diaVencimento})`;
  }

  mesUrgenteAvisoModal = urgentes[0].u.chave_mes;
  if (btnIr) {
    btnIr.textContent = `💳 Ir para Pagamento (${urgentes[0].info.nomeMesAno})`;
  }

  const nome = perfilAtual?.morador ? ` ${escapeHtml(perfilAtual.morador)}` : '';
  let html = `<p style="margin-bottom: 12px;">Olá<strong>${nome}</strong>! Confira abaixo a situação da unidade <strong>${escapeHtml(perfilAtual?.apt || '')}</strong>:</p>`;

  urgentes.forEach(({ info }) => {
    let clsItem = 'aviso-venc-item';
    if (info.categoria === 'atrasado_20') clsItem += ' is-atraso-20';
    else if (info.categoria === 'atrasado_10') clsItem += ' is-atraso-10';
    else if (info.categoria === 'perto_vencimento') clsItem += ' is-perto';

    html += `
      <div class="${clsItem}">
        <div class="aviso-venc-item-topo">
          <strong>📅 ${escapeHtml(info.nomeMesAno)} — Venc.: ${escapeHtml(info.dataVencBR)}</strong>
          <span class="${info.badgeClasse}">${escapeHtml(info.tituloStatus)}</span>
        </div>
        <div class="aviso-venc-valores">
          <div><span>Aluguel + Cond.</span><strong>${formatarMoeda(info.baseValor)}</strong></div>
          <div><span>Multa Atraso</span><strong style="color:${info.multaAtraso > 0 ? '#c0392b' : '#1e8449'};">${info.pctMulta > 0 ? `${info.pctMulta}% (${formatarMoeda(info.multaAtraso)})` : 'R$ 0,00'}</strong></div>
          <div><span>Total Atual</span><strong style="color:#0f172a;">${formatarMoeda(info.totalAtualizado)}</strong></div>
        </div>
        <div style="font-size: 11.5px; color: #475569; margin-top: 6px;">
          • Sem multa até <strong>${info.dataVencBR}</strong> |
          • Até 5 dias de atraso (até <strong>${info.dataLimite10BR}</strong>): <strong>+10,00%</strong> (${formatarMoeda(info.totalCom10)}) |
          • Após 5 dias (a partir de <strong>${info.dataInicio20BR}</strong>): <strong>+20,00%</strong> (${formatarMoeda(info.totalCom20)})
        </div>
      </div>
    `;
  });

  html += `
    <div class="aviso-venc-regra">
      <strong>Cláusula contratual:</strong> Não ocorrendo o pagamento do aluguel e encargos vencidos, será acrescida multa de <strong>10,00%</strong> para atraso de até 5 dias após o vencimento, e de <strong>20,00%</strong> para atraso superior a 5 dias.
    </div>
  `;

  body.innerHTML = html;
  modal.style.display = 'flex';
}

function fecharModalAvisoVencimento() {
  const modal = document.getElementById('modalAvisoVencimento');
  if (modal) modal.style.display = 'none';
}

async function irParaPagamentoDoAviso() {
  fecharModalAvisoVencimento();
  const btnTabAlug = document.getElementById('moradorTabBtnAluguel');
  if (btnTabAlug) abrirAbaMorador('moradorAbaAluguel', btnTabAlug);

  if (mesUrgenteAvisoModal && mesUrgenteAvisoModal.includes('_')) {
    const [ano, mesIdx] = mesUrgenteAvisoModal.split('_');
    const selAno = document.getElementById('moradorAnoSelect');
    const selMes = document.getElementById('moradorMesSelect');
    if (selAno && selMes && (selAno.value !== ano || selMes.value !== mesIdx)) {
      selAno.value = ano;
      selMes.value = mesIdx;
      await carregarDadosMorador();
    }
  }

  const areaPagto = document.getElementById('moradorBlocoUpload');
  if (areaPagto) areaPagto.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------- PAINEL ADMINISTRATIVO: COBRANÇAS / WHATSAPP ----------

function montarTextoCobrancaWhatsapp(item) {
  const { unidade, info, celular } = item;
  const templates = obterTemplatesWhatsappCobranca();
  const linkPortal = `${window.location.origin}${window.location.pathname}`;
  const nome = (unidade.morador || '').trim() || 'Condômino(a)';
  const unidadeNome = (unidade.apt || '').trim() || 'Unidade';
  const pixChave = chavePixAtualGlobal || '(chave Pix não configurada)';
  const favorecido = beneficiarioPixAtualGlobal || locadorNomeAtualGlobal || 'Administração';

  let extrasBloco = '';
  let extrasLinha = '';
  if (info.multasManuais > 0) {
    extrasBloco += `
➕ *Multas/Encargos adicionais:* ${formatarMoeda(info.multasManuais)}`;
    extrasLinha += `
• Multas/Encargos adicionais: ${formatarMoeda(info.multasManuais)}`;
  }
  if ((info.acrescimoPix || 0) > 0) {
    extrasBloco += `
➕ *Acréscimo pagamento via Pix:* ${formatarMoeda(info.acrescimoPix)}`;
    extrasLinha += `
• Acréscimo pagamento via Pix: ${formatarMoeda(info.acrescimoPix)}`;
  }
  const prazoTxt = info.diasParaVencimento === 1 ? 'vence amanhã' : `faltam ${info.diasParaVencimento} dias`;

  let modelo = '';
  if (info.isEmAnalise) {
    return `Olá ${nome}! Recebemos o envio do seu pagamento da unidade *${unidadeNome}* referente a *${info.nomeMesAno}* e ele está em conferência pela administração. Assim que confirmarmos, seu recibo ficará disponível no portal:
${linkPortal}`;
  } else if (info.categoria === 'isenta') {
    return `Olá ${nome}!

Consta em aberto o pagamento da unidade *${unidadeNome}* referente a *${info.nomeMesAno}* (venc. ${info.dataVencBR}). A multa por atraso está isenta pela administração.

💰 *Total a pagar:* ${formatarMoeda(info.totalAtualizado)}
🔑 *Pix:* ${pixChave} (${favorecido})

Envie o comprovante pelo portal:
${linkPortal}`;
  } else if (info.categoria === 'atrasado_20') {
    modelo = templates.atraso20;
  } else if (info.categoria === 'atrasado_10') {
    modelo = templates.atraso10;
  } else if (info.categoria === 'vence_hoje') {
    modelo = templates.hoje;
  } else if (info.categoria === 'antes_vigencia') {
    return `Olá ${nome}! Tudo bem?

Lembrete amigável: consta em aberto o pagamento da unidade *${unidadeNome}* referente a *${info.nomeMesAno}*.

💰 *Valor:* ${formatarMoeda(info.baseValor)}${extrasBloco}
🔑 *Pix:* ${pixChave} (${favorecido})

Você pode informar o pagamento e enviar o comprovante pelo portal:
${linkPortal}`;
  } else if (info.categoria === 'perto_vencimento') {
    modelo = templates.perto;
  } else {
    modelo = templates.perto;
  }

  return modelo
    .replaceAll('{nome}', nome)
    .replaceAll('{unidade}', unidadeNome)
    .replaceAll('{mes}', info.nomeMesAno)
    .replaceAll('{vencimento}', info.dataVencBR)
    .replaceAll('{prazo}', prazoTxt)
    .replaceAll('{dias}', String(info.diasAtraso))
    .replaceAll('{limite10}', info.dataLimite10BR)
    .replaceAll('{inicio20}', info.dataInicio20BR)
    .replaceAll('{base}', formatarMoeda(info.baseValor))
    .replaceAll('{extras_bloco}', extrasBloco)
    .replaceAll('{extras_linha}', extrasLinha)
    .replaceAll('{extras}', formatarMoeda((info.multasManuais || 0) + (info.acrescimoPix || 0)))
    .replaceAll('{multa}', formatarMoeda(info.multaAtraso))
    .replaceAll('{pct}', `${info.pctMulta.toFixed(2).replace('.', ',')}%`)
    .replaceAll('{total}', formatarMoeda(info.totalAtualizado))
    .replaceAll('{total10}', formatarMoeda(info.totalCom10))
    .replaceAll('{total20}', formatarMoeda(info.totalCom20))
    .replaceAll('{pix}', pixChave)
    .replaceAll('{favorecido}', favorecido)
    .replaceAll('{link}', linkPortal);
}

async function salvarConfigVencimentoAdmin() {
  const elDv = document.getElementById('cobrancaDiaVencimento');
  const elDa = document.getElementById('cobrancaDiaInicioAviso');
  const elIm = document.getElementById('cobrancaInicioMes');
  const elIa = document.getElementById('cobrancaInicioAno');
  const dv = Math.min(Math.max(parseInt(elDv?.value, 10) || DIA_VENCIMENTO_PADRAO, 1), 31);
  const da = Math.min(Math.max(parseInt(elDa?.value, 10) || DIA_INICIO_AVISO_PADRAO, 1), dv);
  const ia = Math.min(Math.max(parseInt(elIa?.value, 10) || INICIO_MULTA_ANO_PADRAO, 2024), 2100);
  const im = normalizarMesIdx(elIm?.value, INICIO_MULTA_MES_PADRAO);

  configVencimentoAtual = { diaVencimento: dv, diaInicioAviso: da, inicioMultaAno: ia, inicioMultaMes: im };
  atualizarCamposConfigVencimentoUI();
  localStorage.setItem(CHAVE_LOCAL_CONFIG_VENC, JSON.stringify(configVencimentoAtual));

  const labelVig = formatarInicioVigenciaMulta(configVencimentoAtual);

  try {
    if (schemaConfigVencimentoDisponivel) {
      const payload = { dia_vencimento: dv, dia_inicio_aviso: da };
      if (schemaVigenciaMultaDisponivel) {
        payload.inicio_multa_ano = ia;
        payload.inicio_multa_mes = im;
      }
      const { error } = await supabaseClient
        .from('config_mensal')
        .update(payload)
        .eq('chave_mes', 'global');
      if (error) throw error;
      await sincronizarMultasAtrasoNoBanco(null);
      if (schemaVigenciaMultaDisponivel) {
        mostrarToast(`✅ Regra salva no Supabase: venc. dia ${dv}, aviso dia ${da}, vigente a partir de ${labelVig}!`);
      } else {
        mostrarToast(`⚠️ Vigência (${labelVig}) salva localmente. Reexecute o novo sql_multa_atraso.sql para gravar no Supabase.`, 'warning', 5500);
      }
    } else {
      mostrarToast(`⚠️ Regra salva localmente (venc. dia ${dv}, aviso dia ${da}, início ${labelVig}). Execute sql_multa_atraso.sql no Supabase.`, 'warning', 5500);
    }
  } catch (err) {
    mostrarToast('Erro ao salvar regra no banco: ' + err.message, 'error');
  }

  await carregarCobrancasAdmin();
  await carregarData();
}

async function recalcularESincronizarCobrancasAdmin() {
  const btn = document.getElementById('btnRecalcularMultasAtraso');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '🔄 Recalculando...';
  }
  try {
    const ok = await sincronizarMultasAtrasoNoBanco(null);
    await carregarCobrancasAdmin();
    await carregarData();
    if (ok) {
      mostrarToast('✅ Multas por atraso recalculadas e sincronizadas com o banco!');
    } else {
      mostrarToast('Lista atualizada na tela! Execute sql_multa_atraso.sql para gravar automaticamente no Supabase.', 'info', 4800);
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '🔄 Recalcular Multas e Atualizar';
    }
  }
}

async function carregarCobrancasAdmin() {
  if (!supabaseClient || !perfilAtual || perfilAtual.role !== 'admin') return;

  preencherCamposModelosWhatsappCobranca();
  atualizarCamposConfigVencimentoUI();

  try {
    await sincronizarMultasAtrasoNoBanco(null);

    const avisoSql = document.getElementById('cobrancaAvisoSql');
    if (avisoSql) {
      if (!schemaMultaAtrasoDisponivel) {
        avisoSql.innerHTML = '⚠️ <strong>Sincronização no banco pendente:</strong> O cálculo automático (a partir de ' + escapeHtml(formatarInicioVigenciaMulta()) + ') e o WhatsApp já funcionam na tela. Para gravar no Supabase, execute <code>sql_multa_atraso.sql</code> no <em>SQL Editor</em>.';
        avisoSql.style.display = 'block';
      } else if (!schemaVigenciaMultaDisponivel) {
        avisoSql.innerHTML = '⚠️ <strong>Atualização SQL recomendada:</strong> Reexecute o arquivo atualizado <code>sql_multa_atraso.sql</code> no <em>SQL Editor</em> do Supabase para ativar a trava de vigência (<strong>' + escapeHtml(formatarInicioVigenciaMulta()) + '</strong>) direto no banco e limpar qualquer multa anterior em aberto.';
        avisoSql.style.display = 'block';
      } else {
        avisoSql.style.display = 'none';
      }
    }

    const infoVigEl = document.getElementById('cobrancaInfoVigencia');
    if (infoVigEl) {
      const chaveHoje = obterChaveMesHojeSP();
      const labelVig = formatarInicioVigenciaMulta(configVencimentoAtual);
      if (!isMesNaVigenciaMulta(chaveHoje, configVencimentoAtual)) {
        infoVigEl.innerHTML = `📅 <strong>Regra programada para ${escapeHtml(labelVig)}:</strong> O aviso automático a partir do dia <strong>${configVencimentoAtual.diaInicioAviso}</strong> e as multas de <strong>10,00% / 20,00%</strong> entram em vigor a partir de <strong>${escapeHtml(labelVig)}</strong>. Meses anteriores não recebem multa automática nem popup de atraso.`;
        infoVigEl.style.display = 'block';
      } else {
        infoVigEl.style.display = 'none';
      }
    }

    const { data: pendentes, error } = await supabaseClient
      .from('unidades_mensais')
      .select('*')
      .eq('pago', false)
      .order('chave_mes', { ascending: false })
      .order('apt', { ascending: true });

    if (error) throw error;

    const linhas = pendentes || [];
    if (linhas.some(r => 'enviado_em' in r)) schemaEnviadoEmDisponivel = true;
    if (linhas.some(r => 'acrescimo_pix' in r)) schemaAcrescimoPixUnidadeDisponivel = true;
    if (linhas.some(r => 'multa_atraso' in r)) {
      schemaMultaAtrasoDisponivel = true;
      if (avisoSql && schemaVigenciaMultaDisponivel) avisoSql.style.display = 'none';
    }

    listaCobrancasCache = linhas.map(u => {
      const perfil = buscarPerfilMoradorPorApt(u.apt);
      const info = calcularMultaAtrasoUnidade(u, u.chave_mes, configVencimentoAtual);
      return {
        unidade: u,
        perfil,
        celular: perfil?.celular || '',
        info
      };
    });

    renderizarTabelaCobrancas();
  } catch (err) {
    console.error('Erro ao carregar cobranças:', err);
  }
}

function atualizarBadgesEResumoCobrancas(basePeriodo) {
  let q20 = 0, t20 = 0;
  let q10 = 0, t10 = 0;
  let qPerto = 0, tPerto = 0;
  let qAnalise = 0, tAnalise = 0;

  basePeriodo.forEach(({ info }) => {
    if (info.categoria === 'atrasado_20') { q20++; t20 += info.totalAtualizado; }
    else if (info.categoria === 'atrasado_10') { q10++; t10 += info.totalAtualizado; }
    else if (info.categoria === 'vence_hoje' || info.categoria === 'perto_vencimento') { qPerto++; tPerto += info.totalAtualizado; }
    else if (info.categoria === 'em_analise') { qAnalise++; tAnalise += info.totalAtualizado; }
  });

  const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  set('cobCardQtd20', `${q20} ${q20 === 1 ? 'unidade' : 'unidades'}`);
  set('cobCardTotal20', `${formatarMoeda(t20)} em aberto`);
  set('cobCardQtd10', `${q10} ${q10 === 1 ? 'unidade' : 'unidades'}`);
  set('cobCardTotal10', `${formatarMoeda(t10)} em aberto`);
  set('cobCardQtdPerto', `${qPerto} ${qPerto === 1 ? 'unidade' : 'unidades'}`);
  set('cobCardTotalPerto', `${formatarMoeda(tPerto)} a vencer`);
  set('cobCardQtdAnalise', `${qAnalise} ${qAnalise === 1 ? 'unidade' : 'unidades'}`);
  set('cobCardTotalAnalise', `${formatarMoeda(tAnalise)} aguardando`);

  // Badge vermelho na aba principal sempre conta todos os urgentes até o mês atual
  const numHoje = chaveMesParaNumero(obterChaveMesHojeSP());
  const totalUrgentesGlobal = (listaCobrancasCache || []).filter(item =>
    chaveMesParaNumero(item.unidade.chave_mes) <= numHoje &&
    item.info.naVigencia && item.info.urgente && !item.info.isEmAnalise && item.info.categoria !== 'isenta'
  ).length;
  const pill = document.getElementById('badgeCobrancasPendentes');
  if (pill) {
    if (totalUrgentesGlobal > 0) {
      pill.textContent = totalUrgentesGlobal;
      pill.style.display = 'inline-block';
    } else {
      pill.style.display = 'none';
    }
  }
}

function renderizarTabelaCobrancas() {
  const tbody = document.getElementById('tabelaCorpoCobrancas');
  if (!tbody) return;

  const periodo = document.getElementById('filtroCobrancaPeriodo')?.value || 'todos_pendentes';
  const statusFiltro = document.getElementById('filtroCobrancaStatus')?.value || 'cobrar';
  const chaveSel = ObterChaveAtual();
  const numHoje = chaveMesParaNumero(obterChaveMesHojeSP());

  const basePeriodo = (listaCobrancasCache || []).filter(item => {
    if (periodo === 'mes_selecionado') return item.unidade.chave_mes === chaveSel;
    return chaveMesParaNumero(item.unidade.chave_mes) <= numHoje;
  });

  atualizarBadgesEResumoCobrancas(basePeriodo);

  const ordemPrioridade = {
    atrasado_20: 1,
    atrasado_10: 2,
    vence_hoje: 3,
    perto_vencimento: 4,
    isenta: 5,
    em_analise: 6,
    no_prazo: 7,
    antes_vigencia: 8
  };

  const filtrados = basePeriodo.filter(item => {
    const cat = item.info.categoria;
    if (statusFiltro === 'todos') return true;
    if (statusFiltro === 'cobrar') return ['atrasado_20', 'atrasado_10', 'vence_hoje', 'perto_vencimento', 'isenta'].includes(cat);
    if (statusFiltro === 'perto_hoje') return cat === 'perto_vencimento' || cat === 'vence_hoje';
    return cat === statusFiltro;
  }).sort((a, b) => {
    const pa = ordemPrioridade[a.info.categoria] || 99;
    const pb = ordemPrioridade[b.info.categoria] || 99;
    if (pa !== pb) return pa - pb;
    const diffMes = chaveMesParaNumero(a.unidade.chave_mes) - chaveMesParaNumero(b.unidade.chave_mes);
    if (diffMes !== 0) return diffMes;
    return String(a.unidade.apt || '').localeCompare(String(b.unidade.apt || ''), 'pt-BR', { numeric: true });
  });

  const elCont = document.getElementById('cobContadorExibido');
  if (elCont) {
    elCont.textContent = `${filtrados.length} ${filtrados.length === 1 ? 'registro exibido' : 'registros exibidos'}`;
  }

  tbody.innerHTML = '';
  if (filtrados.length === 0) {
    const qtdAnt = basePeriodo.filter(i => i.info.categoria === 'antes_vigencia').length;
    const labelVig = escapeHtml(formatarInicioVigenciaMulta(configVencimentoAtual));
    if (statusFiltro === 'cobrar' && !isMesNaVigenciaMulta(obterChaveMesHojeSP(), configVencimentoAtual)) {
      const notaAnt = qtdAnt > 0
        ? ` Há <strong>${qtdAnt}</strong> unidade(s) em aberto de meses anteriores à regra — mude o filtro <em>Situação</em> para <strong>Todos os não pagos</strong> se desejar visualizá-las (sem multa automática).`
        : '';
      tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: #1b4f72; font-weight: 500; padding: 20px; background: #f4f8fb;">ℹ️ Nenhuma cobrança com a regra automática ativa no momento (vigência a partir de <strong>${labelVig}</strong>).${notaAnt}</td></tr>`;
    } else {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align: center; color: #27ae60; font-weight: 600; padding: 20px;">✅ Nenhuma unidade pendente neste filtro!</td></tr>';
    }
    return;
  }

  filtrados.forEach((item) => {
    const { unidade, celular, info } = item;
    const tr = document.createElement('tr');
    if (info.categoria === 'atrasado_20') tr.className = 'cobranca-row-20';
    else if (info.categoria === 'atrasado_10') tr.className = 'cobranca-row-10';
    else if (info.categoria === 'vence_hoje') tr.className = 'cobranca-row-hoje';
    else if (info.categoria === 'perto_vencimento') tr.className = 'cobranca-row-perto';

    const telHtml = celular
      ? `<div style="font-size: 11px; color: #16a085; margin-top: 2px;">📱 ${escapeHtml(formatarTelefoneBR(celular))}</div>`
      : `<div style="font-size: 11px; color: #c0392b; margin-top: 2px;">⚠️ Sem celular cadastrado</div>`;

    const multaHtml = info.isentar && info.diasAtraso > 0
      ? `<span style="color:#1e8449; font-weight:bold;">Isenta</span>`
      : (info.multaAtraso > 0
        ? `<strong style="color:${info.pctMulta >= 20 ? '#78281f' : '#c0392b'};">${formatarMoeda(info.multaAtraso)}</strong><div style="font-size:11px; color:#666;">${info.pctMulta.toFixed(2).replace('.', ',')}%</div>`
        : `<span style="color:#7f8c8d;">R$ 0,00</span>`);

    let extrasHtml = '';
    if (info.multasManuais > 0) {
      extrasHtml += `<div style="font-size:11px; color:#c0392b;">+ Extras: ${formatarMoeda(info.multasManuais)}</div>`;
    }
    if ((info.acrescimoPix || 0) > 0) {
      extrasHtml += `<div style="font-size:11px; color:#9c640c;">+ Acrésc. Pix: ${formatarMoeda(info.acrescimoPix)}</div>`;
    }

    const idxGlobal = listaCobrancasCache.indexOf(item);
    const podeIsentar = info.naVigencia && info.diasAtraso > 0 && !info.isEmAnalise;
    const btnIsentarHtml = podeIsentar
      ? `<button type="button" class="${info.isentar ? 'btn-warning' : 'btn-recibo'}" style="padding: 5px 8px; font-size: 11px;" onclick="alternarIsencaoMultaAdmin(${idxGlobal})">${info.isentar ? '↩️ Cobrar' : '🛡️ Isentar'}</button>`
      : '';

    tr.innerHTML = `
      <td>
        <strong>${escapeHtml(unidade.apt)}</strong> — ${escapeHtml(unidade.morador || 'Morador')}
        ${telHtml}
      </td>
      <td>
        <strong>${escapeHtml(info.nomeMesAno)}</strong>
        <div style="font-size: 11px; color: #555;">Venc.: ${escapeHtml(info.dataVencBR)}</div>
      </td>
      <td>
        <span class="${info.badgeClasse}">${escapeHtml(info.tituloStatus)}</span>
        ${info.divergenciaData ? `<div class="badge-divergencia-data" title="Data informada (${escapeHtml(formatarDataBR(info.dataPagtoInformadaIso))}) anterior ao envio real (${escapeHtml(formatarDataBR(info.dataEnvioIso))}). Confira o comprovante!">⚠️ Info ${escapeHtml(formatarDataBR(info.dataPagtoInformadaIso))} ≠ Envio ${escapeHtml(formatarDataBR(info.dataEnvioIso))}</div>` : ''}
      </td>
      <td>
        ${formatarMoeda(info.baseValor)}
        ${extrasHtml}
      </td>
      <td>${multaHtml}</td>
      <td style="font-weight: 700; color: #2c3e50; font-size: 14px;">${formatarMoeda(info.totalAtualizado)}</td>
      <td>
        <div class="acoes-cell">
          <button type="button" class="btn-add" style="padding: 6px 10px; font-size: 11.5px;" onclick="enviarWhatsappCobrancaDireto(${idxGlobal})">📲 WhatsApp</button>
          <button type="button" class="btn-copy" style="padding: 6px 9px; font-size: 11.5px;" onclick="copiarMensagemCobranca(${idxGlobal})">📋 Copiar</button>
          <button type="button" class="btn-pdf" style="padding: 6px 9px; font-size: 11.5px;" onclick="abrirModalEditarWhatsappCobranca(${idxGlobal})">✏️ Texto</button>
          ${btnIsentarHtml}
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

function enviarWhatsappCobrancaDireto(idx) {
  const item = listaCobrancasCache[idx];
  if (!item) return;
  const msg = montarTextoCobrancaWhatsapp(item);
  const url = montarLinkWhatsapp(item.celular, msg);
  window.open(url, '_blank', 'noopener,noreferrer');
  if (!item.celular) {
    mostrarToast('Este morador não tem celular salvo: escolha o contato diretamente no WhatsApp.', 'info', 4200);
  }
}

async function copiarMensagemCobranca(idx) {
  const item = listaCobrancasCache[idx];
  if (!item) return;
  const msg = montarTextoCobrancaWhatsapp(item);
  await copiarTextoAreaTransferencia(msg);
  mostrarToast(`✅ Mensagem pronta para ${item.unidade.morador || item.unidade.apt} copiada!`);
}

function abrirModalEditarWhatsappCobranca(idx) {
  const item = listaCobrancasCache[idx];
  if (!item) return;
  cobrancaModalAtual = item;

  const modal = document.getElementById('modalWhatsappCobranca');
  const titulo = document.getElementById('modalWppCobTitulo');
  const dest = document.getElementById('modalWppCobDestinatario');
  const textarea = document.getElementById('modalWppCobTexto');
  if (!modal || !textarea) return;

  if (titulo) titulo.textContent = `📲 WhatsApp — ${item.unidade.apt} (${item.info.nomeMesAno})`;
  if (dest) {
    dest.textContent = item.celular
      ? `Destinatário: ${item.unidade.morador || item.unidade.apt} — ${formatarTelefoneBR(item.celular)}`
      : `Destinatário: ${item.unidade.morador || item.unidade.apt} (sem celular cadastrado — o WhatsApp abrirá para você escolher o contato)`;
  }
  textarea.value = montarTextoCobrancaWhatsapp(item);
  modal.style.display = 'flex';
}

function fecharModalWhatsappCobranca() {
  const modal = document.getElementById('modalWhatsappCobranca');
  if (modal) modal.style.display = 'none';
  cobrancaModalAtual = null;
}

async function copiarTextoModalWhatsappCobranca() {
  const txt = document.getElementById('modalWppCobTexto')?.value || '';
  if (!txt) return;
  await copiarTextoAreaTransferencia(txt);
  mostrarToast('✅ Texto da cobrança copiado!');
}

function enviarModalWhatsappCobranca() {
  if (!cobrancaModalAtual) return;
  const txt = document.getElementById('modalWppCobTexto')?.value || '';
  if (!txt) return;
  window.open(montarLinkWhatsapp(cobrancaModalAtual.celular, txt), '_blank', 'noopener,noreferrer');
  fecharModalWhatsappCobranca();
}

async function alternarIsencaoMultaAdmin(idx) {
  const item = listaCobrancasCache[idx];
  if (!item) return;
  if (!schemaMultaAtrasoDisponivel) {
    mostrarToast('Execute sql_multa_atraso.sql no Supabase SQL Editor para ativar a isenção de multa por atraso.', 'warning', 5200);
    return;
  }

  const novoValor = !item.info.isentar;
  const acaoTxt = novoValor ? 'ISENTAR a multa por atraso' : 'REATIVAR a cobrança da multa por atraso';
  if (!confirm(`Deseja ${acaoTxt} da unidade ${item.unidade.apt} (${item.info.nomeMesAno})?`)) return;

  try {
    const { data, error } = await supabaseClient.rpc('alternar_isencao_multa_atraso', {
      p_unidade_id: item.unidade.id,
      p_isentar: novoValor
    });
    if (error) throw error;
    if (data && data.sucesso === false) throw new Error(data.erro || 'Falha ao atualizar isenção.');

    mostrarToast(novoValor ? '🛡️ Multa por atraso isenta para esta unidade!' : '✅ Multa por atraso reativada!');
    await carregarCobrancasAdmin();
    await carregarData();
  } catch (err) {
    mostrarToast('Erro ao alterar isenção: ' + err.message, 'error');
  }
}


// =====================================================================
// ÁREA DE DINHEIRO EM CAIXA (EXCLUSIVA DO ADMIN)
// =====================================================================

function irParaAbaCaixa() {
  const btn = document.getElementById('tabBtnCaixa');
  if (btn) abrirAba('abaCaixa', btn);
}

function sincronizarMesFormCaixa() {
  const selMesTopo = document.getElementById('mesSelect');
  const selAnoTopo = document.getElementById('anoSelect');
  const selMesMov = document.getElementById('caixaMovMesSelect');
  const selAnoMov = document.getElementById('caixaMovAnoSelect');
  const campoData = document.getElementById('caixaMovData');

  if (!idMovCaixaEditando) {
    if (selMesMov && selMesTopo) selMesMov.value = selMesTopo.value;
    if (selAnoMov && selAnoTopo) selAnoMov.value = selAnoTopo.value;
    if (campoData && !campoData.value) {
      campoData.value = obterDataHojeSP().iso;
    }
  }
}

function atualizarEstiloFormCaixa() {
  const tipo = document.getElementById('caixaMovTipo')?.value || 'custo';
  const card = document.getElementById('caixaFormCard');
  const titulo = document.getElementById('caixaFormTitulo');
  const desc = document.getElementById('caixaFormDescricao');
  const btn = document.getElementById('btnSalvarMovCaixa');
  const editando = idMovCaixaEditando !== null;

  if (card) {
    card.classList.toggle('is-entrada', tipo === 'entrada');
  }
  if (titulo) {
    if (editando) {
      titulo.textContent = tipo === 'entrada'
        ? '✏️ Editar Entrada / Sobra no Caixa'
        : '✏️ Editar Custo / Retirada do Caixa';
    } else {
      titulo.textContent = tipo === 'entrada'
        ? '➕ Adicionar Entrada / Sobra no Caixa'
        : '➖ Adicionar Custo (retira somente do caixa)';
    }
  }
  if (desc) {
    if (tipo === 'entrada') {
      desc.innerHTML = 'Adiciona um valor em dinheiro ao <strong>Dinheiro em Caixa</strong> (ex.: saldo inicial guardado, ajuste ou sobra extra). Não altera os aluguéis lançados.';
    } else {
      desc.innerHTML = 'Qualquer <strong>Custo / Retirada</strong> lançado aqui desconta <strong>apenas do Dinheiro em Caixa</strong> — não aparece em <em>Gastos / Despesas</em> e não altera o <em>Saldo Final</em> mensal.';
    }
  }
  if (btn) {
    if (editando) {
      btn.className = 'btn-copy';
      btn.textContent = '💾 Salvar Alterações';
    } else if (tipo === 'entrada') {
      btn.className = 'btn-add';
      btn.textContent = '➕ Adicionar Entrada ao Caixa';
    } else {
      btn.className = 'btn-danger';
      btn.textContent = '➖ Descontar Custo do Caixa';
    }
  }
}

function preencherCamposObservacoesCaixa() {
  const chaveMes = ObterChaveAtual();
  const labelMes = formatarChaveMesLegivel(chaveMes);
  const elLabel = document.getElementById('caixaObsMesLabel');
  if (elLabel) {
    elLabel.textContent = `📅 Observação de ${labelMes} (por que dessa sobra/saldo?):`;
  }

  const obsGlobal = observacoesCaixaCache['global'];
  const txtGlobal = document.getElementById('caixaObsGlobal');
  const dtGlobal = document.getElementById('caixaObsGlobalData');
  if (txtGlobal) txtGlobal.value = obsGlobal?.texto || '';
  if (dtGlobal) {
    dtGlobal.textContent = obsGlobal?.atualizado_em
      ? `Salvo em ${new Date(obsGlobal.atualizado_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`
      : 'Nenhuma anotação geral salva ainda.';
  }

  const obsMes = observacoesCaixaCache[chaveMes];
  const txtMes = document.getElementById('caixaObsMes');
  const dtMes = document.getElementById('caixaObsMesData');
  if (txtMes) txtMes.value = obsMes?.texto || '';
  if (dtMes) {
    dtMes.textContent = obsMes?.atualizado_em
      ? `Salvo em ${new Date(obsMes.atualizado_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`
      : `Nenhuma anotação salva para ${labelMes}.`;
  }
}

function atualizarResumoCardsCaixa() {
  const elSaldo = document.getElementById('caixaSaldoGeral');
  if (!elSaldo) return;

  const chaveMes = ObterChaveAtual();
  const labelMes = formatarChaveMesLegivel(chaveMes);

  let totalEntradas = 0;
  let totalCustos = 0;
  let custosNoMes = 0;
  let sobrasJaEnviadasNoMes = 0;

  (listaMovimentosCaixaCache || []).forEach(m => {
    const val = parseFloat(m.valor) || 0;
    if (m.tipo === 'entrada') {
      totalEntradas += val;
      if (m.origem === 'sobra_mes' && m.chave_mes === chaveMes) {
        sobrasJaEnviadasNoMes += val;
      }
    } else if (m.tipo === 'custo') {
      totalCustos += val;
      if (m.chave_mes === chaveMes) {
        custosNoMes += val;
      }
    }
  });

  const saldoGeral = Math.round((totalEntradas - totalCustos) * 100) / 100;
  const sobraMes = Math.round(dinheiroSobrouMesAtualCache * 100) / 100;
  const liquidoMes = Math.round((sobraMes - custosNoMes) * 100) / 100;

  // Card 1: Saldo Atual em Caixa (Geral)
  const cardSaldo = document.getElementById('caixaCardSaldoGeral');
  elSaldo.textContent = formatarMoeda(saldoGeral);
  elSaldo.style.color = saldoGeral < 0 ? '#c0392b' : '#16a085';
  if (cardSaldo) cardSaldo.classList.toggle('is-negativo', saldoGeral < 0);
  const elSaldoSub = document.getElementById('caixaSaldoGeralSub');
  if (elSaldoSub) {
    elSaldoSub.textContent = `Entradas: ${formatarMoeda(totalEntradas)} • Custos: ${formatarMoeda(totalCustos)}`;
  }

  // Card 2: Sobra do Mês selecionado (automático)
  const elSobraTit = document.getElementById('caixaCardSobraTitulo');
  const elSobra = document.getElementById('caixaSobraMes');
  const elSobraSub = document.getElementById('caixaSobraMesSub');
  const areaBtn = document.getElementById('caixaAreaBotaoTransferirSobra');
  if (elSobraTit) elSobraTit.textContent = `Sobra de Dinheiro (${labelMes})`;
  if (elSobra) {
    elSobra.textContent = formatarMoeda(sobraMes);
    elSobra.style.color = sobraMes < 0 ? '#c0392b' : '#2980b9';
  }
  if (elSobraSub) {
    elSobraSub.textContent = `Dinheiro: ${formatarMoeda(dinheiroRecebidoMesAtualCache)} • Gastos: ${formatarMoeda(gastosMesAtualCache)}`;
  }
  if (areaBtn) {
    const diff = Math.round((sobraMes - sobrasJaEnviadasNoMes) * 100) / 100;
    if (!schemaCaixaDisponivel) {
      areaBtn.innerHTML = '';
    } else if (sobraMes <= 0 && sobrasJaEnviadasNoMes === 0) {
      areaBtn.innerHTML = '<span style="font-size:11px; color:#6c7a89;">Sem sobra positiva neste mês.</span>';
    } else if (sobrasJaEnviadasNoMes === 0 && sobraMes > 0) {
      areaBtn.innerHTML = `<button type="button" class="btn-add" style="padding: 6px 10px; font-size: 11.5px; width: 100%;" onclick="enviarSobraMesParaCaixa()">📥 Enviar ${formatarMoeda(sobraMes)} para o Caixa</button>`;
    } else if (diff >= 0.01) {
      areaBtn.innerHTML = `
        <div style="font-size:11px; color:#1b4f72; margin-bottom:4px;">Já enviado: <strong>${formatarMoeda(sobrasJaEnviadasNoMes)}</strong></div>
        <button type="button" class="btn-copy" style="padding: 5px 10px; font-size: 11.5px; width: 100%;" onclick="enviarSobraMesParaCaixa(${diff})">➕ Enviar diferença (+${formatarMoeda(diff)})</button>`;
    } else {
      areaBtn.innerHTML = `<span class="caixa-badge caixa-badge-sobra">✅ Sobra enviada (${formatarMoeda(sobrasJaEnviadasNoMes)})</span>`;
    }
  }

  // Card 3: Total Custos do Caixa
  const elCustos = document.getElementById('caixaTotalCustos');
  const elCustosSub = document.getElementById('caixaTotalCustosSub');
  if (elCustos) elCustos.textContent = formatarMoeda(totalCustos);
  if (elCustosSub) elCustosSub.textContent = `Em ${labelMes}: ${formatarMoeda(custosNoMes)} (não altera Gastos)`;

  // Card 4: Sobra Líquida do Mês após custos exclusivos do caixa
  const elLiqTit = document.getElementById('caixaCardLiquidoTitulo');
  const elLiq = document.getElementById('caixaLiquidoMes');
  const elLiqSub = document.getElementById('caixaLiquidoMesSub');
  if (elLiqTit) elLiqTit.textContent = `Sobra Líquida (${labelMes})`;
  if (elLiq) {
    elLiq.textContent = formatarMoeda(liquidoMes);
    elLiq.style.color = liquidoMes < 0 ? '#c0392b' : '#7d3c98';
  }
  if (elLiqSub) {
    elLiqSub.textContent = `${formatarMoeda(sobraMes)} − ${formatarMoeda(custosNoMes)} de custos do caixa`;
  }
}

async function carregarCaixaAdmin(exibirToast = false) {
  if (!supabaseClient || !perfilAtual || perfilAtual.role !== 'admin') return;

  const avisoSql = document.getElementById('caixaAvisoSql');
  sincronizarMesFormCaixa();
  atualizarEstiloFormCaixa();

  try {
    const [resMov, resObs] = await Promise.all([
      supabaseClient
        .from('caixa_admin_movimentos')
        .select('*')
        .order('data_movimento', { ascending: false })
        .order('id', { ascending: false }),
      supabaseClient
        .from('caixa_admin_observacoes')
        .select('*')
    ]);

    if (resMov.error || resObs.error) {
      const errMsg = String((resMov.error || resObs.error)?.message || '').toLowerCase();
      const errCode = (resMov.error || resObs.error)?.code || '';
      if (errCode === '42P01' || errMsg.includes('does not exist') || errMsg.includes('caixa_admin') || errMsg.includes('schema cache')) {
        schemaCaixaDisponivel = false;
        caixaDadosCarregados = true;
        listaMovimentosCaixaCache = [];
        observacoesCaixaCache = {};
        if (avisoSql) avisoSql.style.display = 'block';
        atualizarResumoCardsCaixa();
        preencherCamposObservacoesCaixa();
        renderizarTabelaCaixa();
        return;
      }
      throw (resMov.error || resObs.error);
    }

    schemaCaixaDisponivel = true;
    caixaDadosCarregados = true;
    if (avisoSql) avisoSql.style.display = 'none';

    listaMovimentosCaixaCache = resMov.data || [];
    const mapaObs = {};
    (resObs.data || []).forEach(o => {
      if (o && o.chave) mapaObs[o.chave] = o;
    });
    observacoesCaixaCache = mapaObs;

    atualizarResumoCardsCaixa();
    preencherCamposObservacoesCaixa();
    renderizarTabelaCaixa();

    if (exibirToast) {
      mostrarToast('✅ Dinheiro em Caixa atualizado!', 'success', 2400);
    }
  } catch (err) {
    console.error('Erro ao carregar Dinheiro em Caixa:', err);
    if (exibirToast) {
      mostrarToast('Erro ao carregar o caixa: ' + err.message, 'error');
    }
  }
}

async function salvarObservacaoCaixa(escopo) {
  if (!schemaCaixaDisponivel) {
    mostrarToast('Execute sql_caixa_admin.sql no SQL Editor do Supabase primeiro para salvar observações.', 'warning', 5200);
    return;
  }

  const chaveMes = ObterChaveAtual();
  const chave = escopo === 'global' ? 'global' : chaveMes;
  const inputId = escopo === 'global' ? 'caixaObsGlobal' : 'caixaObsMes';
  const btnId = escopo === 'global' ? 'btnSalvarObsCaixaGlobal' : 'btnSalvarObsCaixaMes';
  const texto = document.getElementById(inputId)?.value.trim() || '';
  const btn = document.getElementById(btnId);
  const textoOrigBtn = btn ? btn.textContent : '';

  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ Salvando...';
  }

  try {
    const agora = new Date().toISOString();
    const { error } = await supabaseClient
      .from('caixa_admin_observacoes')
      .upsert({ chave, texto, atualizado_em: agora }, { onConflict: 'chave' });

    if (error) throw error;

    observacoesCaixaCache[chave] = { chave, texto, atualizado_em: agora };
    const dtId = escopo === 'global' ? 'caixaObsGlobalData' : 'caixaObsMesData';
    const dtEl = document.getElementById(dtId);
    if (dtEl) {
      dtEl.textContent = `Salvo em ${new Date(agora).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`;
    }
    mostrarToast(
      escopo === 'global'
        ? '✅ Observação geral do caixa salva!'
        : `✅ Observação de ${formatarChaveMesLegivel(chaveMes)} salva!`
    );
  } catch (err) {
    mostrarToast('Erro ao salvar observação: ' + err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = textoOrigBtn;
    }
  }
}

async function enviarSobraMesParaCaixa(valorCustom = null) {
  if (!schemaCaixaDisponivel) {
    mostrarToast('Execute sql_caixa_admin.sql no SQL Editor do Supabase primeiro.', 'warning', 5200);
    return;
  }

  const chaveMes = ObterChaveAtual();
  const labelMes = formatarChaveMesLegivel(chaveMes);
  const valorEnviar = valorCustom !== null
    ? Math.round(Number(valorCustom) * 100) / 100
    : Math.round(dinheiroSobrouMesAtualCache * 100) / 100;

  if (valorEnviar <= 0) {
    mostrarToast('Não há sobra positiva neste mês para enviar ao caixa.', 'warning');
    return;
  }

  const ehDiferenca = valorCustom !== null;
  const obsSugerida = document.getElementById('caixaObsMes')?.value.trim() || '';
  const descricao = ehDiferenca
    ? `Complemento sobra de dinheiro — ${labelMes}`
    : `Sobra de dinheiro — ${labelMes}`;
  const confMsg = ehDiferenca
    ? `Adicionar a diferença de ${formatarMoeda(valorEnviar)} da sobra de ${labelMes} ao Dinheiro em Caixa?`
    : `Enviar a sobra de dinheiro de ${labelMes} (${formatarMoeda(valorEnviar)}) para o Dinheiro em Caixa?`;

  if (!confirm(confMsg)) return;

  try {
    const agora = new Date().toISOString();
    const { error } = await supabaseClient
      .from('caixa_admin_movimentos')
      .insert({
        chave_mes: chaveMes,
        tipo: 'entrada',
        origem: 'sobra_mes',
        descricao,
        valor: valorEnviar,
        data_movimento: obterDataHojeSP().iso,
        observacao: obsSugerida || `Transferido automaticamente da sobra de ${labelMes} (Dinheiro recebido − Gastos do mês).`,
        atualizado_em: agora
      });

    if (error) throw error;

    await carregarCaixaAdmin(false);
    mostrarToast(`✅ ${formatarMoeda(valorEnviar)} adicionado ao Dinheiro em Caixa!`);
  } catch (err) {
    mostrarToast('Erro ao enviar sobra para o caixa: ' + err.message, 'error');
  }
}

async function salvarMovimentoCaixa(event) {
  event.preventDefault();
  if (!schemaCaixaDisponivel) {
    mostrarToast('Execute sql_caixa_admin.sql no SQL Editor do Supabase primeiro para salvar lançamentos do caixa.', 'warning', 5200);
    return;
  }

  const tipo = document.getElementById('caixaMovTipo')?.value === 'entrada' ? 'entrada' : 'custo';
  const descricao = document.getElementById('caixaMovDescricao')?.value.trim() || '';
  const valor = parseFloat(document.getElementById('caixaMovValor')?.value) || 0;
  const dataMov = document.getElementById('caixaMovData')?.value || obterDataHojeSP().iso;
  const mesIdx = document.getElementById('caixaMovMesSelect')?.value ?? document.getElementById('mesSelect').value;
  const ano = document.getElementById('caixaMovAnoSelect')?.value ?? document.getElementById('anoSelect').value;
  const chaveMes = `${ano}_${mesIdx}`;
  const observacao = document.getElementById('caixaMovObservacao')?.value.trim() || '';
  const btn = document.getElementById('btnSalvarMovCaixa');

  if (!descricao || valor <= 0) {
    mostrarToast('Informe uma descrição e um valor maior que zero.', 'warning');
    return;
  }

  btn.disabled = true;
  btn.textContent = '⏳ Salvando...';

  try {
    const agora = new Date().toISOString();
    if (idMovCaixaEditando !== null) {
      const { error } = await supabaseClient
        .from('caixa_admin_movimentos')
        .update({
          chave_mes: chaveMes,
          tipo,
          descricao,
          valor: Math.round(valor * 100) / 100,
          data_movimento: dataMov,
          observacao,
          atualizado_em: agora
        })
        .eq('id', idMovCaixaEditando);
      if (error) throw error;
      mostrarToast('✅ Movimentação do caixa atualizada!');
    } else {
      const { error } = await supabaseClient
        .from('caixa_admin_movimentos')
        .insert({
          chave_mes: chaveMes,
          tipo,
          origem: 'manual',
          descricao,
          valor: Math.round(valor * 100) / 100,
          data_movimento: dataMov,
          observacao,
          atualizado_em: agora
        });
      if (error) throw error;
      mostrarToast(
        tipo === 'custo'
          ? `✅ Custo de ${formatarMoeda(valor)} descontado somente do Dinheiro em Caixa!`
          : `✅ Entrada de ${formatarMoeda(valor)} adicionada ao Dinheiro em Caixa!`
      );
    }

    limparFormMovCaixa();
    await carregarCaixaAdmin(false);
  } catch (err) {
    mostrarToast('Erro ao salvar movimentação do caixa: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    atualizarEstiloFormCaixa();
  }
}

function limparFormMovCaixa() {
  idMovCaixaEditando = null;
  const elDesc = document.getElementById('caixaMovDescricao');
  const elVal = document.getElementById('caixaMovValor');
  const elObs = document.getElementById('caixaMovObservacao');
  const elData = document.getElementById('caixaMovData');
  const elCancel = document.getElementById('btnCancelarEdicaoCaixa');
  if (elDesc) elDesc.value = '';
  if (elVal) elVal.value = '';
  if (elObs) elObs.value = '';
  if (elData) elData.value = obterDataHojeSP().iso;
  if (elCancel) elCancel.style.display = 'none';
  sincronizarMesFormCaixa();
  atualizarEstiloFormCaixa();
}

function cancelarEdicaoMovCaixa() {
  document.getElementById('caixaMovTipo').value = 'custo';
  limparFormMovCaixa();
}

function editarMovimentoCaixa(id) {
  const item = (listaMovimentosCaixaCache || []).find(m => m.id === id);
  if (!item) return;

  idMovCaixaEditando = item.id;
  document.getElementById('caixaMovTipo').value = item.tipo === 'entrada' ? 'entrada' : 'custo';
  document.getElementById('caixaMovDescricao').value = item.descricao || '';
  document.getElementById('caixaMovValor').value = Number(item.valor || 0).toFixed(2);
  document.getElementById('caixaMovData').value = item.data_movimento || obterDataHojeSP().iso;
  document.getElementById('caixaMovObservacao').value = item.observacao || '';

  if (item.chave_mes && item.chave_mes.includes('_')) {
    const [ano, mesIdx] = item.chave_mes.split('_');
    document.getElementById('caixaMovAnoSelect').value = ano;
    document.getElementById('caixaMovMesSelect').value = mesIdx;
  }

  const elCancel = document.getElementById('btnCancelarEdicaoCaixa');
  if (elCancel) elCancel.style.display = 'inline-block';
  atualizarEstiloFormCaixa();

  const card = document.getElementById('caixaFormCard');
  if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function excluirMovimentoCaixa(id) {
  if (!schemaCaixaDisponivel) return;
  const item = (listaMovimentosCaixaCache || []).find(m => m.id === id);
  const label = item ? `"${item.descricao}" (${formatarMoeda(item.valor)})` : 'este lançamento';
  if (!confirm(`Deseja excluir ${label} do Dinheiro em Caixa?`)) return;

  try {
    const { error } = await supabaseClient
      .from('caixa_admin_movimentos')
      .delete()
      .eq('id', id);
    if (error) throw error;

    if (idMovCaixaEditando === id) {
      cancelarEdicaoMovCaixa();
    }
    await carregarCaixaAdmin(false);
    mostrarToast('✅ Lançamento removido do caixa.');
  } catch (err) {
    mostrarToast('Erro ao excluir lançamento: ' + err.message, 'error');
  }
}

function renderizarTabelaCaixa() {
  const tbody = document.getElementById('tabelaCorpoCaixa');
  const resumoFiltro = document.getElementById('caixaResumoFiltro');
  if (!tbody) return;

  const periodo = document.getElementById('filtroCaixaPeriodo')?.value || 'todos';
  const tipoFiltro = document.getElementById('filtroCaixaTipo')?.value || 'todos';
  const chaveSel = ObterChaveAtual();

  const filtrados = (listaMovimentosCaixaCache || []).filter(m => {
    if (periodo === 'mes_selecionado' && m.chave_mes !== chaveSel) return false;
    if (tipoFiltro !== 'todos' && m.tipo !== tipoFiltro) return false;
    return true;
  });

  let sumEnt = 0;
  let sumCus = 0;
  filtrados.forEach(m => {
    const v = parseFloat(m.valor) || 0;
    if (m.tipo === 'entrada') sumEnt += v;
    else if (m.tipo === 'custo') sumCus += v;
  });
  const saldoF = Math.round((sumEnt - sumCus) * 100) / 100;

  if (resumoFiltro) {
    resumoFiltro.innerHTML = `
      <span>Registros: <strong>${filtrados.length}</strong></span>
      <span>Entradas: <strong style="color:#1e8449;">${formatarMoeda(sumEnt)}</strong></span>
      <span>Custos (só caixa): <strong style="color:#c0392b;">${formatarMoeda(sumCus)}</strong></span>
      <span>Saldo no filtro: <strong style="color:${saldoF < 0 ? '#c0392b' : '#16a085'};">${formatarMoeda(saldoF)}</strong></span>
    `;
  }

  tbody.innerHTML = '';
  if (!schemaCaixaDisponivel) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:#7d6608; padding:18px; background:#fef9e7;">Execute <code>sql_caixa_admin.sql</code> no Supabase SQL Editor para começar a registrar movimentações do caixa.</td></tr>';
    return;
  }

  if (filtrados.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:#7f8c8d; padding:18px;">Nenhuma movimentação registrada neste filtro.</td></tr>';
    return;
  }

  filtrados.forEach(m => {
    const isEntrada = m.tipo === 'entrada';
    const isSobraAuto = isEntrada && m.origem === 'sobra_mes';
    let badgeHtml = '<span class="caixa-badge caixa-badge-custo">➖ Custo (só caixa)</span>';
    if (isSobraAuto) {
      badgeHtml = '<span class="caixa-badge caixa-badge-sobra">📥 Sobra do mês</span>';
    } else if (isEntrada) {
      badgeHtml = '<span class="caixa-badge caixa-badge-entrada">➕ Entrada manual</span>';
    }

    const tr = document.createElement('tr');
    tr.className = isEntrada ? 'caixa-row-entrada' : 'caixa-row-custo';
    tr.innerHTML = `
      <td>${escapeHtml(formatarDataBR(m.data_movimento))}</td>
      <td><strong>${escapeHtml(formatarChaveMesLegivel(m.chave_mes))}</strong></td>
      <td>${badgeHtml}</td>
      <td>
        <strong>${escapeHtml(m.descricao)}</strong>
        ${m.observacao ? `<div style="font-size: 12px; color: #555; margin-top: 3px; white-space: pre-line;">${escapeHtml(m.observacao)}</div>` : ''}
      </td>
      <td style="font-weight: 700; color: ${isEntrada ? '#1e8449' : '#c0392b'};">
        ${isEntrada ? '+' : '−'} ${formatarMoeda(m.valor)}
      </td>
      <td>
        <div class="acoes-cell">
          <button type="button" class="btn-copy" style="padding: 5px 9px; font-size: 11px;" onclick="editarMovimentoCaixa(${m.id})">✏️ Editar</button>
          <button type="button" class="btn-danger" style="padding: 5px 9px; font-size: 11px;" onclick="excluirMovimentoCaixa(${m.id})">Excluir</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

function imprimirExtratoCaixa() {
  if (!schemaCaixaDisponivel) {
    mostrarToast('Execute sql_caixa_admin.sql no Supabase antes de imprimir o extrato.', 'warning');
    return;
  }

  const periodo = document.getElementById('filtroCaixaPeriodo')?.value || 'todos';
  const tipoFiltro = document.getElementById('filtroCaixaTipo')?.value || 'todos';
  const chaveSel = ObterChaveAtual();
  const labelPeriodo = periodo === 'mes_selecionado' ? formatarChaveMesLegivel(chaveSel) : 'Todos os meses';
  const obsGlobal = observacoesCaixaCache['global']?.texto || '';
  const obsMes = observacoesCaixaCache[chaveSel]?.texto || '';

  const filtrados = (listaMovimentosCaixaCache || []).filter(m => {
    if (periodo === 'mes_selecionado' && m.chave_mes !== chaveSel) return false;
    if (tipoFiltro !== 'todos' && m.tipo !== tipoFiltro) return false;
    return true;
  });

  let sumEnt = 0, sumCus = 0;
  let linhasHtml = '';
  filtrados.forEach(m => {
    const isEnt = m.tipo === 'entrada';
    const v = parseFloat(m.valor) || 0;
    if (isEnt) sumEnt += v; else sumCus += v;
    const tipoTxt = isEnt ? (m.origem === 'sobra_mes' ? 'Sobra do mês' : 'Entrada manual') : 'Custo (só caixa)';
    linhasHtml += `<tr>
      <td>${escapeHtml(formatarDataBR(m.data_movimento))}</td>
      <td>${escapeHtml(formatarChaveMesLegivel(m.chave_mes))}</td>
      <td>${escapeHtml(tipoTxt)}</td>
      <td><strong>${escapeHtml(m.descricao)}</strong>${m.observacao ? '<br><small style="color:#555;">' + escapeHtml(m.observacao) + '</small>' : ''}</td>
      <td style="text-align:right;font-weight:bold;color:${isEnt ? '#1e8449' : '#c0392b'};">${isEnt ? '+' : '−'} ${formatarMoeda(v)}</td>
    </tr>`;
  });

  const saldoFinal = Math.round((sumEnt - sumCus) * 100) / 100;
  const janela = window.open('', '_blank', 'width=920,height=740');
  if (!janela) {
    mostrarToast('O navegador bloqueou a janela de impressão. Permita pop-ups para este site.', 'warning');
    return;
  }

  const obsBloco = (obsGlobal || obsMes)
    ? `<div class="obs-box">
        ${obsGlobal ? `<div><strong>Observação Geral:</strong> ${escapeHtml(obsGlobal)}</div>` : ''}
        ${obsMes ? `<div style="margin-top:6px;"><strong>Observação de ${escapeHtml(formatarChaveMesLegivel(chaveSel))}:</strong> ${escapeHtml(obsMes)}</div>` : ''}
      </div>`
    : '';

  janela.document.write(`<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Extrato Dinheiro em Caixa</title>
    <style>
      body { font-family: Arial, sans-serif; padding: 24px; color: #2c3e50; }
      h2 { text-align: center; margin-bottom: 4px; }
      .sub { text-align: center; color: #666; font-size: 13px; margin-bottom: 18px; }
      .obs-box { background: #f4f8fb; border-left: 4px solid #2980b9; padding: 10px 14px; font-size: 13px; margin-bottom: 16px; white-space: pre-line; }
      .resumo { display: flex; gap: 14px; margin-bottom: 16px; flex-wrap: wrap; }
      .card { flex: 1; min-width: 160px; border: 1px solid #d5dbdb; border-radius: 6px; padding: 10px 14px; }
      .card span { display: block; font-size: 11px; text-transform: uppercase; color: #666; }
      .card strong { font-size: 17px; }
      table { width: 100%; border-collapse: collapse; margin-top: 8px; }
      th, td { border: 1px solid #ccc; padding: 8px 10px; font-size: 13px; text-align: left; vertical-align: top; }
      th { background: #34495e; color: #fff; }
      @media print { .no-print { display: none; } }
    </style></head><body>
    <h2>Extrato — Dinheiro em Caixa (Reserva)</h2>
    <div class="sub">Período: ${escapeHtml(labelPeriodo)} • Gerado em ${new Date().toLocaleString('pt-BR')}</div>
    ${obsBloco}
    <div class="resumo">
      <div class="card"><span>Entradas</span><strong style="color:#1e8449;">${formatarMoeda(sumEnt)}</strong></div>
      <div class="card"><span>Custos (só do caixa)</span><strong style="color:#c0392b;">${formatarMoeda(sumCus)}</strong></div>
      <div class="card"><span>Saldo no filtro</span><strong style="color:${saldoFinal < 0 ? '#c0392b' : '#16a085'};">${formatarMoeda(saldoFinal)}</strong></div>
    </div>
    <table>
      <thead><tr><th style="width:95px;">Data</th><th style="width:110px;">Mês Ref.</th><th style="width:120px;">Tipo</th><th>Descrição / Observação</th><th style="width:125px;text-align:right;">Valor</th></tr></thead>
      <tbody>${linhasHtml || '<tr><td colspan="5" style="text-align:center;color:#777;">Sem lançamentos neste filtro.</td></tr>'}</tbody>
    </table>
    <div class="no-print" style="text-align:center;margin-top:20px;">
      <button onclick="window.print()" style="padding:10px 20px;font-size:14px;cursor:pointer;background:#16a085;color:#fff;border:none;border-radius:4px;font-weight:bold;">🖨️ Imprimir / Salvar PDF</button>
    </div>
  </body></html>`);
  janela.document.close();
}

// =====================================================================
// ABA 9: MONITORAMENTO DE USO DO PLANO GRATUITO (SUPABASE)
// =====================================================================

function formatarBytesDetalhado(bytes) {
  const num = Number(bytes) || 0;
  if (num <= 0) return '0 KB';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1).replace('.', ',')} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2).replace('.', ',')} GB`;
}

function formatarPercentualUso(usado, limite) {
  if (!limite || limite <= 0) return 0;
  return Math.max(0, (Number(usado) || 0) / limite * 100);
}

function aplicarEstiloCardUso(cardId, pctId, barId, pct) {
  const card = document.getElementById(cardId);
  const badge = document.getElementById(pctId);
  const bar = document.getElementById(barId);

  let nivel = 'ok';
  if (pct >= 85) nivel = 'danger';
  else if (pct >= 65) nivel = 'warn';

  if (card) {
    card.classList.remove('uso-ok', 'uso-warn', 'uso-danger');
    card.classList.add('uso-' + nivel);
  }
  if (badge) {
    badge.classList.remove('warn', 'danger');
    if (nivel !== 'ok') badge.classList.add(nivel);
    const pctTxt = pct > 0 && pct < 0.1 ? '< 0,1%' : `${pct.toFixed(1).replace('.', ',')}%`;
    badge.textContent = pctTxt;
  }
  if (bar) {
    bar.classList.remove('warn', 'danger');
    if (nivel !== 'ok') bar.classList.add(nivel);
    const largura = pct > 0 ? Math.min(100, Math.max(2, pct)) : 0;
    bar.style.width = `${largura}%`;
  }
}

async function carregarUsoSupabase(exibirAvisoErro = true) {
  if (!supabaseClient || !perfilAtual || perfilAtual.role !== 'admin') return;

  const btn = document.getElementById('btnAtualizarUsoSupabase');
  const erroBox = document.getElementById('usoErroBox');
  const statusEl = document.getElementById('usoAtualizadoEm');

  if (erroBox) erroBox.style.display = 'none';
  if (btn) {
    btn.disabled = true;
    btn.textContent = '🔄 Consultando...';
  }

  try {
    const { data, error } = await supabaseClient.rpc('obter_uso_supabase');
    if (error) throw error;
    if (!data) throw new Error('Resposta vazia do Supabase.');

    usoSupabaseJaCarregado = true;

    const dbBytes = Number(data.db_bytes) || 0;
    const storageBytes = Number(data.storage_bytes) || 0;
    const storageCount = Number(data.storage_count) || 0;
    const authTotal = Number(data.auth_total) || 0;
    const authAtivosMes = Number(data.auth_ativos_mes) || 0;
    const authAtivos30d = Number(data.auth_ativos_30d) || 0;

    // Card Storage
    const pctStorage = formatarPercentualUso(storageBytes, LIMITES_PLANO_FREE.storageBytes);
    document.getElementById('usoStorageValor').textContent = `${storageCount} ${storageCount === 1 ? 'arquivo' : 'arquivos'}`;
    document.getElementById('usoStorageSub').innerHTML =
      `<strong>${formatarBytesDetalhado(storageBytes)}</strong> usados de ${formatarBytesDetalhado(LIMITES_PLANO_FREE.storageBytes)} (restam ${formatarBytesDetalhado(Math.max(0, LIMITES_PLANO_FREE.storageBytes - storageBytes))})`;
    aplicarEstiloCardUso('usoCardStorage', 'usoStoragePct', 'usoStorageBar', pctStorage);

    // Card Banco de Dados
    const pctDb = formatarPercentualUso(dbBytes, LIMITES_PLANO_FREE.dbBytes);
    document.getElementById('usoDbValor').textContent = formatarBytesDetalhado(dbBytes);
    document.getElementById('usoDbSub').innerHTML =
      `Limite ref.: ${formatarBytesDetalhado(LIMITES_PLANO_FREE.dbBytes)} • Restam ${formatarBytesDetalhado(Math.max(0, LIMITES_PLANO_FREE.dbBytes - dbBytes))} (inclui índices e schemas internos).`;
    aplicarEstiloCardUso('usoCardDb', 'usoDbPct', 'usoDbBar', pctDb);

    // Card Auth / MAU
    const pctAuth = formatarPercentualUso(authAtivosMes, LIMITES_PLANO_FREE.mau);
    document.getElementById('usoAuthValor').textContent = `${authAtivosMes} no mês`;
    document.getElementById('usoAuthSub').innerHTML = data.auth_erro
      ? `Não foi possível ler <code>auth.users</code>: ${escapeHtml(data.auth_erro)}`
      : `${authTotal} cadastrado(s) • ${authAtivos30d} nos últimos 30 dias • Ref.: ${LIMITES_PLANO_FREE.mau.toLocaleString('pt-BR')} MAU*.`;
    aplicarEstiloCardUso('usoCardAuth', 'usoAuthPct', 'usoAuthBar', pctAuth);

    // Card Última Atividade
    const elAtivVal = document.getElementById('usoAtividadeValor');
    const elAtivBadge = document.getElementById('usoAtividadeBadge');
    const elAtivSub = document.getElementById('usoAtividadeSub');
    if (data.ultima_atividade) {
      const dtAtiv = new Date(data.ultima_atividade);
      const diasSemGravacao = Math.floor((Date.now() - dtAtiv.getTime()) / (1000 * 60 * 60 * 24));
      elAtivVal.textContent = dtAtiv.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
      elAtivBadge.classList.remove('warn', 'danger');
      if (diasSemGravacao >= 5) {
        elAtivBadge.classList.add('warn');
        elAtivBadge.textContent = `${diasSemGravacao}d`;
      } else {
        elAtivBadge.textContent = diasSemGravacao <= 0 ? 'Hoje' : `Há ${diasSemGravacao}d`;
      }
      elAtivSub.innerHTML = 'Última gravação nas tabelas do app. O <code>keepalive.yml</code> evita pausa após 7 dias sem acesso.';
    } else {
      elAtivVal.textContent = 'Sem registros';
      elAtivBadge.textContent = '--';
    }

    // Tabela por Bucket
    const tbodyBuckets = document.getElementById('tabelaUsoBuckets');
    const buckets = Array.isArray(data.buckets) ? data.buckets : [];
    tbodyBuckets.innerHTML = '';
    if (buckets.length === 0) {
      tbodyBuckets.innerHTML = '<tr><td colspan="5" style="text-align:center; color:#7f8c8d; padding:14px;">Nenhum bucket encontrado.</td></tr>';
    } else {
      buckets.forEach(b => {
        const limiteArq = b.limite_arquivo_bytes
          ? `${formatarBytesDetalhado(b.limite_arquivo_bytes)} (ref. Free: 50 MB)`
          : 'Padrão do projeto (ref. Free: 50 MB)';
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td><strong>${escapeHtml(b.bucket)}</strong></td>
          <td>${Number(b.qtd_arquivos) || 0}</td>
          <td><strong>${formatarBytesDetalhado(b.bytes_usados)}</strong></td>
          <td>${escapeHtml(limiteArq)}</td>
          <td>${b.publico ? '🌐 Público' : '🔒 Privado'}</td>
        `;
        tbodyBuckets.appendChild(tr);
      });
    }

    // Tabela de Tabelas public
    const tbodyTabelas = document.getElementById('tabelaUsoTabelas');
    const tabelas = Array.isArray(data.tabelas) ? data.tabelas : [];
    tbodyTabelas.innerHTML = '';
    if (tabelas.length === 0) {
      tbodyTabelas.innerHTML = '<tr><td colspan="4" style="text-align:center; color:#7f8c8d; padding:14px;">Nenhuma tabela encontrada.</td></tr>';
    } else {
      tabelas.forEach(t => {
        const tBytes = Number(t.bytes) || 0;
        const pctTbl = formatarPercentualUso(tBytes, LIMITES_PLANO_FREE.dbBytes);
        const pctTblTxt = pctTbl > 0 && pctTbl < 0.01 ? '< 0,01%' : `${pctTbl.toFixed(2).replace('.', ',')}%`;
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td><span class="uso-mono">${escapeHtml(t.tabela)}</span></td>
          <td>${(Number(t.registros) || 0).toLocaleString('pt-BR')}</td>
          <td>${formatarBytesDetalhado(tBytes)}</td>
          <td>${pctTblTxt}</td>
        `;
        tbodyTabelas.appendChild(tr);
      });
    }

    // Tabela Maiores Arquivos
    const tbodyMaiores = document.getElementById('tabelaUsoMaioresArquivos');
    const maiores = Array.isArray(data.maiores_arquivos) ? data.maiores_arquivos : [];
    tbodyMaiores.innerHTML = '';
    if (maiores.length === 0) {
      tbodyMaiores.innerHTML = '<tr><td colspan="6" style="text-align:center; color:#7f8c8d; padding:14px;">Nenhum arquivo enviado ao Storage ainda.</td></tr>';
    } else {
      maiores.forEach(arq => {
        const tr = document.createElement('tr');
        const dtEnv = arq.criado_em ? new Date(arq.criado_em).toLocaleDateString('pt-BR') : '-';
        tr.innerHTML = `
          <td><strong>${escapeHtml(arq.bucket)}</strong></td>
          <td><span class="uso-mono">${escapeHtml(arq.caminho)}</span></td>
          <td><strong>${formatarBytesDetalhado(arq.bytes)}</strong></td>
          <td>${escapeHtml(arq.mime || '-')}</td>
          <td>${escapeHtml(dtEnv)}</td>
          <td></td>
        `;
        const tdAcao = tr.lastElementChild;
        const btnVer = document.createElement('button');
        btnVer.type = 'button';
        btnVer.className = 'btn-copy';
        btnVer.style.padding = '5px 10px';
        btnVer.style.fontSize = '11px';
        btnVer.textContent = '👁️ Ver';
        btnVer.addEventListener('click', () => {
          visualizarArquivoStorage(arq.caminho, `${arq.bucket} — ${arq.caminho}`, arq.bucket);
        });
        tdAcao.appendChild(btnVer);
        tbodyMaiores.appendChild(tr);
      });
    }

    if (statusEl) {
      const dtLeitura = new Date(data.coletado_em || Date.now()).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'medium' });
      statusEl.textContent = `Última leitura do banco: ${dtLeitura}`;
    }

    if (exibirAvisoErro) {
      mostrarToast('✅ Dados de uso do Supabase atualizados!', 'success', 2600);
    }
  } catch (err) {
    console.error('Erro ao consultar uso do Supabase:', err);
    if (erroBox) {
      const msg = String(err.message || err);
      if (msg.toLowerCase().includes('obter_uso_supabase') || msg.toLowerCase().includes('could not find the function')) {
        erroBox.innerHTML = '⚠️ <strong>Função SQL ainda não criada no Supabase:</strong> Abra o <em>SQL Editor</em> do Supabase, execute o arquivo <code>sql_uso_supabase.sql</code> (ou a nova parte final do <code>supabase_setup.sql</code>) e depois clique em <strong>🔄 Atualizar Uso</strong>.';
      } else {
        erroBox.innerHTML = `⚠️ <strong>Erro ao consultar uso do plano:</strong> ${escapeHtml(msg)}`;
      }
      erroBox.style.display = 'block';
    }
    if (exibirAvisoErro) {
      mostrarToast('Não foi possível consultar o uso do plano ainda. Confira o aviso na tela.', 'warning');
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '🔄 Atualizar Uso';
    }
  }
}

// =====================================================================
// CONTROLE AUTOMÁTICO DE CACHE E ATUALIZAÇÃO (CELULAR E DESKTOP)
// =====================================================================

const CHAVE_ASSINATURA_CACHE = 'clemenceau_assinatura_arquivos_v1';
const CHAVE_RELOAD_CACHE_TS = 'clemenceau_ultimo_reload_cache_ts';
let verificandoAtualizacaoCache = false;

async function obterAssinaturaServidorArquivos() {
  const ts = Date.now();
  const arquivos = ['index.html', 'style.css', 'script.js'];

  const resultados = await Promise.all(
    arquivos.map(async (arq) => {
      try {
        const resp = await fetch(`${arq}?_cb=${ts}`, {
          method: 'HEAD',
          cache: 'no-store'
        });
        if (!resp.ok) return '';
        const etag = resp.headers.get('etag') || '';
        const lastMod = resp.headers.get('last-modified') || '';
        const len = resp.headers.get('content-length') || '';
        return `${arq}:${etag}|${lastMod}|${len}`;
      } catch (e) {
        return '';
      }
    })
  );

  const validos = resultados.filter(Boolean);
  return validos.length === arquivos.length ? validos.join(';') : '';
}

async function forcarLimpezaCacheERecarregar(novaAssinatura) {
  const agora = Date.now();
  const ultimoReload = parseInt(sessionStorage.getItem(CHAVE_RELOAD_CACHE_TS) || '0', 10);

  // Trava de segurança: impede qualquer recarregamento repetido em menos de 30 segundos
  if (agora - ultimoReload < 30000) {
    return;
  }

  sessionStorage.setItem(CHAVE_RELOAD_CACHE_TS, String(agora));
  localStorage.setItem(CHAVE_ASSINATURA_CACHE, novaAssinatura);

  mostrarToast('🔄 Nova atualização detectada! Atualizando o sistema...', 'info', 2500);

  try {
    if ('caches' in window) {
      const nomesCaches = await caches.keys();
      await Promise.all(nomesCaches.map(nome => caches.delete(nome)));
    }

    const alvoRaiz = window.location.pathname || './';
    await Promise.allSettled([
      fetch(alvoRaiz, { cache: 'reload' }),
      fetch('index.html', { cache: 'reload' }),
      fetch('style.css', { cache: 'reload' }),
      fetch('script.js', { cache: 'reload' }),
      fetch('config.js', { cache: 'reload' })
    ]);
  } catch (e) {
    console.warn('Aviso ao renovar cache:', e);
  }

  setTimeout(() => {
    window.location.reload();
  }, 650);
}

async function verificarAtualizacaoAutomaticaCache() {
  if (!window.location.protocol.startsWith('http')) return;
  if (verificandoAtualizacaoCache) return;

  verificandoAtualizacaoCache = true;
  try {
    const assinaturaAtual = await obterAssinaturaServidorArquivos();
    if (!assinaturaAtual) return;

    const assinaturaSalva = localStorage.getItem(CHAVE_ASSINATURA_CACHE);
    if (!assinaturaSalva) {
      localStorage.setItem(CHAVE_ASSINATURA_CACHE, assinaturaAtual);
      return;
    }

    if (assinaturaSalva !== assinaturaAtual) {
      await forcarLimpezaCacheERecarregar(assinaturaAtual);
    }
  } finally {
    verificandoAtualizacaoCache = false;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    verificarAtualizacaoAutomaticaCache();
  }
});

function ligarRastreamentoDirtyTabelas() {
  ['tabelaCorpoUnidades', 'tabelaCorpoGastos', 'tabelaCorpoContas'].forEach(tbodyId => {
    const tbody = document.getElementById(tbodyId);
    if (!tbody || tbody.dataset.dirtyBound === '1') return;
    tbody.dataset.dirtyBound = '1';
    const marcar = (e) => {
      const tr = e.target && e.target.closest ? e.target.closest('tr') : null;
      if (tr) tr.setAttribute('data-dirty', '1');
    };
    tbody.addEventListener('input', marcar);
    tbody.addEventListener('change', marcar);
  });
}

window.addEventListener('beforeunload', (e) => {
  if (timerAutoSave || salvandoEstadoAgora || temAlteracoesPendentesSalvar) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// Inicializa áreas de arrastar arquivos, rastreio seguro de alterações, cache e aplicação
inicializarDropzones();
ligarRastreamentoDirtyTabelas();
verificarAtualizacaoAutomaticaCache();
iniciarAplicacao();


