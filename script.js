const nomesMeses = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", 
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
];

const ADMIN_PADRAO_NOME = "Otavio Pereira Tristão";
const ADMIN_PADRAO_CPF = "098.999.226-84";

const PIX_PADRAO_CHAVE = "32999301068";
const PIX_PADRAO_BENEFICIARIO = "Rosemeire Correa Elizeu Dutra";
const WHATSAPP_DINHEIRO_NOME = "Otavio";
const WHATSAPP_DINHEIRO_NUMERO = "5532999961451";

// Limites de tamanho para upload de comprovantes
const MAX_TAMANHO_PDF_MB = 2;              // Máximo permitido para PDFs (2 MB)
const MAX_TAMANHO_IMAGEM_ORIGINAL_MB = 15; // Máximo permitido para imagem bruta antes de comprimir (15 MB)
const MAX_TAMANHO_FINAL_UPLOAD_MB = 2;     // Máximo final enviado ao Supabase após otimização (2 MB)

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
  locador: ADMIN_PADRAO_NOME,
  cpf: ADMIN_PADRAO_CPF,
  beneficiarioPix: PIX_PADRAO_BENEFICIARIO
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
      erroBox.textContent = (data && data.erro) ? data.erro : 'Link de convite inválido ou expirado.';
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
      campoDataOcorr.value = new Date().toISOString().split('T')[0];
    }
    sincronizarMesCobrancaOcorrencia();
    await carregarListaPerfis();
    await carregarData();
    await carregarConvitesAdmin();
    await carregarOcorrenciasAdmin();
    await carregarDocumentosAdmin();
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

  const { data: configs } = await supabaseClient
    .from('config_mensal')
    .select('*')
    .in('chave_mes', [chaveMes, 'global']);

  const cfgGlobal = (configs || []).find(c => c.chave_mes === 'global') || {};
  const cfgMes = (configs || []).find(c => c.chave_mes === chaveMes) || {};
  const chavePix = cfgMes.chave_pix || cfgGlobal.chave_pix || PIX_PADRAO_CHAVE;
  const beneficiarioPix = cfgMes.beneficiario_pix || cfgGlobal.beneficiario_pix || PIX_PADRAO_BENEFICIARIO;
  const cpfDono = cfgGlobal.cpf_dono || cfgMes.cpf_dono || '';
  configReciboAtual = {
    locador: ADMIN_PADRAO_NOME,
    cpf: ADMIN_PADRAO_CPF,
    beneficiarioPix: beneficiarioPix
  };

  const inputChave = document.getElementById('moradorChavePixInput');
  const txtBenef = document.getElementById('moradorBeneficiarioPix');
  inputChave.value = chavePix;
  txtBenef.textContent = beneficiarioPix
    ? `Favorecido: ${beneficiarioPix}`
    : 'Copie a chave abaixo para realizar o pagamento no aplicativo do seu banco:';

  const u = (unidades && unidades.length > 0) ? unidades[0] : null;
  const inscricaoAtual = (u && u.inscricao_iptu) ? u.inscricao_iptu : (perfilAtual.inscricao_iptu || '');
  atualizarAbaIptuMorador(inscricaoAtual, cpfDono, {
    apt: u?.apt || perfilAtual.apt,
    morador: u?.morador || perfilAtual.morador,
    data_entrada: perfilAtual.data_entrada || ''
  });

  if (error || !u) {
    dadosUnidadeMoradorAtual = null;
    semLancamento.style.display = 'block';
    conteudoMes.style.display = 'none';
    const badge = document.getElementById('moradorStatusBadge');
    badge.className = 'badge-grande badge-pendente';
    badge.textContent = 'Sem lançamento';
    return;
  }

  dadosUnidadeMoradorAtual = u;
  semLancamento.style.display = 'none';
  conteudoMes.style.display = 'block';

  const entradaSub = perfilAtual.data_entrada ? ` • Entrada: ${formatarDataBR(perfilAtual.data_entrada)}` : '';
  document.getElementById('moradorSubtitulo').textContent = 
    `Unidade: ${u.apt}${u.morador ? ' — ' + u.morador : ''}${entradaSub}`;

  const valAluguel = parseFloat(u.valor_aluguel) || 0;
  const valCond = parseFloat(u.valor_condominio) || 0;
  const valMulta = parseFloat(u.valor_multa) || 0;
  const valTotal = parseFloat(u.valor) || (valAluguel + valCond + valMulta);
  const v1 = parseFloat(u.valor1) || 0;
  const v2 = parseFloat(u.valor2) || 0;

  document.getElementById('moradorValorTotal').textContent = formatarMoeda(valTotal);
  const detalheEl = document.getElementById('moradorDetalheAluguelCond');
  const partesDetalhe = [];
  if (valAluguel > 0 || valCond > 0) {
    partesDetalhe.push(`Aluguel: ${formatarMoeda(valAluguel)}`);
    partesDetalhe.push(`Condomínio: ${formatarMoeda(valCond)}`);
  } else if (valMulta > 0 && valTotal > valMulta) {
    partesDetalhe.push(`Base: ${formatarMoeda(valTotal - valMulta)}`);
  }
  if (valMulta > 0) {
    partesDetalhe.push(`<strong style="color:#c0392b;">Multas: ${formatarMoeda(valMulta)}</strong>`);
  }
  detalheEl.innerHTML = partesDetalhe.join(' + ');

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
  document.getElementById('moradorValor1').value = u.valor1 || valTotal || '';
  document.getElementById('moradorValor2').value = u.valor2 || '';
  document.getElementById('moradorDataInput').value = u.data_pagto || new Date().toISOString().split('T')[0];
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
    atualizarVisibilidadePixMorador();
  } else {
    badge.className = 'badge-grande badge-pendente';
    badge.textContent = '🔴 Pendente';
    blocoPago.style.display = 'none';
    if (avisoAguardando) avisoAguardando.style.display = 'none';
    blocoUpload.style.display = 'block';
    atualizarVisibilidadePixMorador();
  }

  const prev1 = document.getElementById('moradorPreview1');
  if (u.comprovante_url1) {
    prev1.innerHTML = `<span style="color:#27ae60; font-weight:bold;">✅ Comprovante 1 já enviado</span> — 
      <a href="#" onclick="visualizarArquivoStorage('${escapeHtml(u.comprovante_url1)}', 'Comprovante Parte 1'); return false;">Visualizar arquivo</a>`;
  } else {
    prev1.innerHTML = '<span style="color:#7f8c8d;">Nenhum arquivo enviado ainda.</span>';
  }

  const prev2 = document.getElementById('moradorPreview2');
  if (u.comprovante_url2) {
    prev2.innerHTML = `<span style="color:#27ae60; font-weight:bold;">✅ Comprovante 2 já enviado</span> — 
      <a href="#" onclick="visualizarArquivoStorage('${escapeHtml(u.comprovante_url2)}', 'Comprovante Parte 2'); return false;">Visualizar arquivo</a>`;
  } else {
    prev2.innerHTML = '';
  }
}

function atualizarVisibilidadePixMorador() {
  const modo1 = document.getElementById('moradorModo1')?.value || 'Pix';
  const modo2 = document.getElementById('moradorModo2')?.value || '';

  const boxComp1 = document.getElementById('moradorBoxComprovante1');
  const boxValor2 = document.getElementById('moradorBoxValor2');
  const boxComp2 = document.getElementById('moradorBoxComprovante2');
  const blocoChave = document.getElementById('moradorBlocoChavePix');
  const blocoDinheiro = document.getElementById('moradorBlocoDinheiro');
  const btnEnviar = document.getElementById('btnEnviarComprovante');

  const isPix1 = (modo1 === 'Pix');
  const isPix2 = (modo2 === 'Pix');
  const isPresencial1 = (modo1 === 'Dinheiro' || modo1 === 'Cheque');
  const isPresencial2 = (modo2 === 'Dinheiro' || modo2 === 'Cheque');

  if (boxComp1) boxComp1.style.display = isPix1 ? 'block' : 'none';
  if (boxValor2) boxValor2.style.display = modo2 ? 'block' : 'none';
  if (boxComp2) boxComp2.style.display = isPix2 ? 'block' : 'none';
  if (blocoChave) blocoChave.style.display = (isPix1 || isPix2) ? 'block' : 'none';
  if (blocoDinheiro) {
    blocoDinheiro.style.display = (isPresencial1 || isPresencial2) ? 'block' : 'none';
    if (isPresencial1 || isPresencial2) {
      atualizarLinkWhatsappDinheiro();
    }
  }

  if (btnEnviar) {
    if (isPix1 || isPix2) {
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

  const tituloEl = document.getElementById('moradorTituloPresencial');
  const textoEl = document.getElementById('moradorTextoPresencial');

  if (tituloEl && textoEl) {
    if (temDinheiro && temCheque) {
      tituloEl.textContent = '💵🧾 Pagamento em Dinheiro e Cheque';
      textoEl.innerHTML = `Para combinar a entrega do pagamento em dinheiro e cheque, clique no botão abaixo para iniciar uma conversa no WhatsApp com <strong>${WHATSAPP_DINHEIRO_NOME}</strong>:`;
    } else if (temCheque) {
      tituloEl.textContent = '🧾 Pagamento em Cheque';
      textoEl.innerHTML = `Para combinar a entrega do pagamento em cheque, clique no botão abaixo para iniciar uma conversa no WhatsApp com <strong>${WHATSAPP_DINHEIRO_NOME}</strong>:`;
    } else {
      tituloEl.textContent = '💵 Pagamento em Dinheiro';
      textoEl.innerHTML = `Para combinar a entrega do pagamento em dinheiro, clique no botão abaixo para iniciar uma conversa no WhatsApp com <strong>${WHATSAPP_DINHEIRO_NOME}</strong>:`;
    }
  }

  const mesIndex = document.getElementById('moradorMesSelect')?.value;
  const ano = document.getElementById('moradorAnoSelect')?.value || '';
  const nomeMes = mesIndex !== undefined ? nomesMeses[mesIndex] : '';

  const apt = dadosUnidadeMoradorAtual?.apt || perfilAtual?.apt || '';
  const morador = dadosUnidadeMoradorAtual?.morador || perfilAtual?.morador || '';

  const saudacao = `Olá ${WHATSAPP_DINHEIRO_NOME}!`;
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
  linkEl.href = `https://wa.me/${WHATSAPP_DINHEIRO_NUMERO}?text=${encodeURIComponent(mensagem)}`;
}

function copiarChavePix() {
  const input = document.getElementById('moradorChavePixInput');
  const chave = input?.value || PIX_PADRAO_CHAVE;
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
      nomePix2 = `[PIX-P2-${nomeMes}-${ano}]_${pastaApt}_${moradorLimpo}`;
    } else if (modo2 !== 'Pix' && dadosUnidadeMoradorAtual.comprovante_url2) {
      arquivosAntigosSubstituidos.push(dadosUnidadeMoradorAtual.comprovante_url2);
    }

    if (arquivosAntigosSubstituidos.length > 0) {
      await supabaseClient.storage.from('comprovantes').remove(arquivosAntigosSubstituidos);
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

    const msgSucesso = (modo1 === 'Pix' || modo2 === 'Pix')
      ? '✅ Comprovante Pix enviado com sucesso! A administração irá conferir e liberar o seu recibo.'
      : `✅ Pagamento via ${modo1} informado com sucesso! A administração irá conferir e liberar o seu recibo.`;
    mostrarToast(msgSucesso);
    await carregarDadosMorador();
  } catch (err) {
    mostrarToast('Erro ao enviar informações de pagamento: ' + err.message);
  } finally {
    btn.disabled = false;
    atualizarVisibilidadePixMorador();
  }
}

function gerarReciboMorador() {
  if (!dadosUnidadeMoradorAtual || !dadosUnidadeMoradorAtual.pago) return;
  const u = dadosUnidadeMoradorAtual;
  const v1 = parseFloat(u.valor1) || 0;
  const v2 = parseFloat(u.valor2) || 0;
  const total = (v1 + v2) > 0 ? (v1 + v2) : (parseFloat(u.valor) || 0);
  const mesIndex = document.getElementById('moradorMesSelect').value;
  const ano = document.getElementById('moradorAnoSelect').value;

  abrirJanelaRecibo(
    u.apt, u.morador, total, u.data_pagto, nomesMeses[mesIndex], ano,
    parseFloat(u.valor_aluguel) || 0, parseFloat(u.valor_condominio) || 0, parseFloat(u.valor_multa) || 0,
    {
      modo1: u.modo1 || '',
      valor1: v1,
      modo2: u.modo2 || '',
      valor2: v2,
      locador: ADMIN_PADRAO_NOME,
      cpfLocador: ADMIN_PADRAO_CPF,
      beneficiarioPix: configReciboAtual.beneficiarioPix || PIX_PADRAO_BENEFICIARIO,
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
}

function ObterChaveAtual() {
  return document.getElementById('anoSelect').value + '_' + document.getElementById('mesSelect').value;
}

function agendarSalvar() {
  setStatusSync('sync-saving', '⏳ Alterações pendentes...');
  if (timerAutoSave) clearTimeout(timerAutoSave);
  timerAutoSave = setTimeout(() => {
    salvarEstado();
  }, 1400);
}

async function salvarEstadoImediato() {
  if (timerAutoSave) clearTimeout(timerAutoSave);
  await salvarEstado();
}

async function carregarData() {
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
    const [resUnidades, resGastos, resContas, resConfigs] = await Promise.all([
      supabaseClient.from('unidades_mensais').select('*').eq('chave_mes', chave).order('id', { ascending: true }),
      supabaseClient.from('gastos_mensais').select('*').eq('chave_mes', chave).order('id', { ascending: true }),
      supabaseClient.from('contas_mensais').select('*').eq('chave_mes', chave).order('id', { ascending: true }),
      supabaseClient.from('config_mensal').select('*').in('chave_mes', [chave, 'global'])
    ]);

    const cfgGlobal = (resConfigs.data || []).find(c => c.chave_mes === 'global') || {};
    const cfgMes = (resConfigs.data || []).find(c => c.chave_mes === chave) || {};

    const benefAtual = cfgMes.beneficiario_pix || cfgGlobal.beneficiario_pix || PIX_PADRAO_BENEFICIARIO;
    const cpfAtual = cfgGlobal.cpf_dono || cfgMes.cpf_dono || '';
    configReciboAtual = {
      locador: ADMIN_PADRAO_NOME,
      cpf: ADMIN_PADRAO_CPF,
      beneficiarioPix: benefAtual
    };

    document.getElementById('chavePixGlobal').value = cfgMes.chave_pix || cfgGlobal.chave_pix || PIX_PADRAO_CHAVE;
    document.getElementById('beneficiarioPixGlobal').value = benefAtual;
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
      gastos.forEach(g => adicionarLinhaGastoComDados(g.nome, g.valor));
    }

    const contas = resContas.data || [];
    if (contas.length === 0) {
      adicionarLinhaConta(false);
    } else {
      contas.forEach(c => adicionarLinhaContaComDados(c.nome, c.data_vencimento, c.valor, c.pago));
    }

    calcularTotais();
    renderizarAbaComprovantes();
    atualizarSelectUnidadesOcorrencia();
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
  const totalInput = tr.querySelector('.valor-total');
  const val1Input = tr.querySelector('.valor-1');
  const pago = tr.querySelector('.check-pago')?.checked || false;

  if (aluguel > 0 || condominio > 0 || multa > 0) {
    const soma = (aluguel + condominio + multa).toFixed(2);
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
  tr.setAttribute('data-statuspix', statusPix);
  tr.setAttribute('data-obspix', obsPix);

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
    <td><input type="number" step="0.01" class="valor-multa" placeholder="0.00" value="${escapeHtml(valorMulta)}" style="${parseFloat(valorMulta) > 0 ? 'color:#c0392b; font-weight:bold; background:#fff5f5;' : ''}" oninput="recalcularTotalLinhaUnidade(this); agendarSalvar(); calcularTotais();"></td>
    <td><input type="number" step="0.01" class="valor-total" placeholder="2000.00" value="${escapeHtml(valorTotal)}" oninput="agendarSalvar()"></td>
    <td>
      <div style="margin-bottom: 6px; padding-bottom: 6px; border-bottom: 1px dashed #ccc;">
        <div style="display:flex; gap:4px; align-items:center;">
          <span style="font-size:10px; font-weight:bold;">1:</span>
          <input type="number" step="0.01" class="valor-1" placeholder="R$" value="${escapeHtml(valor1)}" oninput="agendarSalvar(); calcularTotais();" style="width: 72px;">
          <select class="modo-1" onchange="alterarModoPagamento(this, 1); agendarSalvar(); calcularTotais();" style="width: 82px;">
            ${opcoesModo(modo1)}
          </select>
        </div>
        <div class="pix-area-1"></div>
      </div>
      <div style="display:flex; gap:4px; align-items:center;">
        <span style="font-size:10px; font-weight:bold;">2:</span>
        <input type="number" step="0.01" class="valor-2" placeholder="R$" value="${escapeHtml(valor2)}" oninput="agendarSalvar(); calcularTotais();" style="width: 72px;">
        <select class="modo-2" onchange="alterarModoPagamento(this, 2); agendarSalvar(); calcularTotais();" style="width: 82px;">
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

function adicionarLinhaGastoComDados(nome = '', valor = '') {
  const tabela = document.getElementById('tabelaCorpoGastos');
  const tr = document.createElement('tr');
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

function adicionarLinhaContaComDados(nome = '', dataVencimento = '', valor = '', pago = false) {
  const tabela = document.getElementById('tabelaCorpoContas');
  const tr = document.createElement('tr');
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
  const statusTexto = checkbox.nextElementSibling;
  if (checkbox.checked) {
    tr.classList.remove('linha-analise');
    tr.classList.add('linha-paga');
    tr.setAttribute('data-statuspix', 'aprovado');
    statusTexto.textContent = 'Pago';
    statusTexto.className = 'status-texto status-pago';
  } else {
    tr.classList.remove('linha-paga');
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

function alterarModoPagamento(selectElement, numParte) {
  const td = selectElement.closest('td');
  const tr = selectElement.closest('tr');
  const pixArea = td.querySelector('.pix-area-' + numParte);
  const urlAnexo = tr.getAttribute('data-url' + numParte);
  const statusPix = tr.getAttribute('data-statuspix') || 'pendente';
  const pago = tr.querySelector('.check-pago')?.checked || false;

  if (selectElement.value === 'Pix') {
    if (urlAnexo) {
      pixArea.innerHTML = `<div class="pix-container">
        <a href="#" class="info-badge no-print" style="color: #16a085; font-weight: bold;" onclick="visualizarArquivoStorage('${escapeHtml(urlAnexo)}', 'Comprovante Pix - Parte ${numParte}'); return false;">
          📎 Ver Comprovante P${numParte}
        </a>
      </div>`;
    } else {
      pixArea.innerHTML = '<div class="pix-container"><span class="info-badge no-print" style="color: #2980b9;">👉 Aba Comprovantes</span></div>';
    }
  } else if (selectElement.value && !pago && statusPix === 'em_analise' && numParte === 1) {
    pixArea.innerHTML = `<div class="pix-container"><span class="info-badge no-print" style="color: #d68910; font-weight: bold;">⏳ Informado pelo morador (${escapeHtml(selectElement.value)})</span></div>`;
  } else {
    pixArea.innerHTML = '';
  }
  renderizarAbaComprovantes();
}

function removerLinha(btn) {
  if (!confirm('Deseja realmente excluir esta linha?')) return;
  const tr = btn.closest('tr');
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

  linhasUnidades.forEach((linha, index) => {
    const modo1 = linha.querySelector('.modo-1').value;
    const modo2 = linha.querySelector('.modo-2').value;
    const url1 = linha.getAttribute('data-url1') || '';
    const url2 = linha.getAttribute('data-url2') || '';
    const statusPix = linha.getAttribute('data-statuspix') || 'pendente';

    if (modo1 === 'Pix' || modo2 === 'Pix' || url1 || url2) {
      if (statusPix === 'em_analise') contadorEmAnalise++;

      const inputsTexto = linha.querySelectorAll('input[type="text"]');
      const apt = inputsTexto[0].value || 'Unidade';
      const morador = inputsTexto[1].value || 'Morador';
      const pago = linha.querySelector('.check-pago').checked;

      const dataPagto = linha.querySelector('input[type="date"]').value;
      const dataFormatada = formatarDataBR(dataPagto);

      let valorPixTotal = 0;
      if (modo1 === 'Pix') valorPixTotal += parseFloat(linha.querySelector('.valor-1').value) || 0;
      if (modo2 === 'Pix') valorPixTotal += parseFloat(linha.querySelector('.valor-2').value) || 0;

      let botoesAnexoHtml = '';
      if (url1) {
        botoesAnexoHtml += `<button type="button" class="btn-copy" style="padding: 5px 9px; font-size: 11px; margin: 2px;" onclick="visualizarArquivoStorage('${escapeHtml(url1)}', 'Comprovante P1 — ${escapeHtml(apt)} (${escapeHtml(morador)})')">👁️ Ver P1</button>`;
      }
      if (url2) {
        botoesAnexoHtml += `<button type="button" class="btn-copy" style="padding: 5px 9px; font-size: 11px; margin: 2px;" onclick="visualizarArquivoStorage('${escapeHtml(url2)}', 'Comprovante P2 — ${escapeHtml(apt)} (${escapeHtml(morador)})')">👁️ Ver P2</button>`;
      }
      if (!url1 && !url2) {
        botoesAnexoHtml = '<span style="color:#95a5a6; font-size:12px;">Sem anexo (lançado manual)</span>';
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
        conferenciaHtml = '<span class="status-texto status-pago">✅ Confirmado / Pago</span>';
      } else {
        conferenciaHtml = `
          <div style="display:flex; gap:4px; flex-wrap:wrap;">
            <button type="button" class="btn-add" style="padding: 5px 8px; font-size: 11px;" onclick="aprovarComprovantePix(${index})">✅ Confirmar</button>
            ${(url1 || url2) ? `<button type="button" class="btn-warning" style="padding: 5px 8px; font-size: 11px;" onclick="recusarComprovantePix(${index})">↩️ Recusar</button>` : ''}
          </div>
          ${statusPix === 'em_analise' ? '<div style="font-size:11px; color:#d68910; font-weight:bold; margin-top:3px;">⏳ Enviado pelo morador</div>' : ''}
        `;
      }

      const tr = document.createElement('tr');
      if (statusPix === 'em_analise' && !pago) tr.classList.add('linha-analise');

      tr.innerHTML = `
        <td><strong>${escapeHtml(apt)}</strong></td>
        <td>${escapeHtml(morador)}</td>
        <td>${dataFormatada}</td>
        <td style="font-weight: bold; color: #27ae60;">${formatarMoeda(valorPixTotal)}</td>
        <td>${botoesAnexoHtml}</td>
        <td>${inputsHtml}</td>
        <td class="no-print">${conferenciaHtml}</td>
      `;
      tabela.appendChild(tr);
    }
  });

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

  const dateInput = tr.querySelector('input[type="date"]');
  if (!dateInput.value) {
    dateInput.value = new Date().toISOString().split('T')[0];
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

  if (arquivosParaApagar.length > 0 && supabaseClient) {
    const { error: storageErr } = await supabaseClient.storage
      .from('comprovantes')
      .remove(arquivosParaApagar);
    if (storageErr) {
      console.warn('Aviso ao apagar comprovante(s) no Storage:', storageErr.message);
    }
  }

  tr.setAttribute('data-url1', '');
  tr.setAttribute('data-url2', '');
  tr.setAttribute('data-nomepix1', '');
  tr.setAttribute('data-nomepix2', '');
  tr.classList.remove('linha-analise');
  tr.setAttribute('data-statuspix', 'recusado');
  tr.setAttribute('data-obspix', motivo || 'Comprovante recusado pela administração. Por favor, reenvie.');

  const selectModo1 = tr.querySelector('.modo-1');
  const selectModo2 = tr.querySelector('.modo-2');
  if (selectModo1) alterarModoPagamento(selectModo1, 1);
  if (selectModo2) alterarModoPagamento(selectModo2, 2);

  renderizarAbaComprovantes();
  await salvarEstadoImediato();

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
      window.open(montarLinkWhatsapp(perfilDest.celular, msgPix), '_blank');
    }
  } else {
    mostrarToast('Comprovante recusado e arquivo apagado do banco de dados. O morador poderá anexar um novo comprovante.');
  }
}

// =====================================================================
// SALVAMENTO NO SUPABASE
// =====================================================================

async function salvarEstado() {
  if (!supabaseClient || !perfilAtual || perfilAtual.role !== 'admin') return;

  const chave = ObterChaveAtual();
  setStatusSync('sync-saving', '⏳ Salvando na nuvem...');

  const unidades = [];
  document.querySelectorAll('#tabelaCorpoUnidades tr').forEach(linha => {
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

    if (apt || morador || valorTotal || valorAluguel || valorCondominio || valor1 || valor2) {
      unidades.push({
        chave_mes: chave,
        apt: apt || 'Sem_Nome',
        morador,
        inscricao_iptu: inscricaoIptu,
        valor_aluguel: valorAluguel,
        valor_condominio: valorCondominio,
        valor_multa: valorMulta,
        valor: valorTotal,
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
      });
    }
  });

  const gastos = [];
  document.querySelectorAll('#tabelaCorpoGastos tr').forEach(linha => {
    const nome = linha.querySelector('input[type="text"]')?.value.trim() || '';
    const valor = parseFloat(linha.querySelector('.gasto-valor')?.value) || 0;
    if (nome || valor) {
      gastos.push({ chave_mes: chave, nome, valor });
    }
  });

  const contas = [];
  document.querySelectorAll('#tabelaCorpoContas tr').forEach(linha => {
    const nome = linha.querySelector('input[type="text"]')?.value.trim() || '';
    const valor = parseFloat(linha.querySelector('.conta-valor')?.value) || 0;
    const dataVencimento = linha.querySelector('input[type="date"]')?.value || '';
    const pago = linha.querySelector('.check-conta-pago')?.checked || false;
    if (nome || dataVencimento || valor) {
      contas.push({ chave_mes: chave, nome, valor, data_vencimento: dataVencimento, pago });
    }
  });

  const chavePix = document.getElementById('chavePixGlobal').value.trim();
  const beneficiarioPix = document.getElementById('beneficiarioPixGlobal').value.trim();
  const cpfDono = formatarCpfBR(document.getElementById('cpfDonoGlobal')?.value.trim() || '');

  try {
    await supabaseClient.from('unidades_mensais').delete().eq('chave_mes', chave);
    if (unidades.length > 0) {
      const { error: errU } = await supabaseClient.from('unidades_mensais').insert(unidades);
      if (errU) throw errU;

      // Sincroniza o Nº de Inscrição IPTU da unidade com o perfil do morador cadastrado
      for (const u of unidades) {
        if (u.apt && u.apt !== 'Sem_Nome') {
          const perf = buscarPerfilMoradorPorApt(u.apt);
          if (perf && (perf.inscricao_iptu || '') !== u.inscricao_iptu) {
            await supabaseClient
              .from('perfis')
              .update({ inscricao_iptu: u.inscricao_iptu })
              .eq('id', perf.id);
            perf.inscricao_iptu = u.inscricao_iptu;
          }
        }
      }
    }

    await supabaseClient.from('gastos_mensais').delete().eq('chave_mes', chave);
    if (gastos.length > 0) {
      const { error: errG } = await supabaseClient.from('gastos_mensais').insert(gastos);
      if (errG) throw errG;
    }

    await supabaseClient.from('contas_mensais').delete().eq('chave_mes', chave);
    if (contas.length > 0) {
      const { error: errC } = await supabaseClient.from('contas_mensais').insert(contas);
      if (errC) throw errC;
    }

    await supabaseClient.from('config_mensal').upsert([
      { chave_mes: chave, chave_pix: chavePix, beneficiario_pix: beneficiarioPix, cpf_dono: cpfDono },
      { chave_mes: 'global', chave_pix: chavePix, beneficiario_pix: beneficiarioPix, cpf_dono: cpfDono }
    ]);

    setStatusSync('sync-ok', '☁️ Salvo na nuvem (' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + ')');
  } catch (err) {
    console.error(err);
    setStatusSync('sync-err', '⚠️ Erro ao salvar: ' + err.message);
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

    const { error } = await supabaseClient.from('convites_cadastro').insert({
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
    });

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

  tbody.innerHTML = '';
  if (!convites || convites.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:#7f8c8d; padding:15px;">Nenhum link de convite gerado ainda.</td></tr>';
    return;
  }

  convites.forEach(c => {
    const link = montarUrlConvite(c.token);
    const tr = document.createElement('tr');
    if (c.usado) tr.classList.add('linha-paga');

    tr.innerHTML = `
      <td><strong>${escapeHtml(c.apt)}</strong></td>
      <td>${escapeHtml(c.morador || '-')}</td>
      <td>${c.celular ? escapeHtml(formatarTelefoneBR(c.celular)) : '<span style="color:#95a5a6;">-</span>'}</td>
      <td>
        ${formatarMoeda(c.valor_aluguel)} + ${formatarMoeda(c.valor_condominio)} = 
        <strong style="color:#1e8449;">${formatarMoeda(c.valor_total)}</strong>
      </td>
      <td>
        ${c.usado
          ? `<span class="status-texto status-pago">🟢 Ativado (${escapeHtml(c.email_cadastrado)})</span>`
          : `<span class="status-texto status-analise">🟡 Aguardando Cadastro</span>`
        }
      </td>
      <td>
        <div class="acoes-cell">
          ${!c.usado ? `<button type="button" class="btn-copy" style="padding:5px 9px; font-size:11px;" onclick="copiarTextoLink('${escapeHtml(link)}')">📋 Copiar</button>` : ''}
          ${!c.usado ? `<button type="button" class="btn-add" style="padding:5px 9px; font-size:11px;" onclick="enviarConviteWhatsApp('${escapeHtml(link)}', '${escapeHtml(c.celular || '')}', '${escapeHtml(c.morador || '')}', '${escapeHtml(c.apt || '')}')">📲 WhatsApp</button>` : ''}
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
          <input type="tel" id="perfilCelular_${p.id}" value="${escapeHtml(telFormatado)}" placeholder="(32) 99999-8888" style="min-width: 125px; padding: 6px 8px; font-size: 12px;">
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
          <button type="button" class="btn-copy" style="padding:5px 9px; font-size:11px;" onclick="selecionarUnidadeParaReajuste('${escapeHtml(p.apt)}')">📈 Reajustar</button>
          <button class="btn-danger" style="padding:5px 9px; font-size:11px;" onclick="removerPerfilMorador('${p.id}', '${escapeHtml(p.usuario)}')">Remover</button>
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
          const novoTotalComMulta = novoBaseTotal + multaAtual;
          const novoValor1 = (parseFloat(u.valor2) || 0) === 0 ? novoTotalComMulta : u.valor1;

          await supabaseClient
            .from('unidades_mensais')
            .update({
              valor_aluguel: alvo.novoAluguel,
              valor_condominio: alvo.novoCondominio,
              valor: novoTotalComMulta,
              valor1: novoValor1
            })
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

    await carregarListaPerfis();
    await carregarConvitesAdmin();
    await carregarData();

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
    await supabaseClient
      .from('unidades_mensais')
      .update({ inscricao_iptu: novaIptu })
      .ilike('apt', perf.apt.trim());
  }

  mostrarToast('✅ Dados do morador e do imóvel (Data de Entrada, Inscrição IPTU e Celular) salvos com sucesso!');
  await carregarListaPerfis();
}

async function removerPerfilMorador(id, usuario) {
  if (!confirm(`Remover o acesso do usuário "${usuario}"?`)) return;
  const { error } = await supabaseClient.from('perfis').delete().eq('id', id);
  if (error) {
    mostrarToast('Erro ao remover: ' + error.message);
  } else {
    await carregarListaPerfis();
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
      nomePix1: u.nome_pix1, nomePix2: u.nome_pix2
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

  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `backup_condominio_${new Date().toISOString().split('T')[0]}.json`;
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
  const valorFormatado = formatarMoeda(valorTotal);
  const valorExtenso = numeroParaExtenso(valorTotal);
  const dataFormatada = dataInput ? formatarDataBR(dataInput) : formatarDataBR(new Date().toISOString().split('T')[0]);
  const moradorExibicao = (morador || '').trim() || 'Condômino / Locatário';
  const aptExibicao = (nomeApt || '').trim() || 'Unidade Residencial';

  const locadorNome = (extras.locador || ADMIN_PADRAO_NOME).trim();
  const cpfLocadorFmt = formatarCpfBR(extras.cpfLocador || ADMIN_PADRAO_CPF);
  const favPixNome = (extras.beneficiarioPix || configReciboAtual.beneficiarioPix || PIX_PADRAO_BENEFICIARIO).trim();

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
  let linhasTabelaHtml = '';
  const somaComponentes = (parseFloat(valAluguel) || 0) + (parseFloat(valCond) || 0) + (parseFloat(valMulta) || 0);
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

  const nomeArquivoPdf = `Recibo_${aptLimpoCod}_${nomeMes}_${anoSelect}.pdf`;

  const janelaRecibo = window.open('', '_blank', 'width=880,height=780');
  if (!janelaRecibo) {
    mostrarToast('O navegador bloqueou a janela do recibo. Permita pop-ups para este site e tente novamente.', 'warning');
    return;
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
        <div class="recibo-sub">Aluguel e Condomínio • Rio Pomba — MG • <strong>${escapeHtml(numeroRecibo)}</strong></div>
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
        filename: '${nomeArquivoPdf}',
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
}

function gerarReciboLinha(btn) {
  const tr = btn.closest('tr');
  const inputsTexto = tr.querySelectorAll('input[type="text"]');
  const nomeApt = inputsTexto[0].value;
  const morador = inputsTexto[1].value;

  const valAluguel = parseFloat(tr.querySelector('.valor-aluguel')?.value) || 0;
  const valCond = parseFloat(tr.querySelector('.valor-condominio')?.value) || 0;
  const valMulta = parseFloat(tr.querySelector('.valor-multa')?.value) || 0;
  const v1 = parseFloat(tr.querySelector('.valor-1').value) || 0;
  const m1 = tr.querySelector('.modo-1')?.value || '';
  const v2 = parseFloat(tr.querySelector('.valor-2').value) || 0;
  const m2 = tr.querySelector('.modo-2')?.value || '';
  const vTotal = parseFloat(tr.querySelector('.valor-total').value) || 0;
  const valorTotalParaRecibo = (v1 + v2) > 0 ? (v1 + v2) : vTotal;

  const dataInput = tr.querySelector('input[type="date"]').value;
  const mesIndex = document.getElementById('mesSelect').value;
  const anoSelect = document.getElementById('anoSelect').value;

  const benefPixAdmin = document.getElementById('beneficiarioPixGlobal')?.value.trim() || configReciboAtual.beneficiarioPix || PIX_PADRAO_BENEFICIARIO;

  abrirJanelaRecibo(
    nomeApt, morador, valorTotalParaRecibo, dataInput, nomesMeses[mesIndex], anoSelect,
    valAluguel, valCond, valMulta,
    {
      modo1: m1,
      valor1: v1,
      modo2: m2,
      valor2: v2,
      locador: ADMIN_PADRAO_NOME,
      cpfLocador: ADMIN_PADRAO_CPF,
      beneficiarioPix: benefPixAdmin
    }
  );

  const checkImpresso = tr.querySelector('.check-impresso');
  if (checkImpresso && !checkImpresso.checked) {
    checkImpresso.checked = true;
    atualizarStatusImpresso(checkImpresso);
    agendarSalvar();
  }
}

async function duplicarParaMesesSeguintes() {
  const ano = parseInt(document.getElementById('anoSelect').value);
  const mesIndex = parseInt(document.getElementById('mesSelect').value);
  await salvarEstadoImediato();

  if (mesIndex === 11) {
    mostrarToast("Você já está em Dezembro.");
    return;
  }

  const chaveAtual = ObterChaveAtual();
  const [resU, resC] = await Promise.all([
    supabaseClient.from('unidades_mensais').select('*').eq('chave_mes', chaveAtual),
    supabaseClient.from('contas_mensais').select('*').eq('chave_mes', chaveAtual)
  ]);

  const unidadesOrigem = resU.data || [];
  const contasOrigem = resC.data || [];

  if (unidadesOrigem.length === 0) {
    mostrarToast("Não há imóveis cadastrados neste mês para copiar.");
    return;
  }

  const nomeMesAtual = nomesMeses[mesIndex];
  if (!confirm(`Deseja copiar a lista de imóveis e contas de ${nomeMesAtual} para os meses SEGUINTES de ${ano}?`)) return;

  setStatusSync('sync-saving', '⏳ Copiando para os próximos meses...');

  try {
    for (let m = mesIndex + 1; m < 12; m++) {
      const chaveDestino = `${ano}_${m}`;

      await supabaseClient.from('unidades_mensais').delete().eq('chave_mes', chaveDestino);
      const novasUnidades = unidadesOrigem.map(item => {
        const baseSemMulta = ((parseFloat(item.valor_aluguel) || 0) + (parseFloat(item.valor_condominio) || 0)) > 0
          ? ((parseFloat(item.valor_aluguel) || 0) + (parseFloat(item.valor_condominio) || 0))
          : Math.max((parseFloat(item.valor) || 0) - (parseFloat(item.valor_multa) || 0), 0);
        return {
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
      });
      await supabaseClient.from('unidades_mensais').insert(novasUnidades);

      if (contasOrigem.length > 0) {
        await supabaseClient.from('contas_mensais').delete().eq('chave_mes', chaveDestino);
        const novasContas = contasOrigem.map(item => {
          let novaData = '';
          if (item.data_vencimento) {
            const partes = item.data_vencimento.split('-');
            if (partes.length === 3) {
              let anoOrig = parseInt(partes[0]);
              let mesOrig = parseInt(partes[1]);
              let diaOrig = parseInt(partes[2]);
              let novoMes = mesOrig + (m - mesIndex);
              let novoAno = anoOrig;
              while (novoMes > 12) { novoMes -= 12; novoAno += 1; }
              const ultimoDia = new Date(novoAno, novoMes, 0).getDate();
              const diaDest = diaOrig > ultimoDia ? ultimoDia : diaOrig;
              novaData = `${novoAno}-${String(novoMes).padStart(2, '0')}-${String(diaDest).padStart(2, '0')}`;
            }
          }
          return { chave_mes: chaveDestino, nome: item.nome, valor: 0, data_vencimento: novaData, pago: false };
        });
        await supabaseClient.from('contas_mensais').insert(novasContas);
      }
    }

    setStatusSync('sync-ok', '☁️ Copiado com sucesso!');
    mostrarToast('Copiado com sucesso para os próximos meses de ' + ano + '!');
  } catch (err) {
    setStatusSync('sync-err', '⚠️ Erro ao copiar');
    mostrarToast('Erro ao copiar: ' + err.message);
  }
}

function imprimirRelatorioPix() {
  const mesIndex = document.getElementById('mesSelect').value;
  const ano = document.getElementById('anoSelect').value;
  const nomeMes = nomesMeses[mesIndex];
  const linhas = document.querySelectorAll('#tabelaCorpoComprovantes tr');

  if (linhas.length === 0) {
    mostrarToast('Não há pagamentos em Pix cadastrados neste mês.');
    return;
  }

  const janelaRelatorio = window.open('', '_blank', 'width=900,height=700');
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
            onclick="visualizarArquivoStorage('${escapeHtml(regimento.arquivo_url)}', 'Regimento Interno do Condomínio', 'documentos')">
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
            onclick="visualizarArquivoStorage('${escapeHtml(c.arquivo_url)}', 'Contrato — Unidade ${escapeHtml(c.apt)}', 'documentos')">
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
        onclick="visualizarArquivoStorage('${escapeHtml(regimento.arquivo_url)}', 'Regimento Interno do Condomínio', 'documentos')">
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
        onclick="visualizarArquivoStorage('${escapeHtml(contrato.arquivo_url)}', 'Meu Contrato — Unidade ${escapeHtml(contrato.apt)}', 'documentos')">
        👁️ Visualizar / Baixar Meu Contrato
      </button>
    `;
  } else {
    boxCon.innerHTML = '<span style="color: #7f8c8d; font-size: 13px;">Nenhum contrato anexado para sua unidade ainda.</span>';
  }
}

// Inicializa áreas de arrastar arquivos e inicia o sistema
inicializarDropzones();
iniciarAplicacao();

