const nomesMeses = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", 
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
];

const DOMINIO_INTERNO = "@condominio.local";
let supabaseClient = null;
let perfilAtual = null;
let meuGrafico = null;
let timerAutoSave = null;
let dadosUnidadeMoradorAtual = null;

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

function formatarUsuarioParaEmail(usuario) {
  const limpo = usuario.trim().toLowerCase().replace(/\s+/g, '');
  if (limpo.includes('@')) return limpo;
  return limpo + DOMINIO_INTERNO;
}

function setStatusSync(estado, texto) {
  const badge = document.getElementById('statusSyncNuvem');
  if (!badge) return;
  badge.className = 'sync-badge ' + estado;
  badge.textContent = texto;
}

// =====================================================================
// INICIALIZAÇÃO E AUTENTICAÇÃO
// =====================================================================

async function iniciarAplicacao() {
  const configInvalida = !SUPABASE_CONFIG || 
    !SUPABASE_CONFIG.url || 
    SUPABASE_CONFIG.url.includes('COLE_AQUI') || 
    !SUPABASE_CONFIG.anonKey || 
    SUPABASE_CONFIG.anonKey.includes('COLE_AQUI');

  if (configInvalida) {
    document.getElementById('telaLoading').style.display = 'none';
    document.getElementById('telaLogin').style.display = 'flex';
    document.getElementById('avisoConfig').style.display = 'block';
    return;
  }

  supabaseClient = window.supabase.createClient(SUPABASE_CONFIG.url, SUPABASE_CONFIG.anonKey);

  const { data: { session } } = await supabaseClient.auth.getSession();
  if (session && session.user) {
    await carregarPerfilERedirecionar(session.user);
  } else {
    mostrarTela('telaLogin');
  }
}

function mostrarTela(idTela) {
  document.getElementById('telaLoading').style.display = 'none';
  document.getElementById('telaLogin').style.display = 'none';
  document.getElementById('areaMorador').style.display = 'none';
  document.getElementById('areaRelatorio').style.display = 'none';

  const el = document.getElementById(idTela);
  if (el) {
    el.style.display = (idTela === 'telaLogin' || idTela === 'telaLoading') ? 'flex' : 'block';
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
    const email = formatarUsuarioParaEmail(usuarioInput);
    const { data, error } = await supabaseClient.auth.signInWithPassword({
      email,
      password: senhaInput
    });

    if (error) {
      erroBox.textContent = 'Usuário ou senha inválidos. Verifique os dados e tente novamente.';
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
    await carregarData();
    await carregarListaPerfis();
  } else {
    mostrarTela('areaMorador');
    document.getElementById('moradorSubtitulo').textContent = `Unidade: ${perfil.apt} (Usuário: ${perfil.usuario})`;
    inicializarSelectsAnoMes('moradorAnoSelect', 'moradorMesSelect');
    await carregarDadosMorador();
  }
}

async function fazerLogout() {
  if (supabaseClient) {
    await supabaseClient.auth.signOut();
  }
  perfilAtual = null;
  mostrarTela('telaLogin');
}

function inicializarSelectsAnoMes(idAno, idMes) {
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

  const prefsSalvas = JSON.parse(localStorage.getItem('preferencias_visualizacao')) || {};
  selectAno.value = prefsSalvas.ano ? prefsSalvas.ano : anoAtual;
  selectMes.value = prefsSalvas.mesIndex !== undefined ? prefsSalvas.mesIndex : dataAtual.getMonth();

  if (idAno === 'anoSelect' && prefsSalvas.abaAtiva) {
    const botaoAba = document.querySelector(`button[onclick*="${prefsSalvas.abaAtiva}"]`);
    if (botaoAba) abrirAba(prefsSalvas.abaAtiva, botaoAba);
  }
}

// =====================================================================
// PORTAL DO CONDÔMINO (MORADOR)
// =====================================================================

function obterChaveMesMorador() {
  return document.getElementById('moradorAnoSelect').value + '_' + document.getElementById('moradorMesSelect').value;
}

async function carregarDadosMorador() {
  const chaveMes = obterChaveMesMorador();
  const semLancamento = document.getElementById('moradorSemLancamento');
  const conteudoMes = document.getElementById('moradorConteudoMes');

  // Busca dados da unidade do morador
  const { data: unidades, error } = await supabaseClient
    .from('unidades_mensais')
    .select('*')
    .eq('chave_mes', chaveMes)
    .ilike('apt', perfilAtual.apt.trim());

  // Busca chave Pix (do mês ou global)
  const { data: configs } = await supabaseClient
    .from('config_mensal')
    .select('*')
    .in('chave_mes', [chaveMes, 'global']);

  const cfgGlobal = (configs || []).find(c => c.chave_mes === 'global') || {};
  const cfgMes = (configs || []).find(c => c.chave_mes === chaveMes) || {};
  const chavePix = cfgMes.chave_pix || cfgGlobal.chave_pix || '';
  const beneficiarioPix = cfgMes.beneficiario_pix || cfgGlobal.beneficiario_pix || '';

  const inputChave = document.getElementById('moradorChavePixInput');
  const txtBenef = document.getElementById('moradorBeneficiarioPix');
  if (chavePix) {
    inputChave.value = chavePix;
    txtBenef.textContent = beneficiarioPix ? `Favorecido: ${beneficiarioPix}` : 'Copie a chave abaixo para realizar o pagamento no aplicativo do seu banco:';
  } else {
    inputChave.value = 'Chave Pix ainda não configurada pela administração';
    txtBenef.textContent = '';
  }

  if (error || !unidades || unidades.length === 0) {
    dadosUnidadeMoradorAtual = null;
    semLancamento.style.display = 'block';
    conteudoMes.style.display = 'none';
    const badge = document.getElementById('moradorStatusBadge');
    badge.className = 'badge-grande badge-pendente';
    badge.textContent = 'Sem lançamento';
    return;
  }

  const u = unidades[0];
  dadosUnidadeMoradorAtual = u;
  semLancamento.style.display = 'none';
  conteudoMes.style.display = 'block';

  document.getElementById('moradorSubtitulo').textContent = 
    `Unidade: ${u.apt}${u.morador ? ' — ' + u.morador : ''}`;

  const v1 = parseFloat(u.valor1) || 0;
  const v2 = parseFloat(u.valor2) || 0;
  document.getElementById('moradorValorTotal').textContent = formatarMoeda(u.valor);
  document.getElementById('moradorValorInformado').textContent = formatarMoeda(v1 + v2);
  document.getElementById('moradorDataPagto').textContent = formatarDataBR(u.data_pagto);

  // Atualiza Badge de Status
  const badge = document.getElementById('moradorStatusBadge');
  const blocoPago = document.getElementById('moradorBlocoPago');
  const blocoUpload = document.getElementById('moradorBlocoUpload');
  const blocoChave = document.getElementById('moradorBlocoChavePix');
  const obsBox = document.getElementById('moradorObsAdmin');

  if (u.obs_pix && !u.pago) {
    obsBox.innerHTML = `⚠️ <strong>Aviso da Administração:</strong> ${escapeHtml(u.obs_pix)}`;
    obsBox.style.display = 'block';
  } else {
    obsBox.style.display = 'none';
  }

  if (u.pago) {
    badge.className = 'badge-grande badge-pago';
    badge.textContent = '🟢 Status: Pago';
    blocoPago.style.display = 'block';
    blocoUpload.style.display = 'none';
    blocoChave.style.display = 'none';
  } else if (u.status_pix === 'em_analise') {
    badge.className = 'badge-grande badge-analise';
    badge.textContent = '🟡 Comprovante em Análise';
    blocoPago.style.display = 'none';
    blocoUpload.style.display = 'block';
    blocoChave.style.display = 'block';
  } else {
    badge.className = 'badge-grande badge-pendente';
    badge.textContent = '🔴 Status: Pendente';
    blocoPago.style.display = 'none';
    blocoUpload.style.display = 'block';
    blocoChave.style.display = 'block';
  }

  // Preenche formulário com dados já enviados (se houver)
  document.getElementById('moradorValor1').value = u.valor1 || u.valor || '';
  document.getElementById('moradorValor2').value = u.valor2 || '';
  document.getElementById('moradorDataInput').value = u.data_pagto || new Date().toISOString().split('T')[0];
  document.getElementById('moradorArquivo1').value = '';
  document.getElementById('moradorArquivo2').value = '';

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

function copiarChavePix() {
  const input = document.getElementById('moradorChavePixInput');
  if (!input.value || input.value.includes('não configurada')) {
    alert('A chave Pix ainda não foi cadastrada pela administração.');
    return;
  }
  navigator.clipboard.writeText(input.value).then(() => {
    alert('Chave Pix copiada: ' + input.value);
  });
}

// Comprime imagens antes do upload para economizar espaço no plano gratuito
async function prepararArquivoParaUpload(file) {
  if (!file || !file.type.startsWith('image/')) {
    return file; // Se for PDF, envia original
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

  const arquivo1 = document.getElementById('moradorArquivo1').files[0];
  const arquivo2 = document.getElementById('moradorArquivo2').files[0];
  const valor1 = parseFloat(document.getElementById('moradorValor1').value) || 0;
  const valor2 = parseFloat(document.getElementById('moradorValor2').value) || 0;
  const dataPagto = document.getElementById('moradorDataInput').value;

  if (!arquivo1 && !dadosUnidadeMoradorAtual.comprovante_url1 && !arquivo2) {
    alert('Por favor, selecione o arquivo do comprovante Pix antes de enviar.');
    return;
  }

  if (valor1 <= 0 && valor2 <= 0) {
    alert('Por favor, informe o valor pago via Pix.');
    return;
  }

  if (!dataPagto) {
    alert('Por favor, informe a data do pagamento.');
    return;
  }

  const btn = document.getElementById('btnEnviarComprovante');
  btn.disabled = true;
  btn.textContent = '⏳ Enviando comprovante...';

  try {
    const mesIndex = document.getElementById('moradorMesSelect').value;
    const ano = document.getElementById('moradorAnoSelect').value;
    const nomeMes = nomesMeses[mesIndex];
    const pastaApt = dadosUnidadeMoradorAtual.apt.trim();
    const moradorLimpo = (dadosUnidadeMoradorAtual.morador || 'Morador').replace(/[^a-zA-Z0-9_-]/g, '_');

    let caminho1 = dadosUnidadeMoradorAtual.comprovante_url1 || '';
    let caminho2 = dadosUnidadeMoradorAtual.comprovante_url2 || '';
    let nomePix1 = dadosUnidadeMoradorAtual.nome_pix1 || `[PIX-P1-${nomeMes}-${ano}]_${pastaApt}_${moradorLimpo}`;
    let nomePix2 = dadosUnidadeMoradorAtual.nome_pix2 || '';

    if (arquivo1) {
      const otimizado1 = await prepararArquivoParaUpload(arquivo1);
      const ext1 = otimizado1.name.split('.').pop();
      caminho1 = `${pastaApt}/${dadosUnidadeMoradorAtual.chave_mes}_P1_${Date.now()}.${ext1}`;
      const { error: upErr1 } = await supabaseClient.storage
        .from('comprovantes')
        .upload(caminho1, otimizado1, { upsert: true });
      if (upErr1) throw upErr1;
      nomePix1 = `[PIX-P1-${nomeMes}-${ano}]_${pastaApt}_${moradorLimpo}`;
    }

    if (arquivo2) {
      const otimizado2 = await prepararArquivoParaUpload(arquivo2);
      const ext2 = otimizado2.name.split('.').pop();
      caminho2 = `${pastaApt}/${dadosUnidadeMoradorAtual.chave_mes}_P2_${Date.now()}.${ext2}`;
      const { error: upErr2 } = await supabaseClient.storage
        .from('comprovantes')
        .upload(caminho2, otimizado2, { upsert: true });
      if (upErr2) throw upErr2;
      nomePix2 = `[PIX-P2-${nomeMes}-${ano}]_${pastaApt}_${moradorLimpo}`;
    }

    const updatePayload = {
      valor1: valor1,
      modo1: valor1 > 0 ? 'Pix' : dadosUnidadeMoradorAtual.modo1,
      valor2: valor2,
      modo2: valor2 > 0 ? 'Pix' : (dadosUnidadeMoradorAtual.modo2 || ''),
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

    alert('✅ Comprovante enviado com sucesso! A administração irá conferir e liberar o seu recibo.');
    await carregarDadosMorador();
  } catch (err) {
    alert('Erro ao enviar comprovante: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '📤 Enviar Comprovante(s) para Conferência';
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

  abrirJanelaRecibo(u.apt, u.morador, total, u.data_pagto, nomesMeses[mesIndex], ano);
}

// =====================================================================
// VISUALIZADOR DE COMPROVANTES (MODAL PARA ADMIN E MORADOR)
// =====================================================================

async function visualizarArquivoStorage(caminhoStorage, titulo) {
  if (!caminhoStorage) {
    alert('Nenhum arquivo anexado.');
    return;
  }

  const modal = document.getElementById('modalComprovante');
  const tituloEl = document.getElementById('modalTituloComprovante');
  const corpoEl = document.getElementById('modalCorpoComprovante');
  const linkAba = document.getElementById('modalLinkNovaAba');

  tituloEl.textContent = titulo || 'Comprovante Pix';
  corpoEl.innerHTML = '<p style="color:#fff; padding: 30px;">🔄 Carregando arquivo seguro...</p>';
  modal.style.display = 'flex';

  const { data, error } = await supabaseClient.storage
    .from('comprovantes')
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
}

function fecharModalSeFundo(event) {
  if (event.target.id === 'modalComprovante') {
    fecharModalComprovante();
  }
}

// =====================================================================
// PAINEL DO ADMINISTRADOR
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

    document.getElementById('linkDrive').value = cfgMes.link_drive || '';
    document.getElementById('chavePixGlobal').value = cfgMes.chave_pix || cfgGlobal.chave_pix || '';
    document.getElementById('beneficiarioPixGlobal').value = cfgMes.beneficiario_pix || cfgGlobal.beneficiario_pix || '';

    const unidades = resUnidades.data || [];
    if (unidades.length === 0) {
      adicionarLinhaUnidade(false);
    } else {
      unidades.forEach(item => adicionarLinhaUnidadeComDados(item));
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
    setStatusSync('sync-ok', '☁️ Sincronizado com a nuvem');
  } catch (err) {
    setStatusSync('sync-err', '⚠️ Erro ao carregar');
    console.error(err);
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
  const valorTotal = item.valor !== undefined && item.valor !== null && item.valor !== 0 ? item.valor : (item.valor === 0 ? '0' : '');
  const valor1 = item.valor1 !== undefined && item.valor1 !== null && item.valor1 !== 0 ? item.valor1 : (item.valor1 === 0 ? '0' : '');
  const modo1 = item.modo1 || '';
  const valor2 = item.valor2 !== undefined && item.valor2 !== null && item.valor2 !== 0 ? item.valor2 : '';
  const modo2 = item.modo2 || '';
  const dataPagto = item.data_pagto || '';
  const pago = !!item.pago;
  const impresso = !!item.impresso;
  const salvoDrive = !!item.salvo_drive;
  const nomePix1 = item.nome_pix1 || '';
  const nomePix2 = item.nome_pix2 || '';
  const url1 = item.comprovante_url1 || '';
  const url2 = item.comprovante_url2 || '';
  const statusPix = item.status_pix || 'pendente';
  const obsPix = item.obs_pix || '';

  if (pago) tr.classList.add('linha-paga');
  else if (statusPix === 'em_analise') tr.classList.add('linha-analise');

  tr.setAttribute('data-salvodrive', salvoDrive);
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
    <option value="Cartão" ${selecionado === 'Cartão' ? 'selected' : ''}>Cartão</option>
    <option value="Boleto" ${selecionado === 'Boleto' ? 'selected' : ''}>Boleto</option>
  `;

  tr.innerHTML = `
    <td><input type="text" placeholder="Apt 101" value="${escapeHtml(apt)}" oninput="agendarSalvar()"></td>
    <td><input type="text" placeholder="Nome" value="${escapeHtml(morador)}" oninput="agendarSalvar()"></td>
    <td><input type="number" step="0.01" class="valor-total" placeholder="1500.00" value="${escapeHtml(valorTotal)}" oninput="agendarSalvar()"></td>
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

function abrirDrive() {
  const link = document.getElementById('linkDrive').value;
  if (link && link.startsWith('http')) {
    window.open(link, '_blank');
  } else {
    alert('Por favor, cole um link válido do Google Drive primeiro!');
  }
}

// =====================================================================
// ABA DE COMPROVANTES PIX (VISUALIZAR, APROVAR E RECUSAR)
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

      const salvo = linha.getAttribute('data-salvodrive') === 'true';

      // Botões de visualização dos anexos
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

      // Nomes sugeridos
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

      // Ações de Conferência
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
        <td>
          <div class="status-container">
            <input type="checkbox" ${salvo ? 'checked' : ''} onchange="marcarDrive(${index}, this.checked)">
            <span class="status-texto ${salvo ? 'status-pago' : 'status-pendente'}">${salvo ? 'Sim' : 'Não'}</span>
          </div>
        </td>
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

  tr.classList.remove('linha-analise');
  tr.setAttribute('data-statuspix', 'recusado');
  tr.setAttribute('data-obspix', motivo || 'Comprovante recusado pela administração. Por favor, reenvie.');

  renderizarAbaComprovantes();
  await salvarEstadoImediato();
  alert('Comprovante marcado como recusado. O aviso aparecerá no portal do condômino.');
}

function marcarDrive(indexUnidade, isChecked) {
  const linhasUnidades = document.querySelectorAll('#tabelaCorpoUnidades tr');
  if (linhasUnidades[indexUnidade]) {
    linhasUnidades[indexUnidade].setAttribute('data-salvodrive', isChecked);
    agendarSalvar();
    renderizarAbaComprovantes();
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

    const valorTotal = parseFloat(linha.querySelector('.valor-total')?.value) || 0;
    const valor1 = parseFloat(linha.querySelector('.valor-1')?.value) || 0;
    const modo1 = linha.querySelector('.modo-1')?.value || '';
    const valor2 = parseFloat(linha.querySelector('.valor-2')?.value) || 0;
    const modo2 = linha.querySelector('.modo-2')?.value || '';
    const dataPagto = linha.querySelector('input[type="date"]')?.value || '';

    const pago = linha.querySelector('.check-pago')?.checked || false;
    const impresso = linha.querySelector('.check-impresso')?.checked || false;
    const salvoDrive = linha.getAttribute('data-salvodrive') === 'true';
    const nomePix1 = linha.getAttribute('data-nomepix1') || '';
    const nomePix2 = linha.getAttribute('data-nomepix2') || '';
    const url1 = linha.getAttribute('data-url1') || '';
    const url2 = linha.getAttribute('data-url2') || '';
    const statusPix = pago ? 'aprovado' : (linha.getAttribute('data-statuspix') || 'pendente');
    const obsPix = linha.getAttribute('data-obspix') || '';

    if (apt || morador || valorTotal || valor1 || valor2) {
      unidades.push({
        chave_mes: chave,
        apt: apt || 'Sem_Nome',
        morador,
        valor: valorTotal,
        valor1,
        modo1,
        valor2,
        modo2,
        data_pagto: dataPagto,
        pago,
        impresso,
        salvo_drive: salvoDrive,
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

  const linkDrive = document.getElementById('linkDrive').value.trim();
  const chavePix = document.getElementById('chavePixGlobal').value.trim();
  const beneficiarioPix = document.getElementById('beneficiarioPixGlobal').value.trim();

  try {
    // Atualiza unidades do mês
    await supabaseClient.from('unidades_mensais').delete().eq('chave_mes', chave);
    if (unidades.length > 0) {
      const { error: errU } = await supabaseClient.from('unidades_mensais').insert(unidades);
      if (errU) throw errU;
    }

    // Atualiza gastos do mês
    await supabaseClient.from('gastos_mensais').delete().eq('chave_mes', chave);
    if (gastos.length > 0) {
      const { error: errG } = await supabaseClient.from('gastos_mensais').insert(gastos);
      if (errG) throw errG;
    }

    // Atualiza contas do mês
    await supabaseClient.from('contas_mensais').delete().eq('chave_mes', chave);
    if (contas.length > 0) {
      const { error: errC } = await supabaseClient.from('contas_mensais').insert(contas);
      if (errC) throw errC;
    }

    // Salva configurações do mês e chave Pix global
    await supabaseClient.from('config_mensal').upsert([
      { chave_mes: chave, link_drive: linkDrive, chave_pix: chavePix, beneficiario_pix: beneficiarioPix },
      { chave_mes: 'global', link_drive: '', chave_pix: chavePix, beneficiario_pix: beneficiarioPix }
    ]);

    setStatusSync('sync-ok', '☁️ Salvo na nuvem (' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + ')');
  } catch (err) {
    console.error(err);
    setStatusSync('sync-err', '⚠️ Erro ao salvar: ' + err.message);
  }
}

// =====================================================================
// GESTÃO DE MORADORES (CRIAR LOGINS) E IMPORTAÇÃO DE DADOS.JSON
// =====================================================================

async function carregarListaPerfis() {
  const tbody = document.getElementById('tabelaCorpoPerfis');
  if (!tbody) return;

  const { data: perfis, error } = await supabaseClient
    .from('perfis')
    .select('*')
    .order('apt', { ascending: true });

  if (error) return;

  tbody.innerHTML = '';
  (perfis || []).forEach(p => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${escapeHtml(p.usuario)}</strong></td>
      <td>${escapeHtml(p.apt)}</td>
      <td>${p.role === 'admin' ? '🛡️ Administrador' : '🏠 Condômino'}</td>
      <td>
        ${p.role !== 'admin' ? `<button class="btn-danger" style="padding:5px 10px; font-size:12px;" onclick="removerPerfilMorador('${p.id}', '${escapeHtml(p.usuario)}')">Remover</button>` : '-'}
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function cadastrarNovoMorador(event) {
  event.preventDefault();
  const apt = document.getElementById('novoApt').value.trim();
  const usuario = document.getElementById('novoUsuario').value.trim().toLowerCase();
  const senha = document.getElementById('novaSenha').value;
  const btn = document.getElementById('btnCriarMorador');

  btn.disabled = true;
  btn.textContent = 'Criando acesso...';

  try {
    // Cria um cliente temporário sem persistir sessão para não deslogar o admin
    const tempClient = window.supabase.createClient(SUPABASE_CONFIG.url, SUPABASE_CONFIG.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const email = formatarUsuarioParaEmail(usuario);
    const { data, error } = await tempClient.auth.signUp({
      email,
      password: senha
    });

    if (error) throw error;
    if (!data.user) throw new Error('Não foi possível criar o usuário. Verifique se "Confirm email" está desativado no Supabase.');

    const { error: perfilErr } = await supabaseClient.from('perfis').insert({
      id: data.user.id,
      usuario: usuario,
      apt: apt,
      role: 'morador'
    });

    if (perfilErr) throw perfilErr;

    alert(`✅ Acesso criado com sucesso!\n\nUsuário: ${usuario}\nSenha: ${senha}\nUnidade vinculada: ${apt}`);
    document.getElementById('novoApt').value = '';
    document.getElementById('novoUsuario').value = '';
    document.getElementById('novaSenha').value = '';
    await carregarListaPerfis();
  } catch (err) {
    alert('Erro ao cadastrar morador: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '+ Criar Acesso do Condômino';
  }
}

async function removerPerfilMorador(id, usuario) {
  if (!confirm(`Remover o acesso do usuário "${usuario}"?`)) return;
  const { error } = await supabaseClient.from('perfis').delete().eq('id', id);
  if (error) {
    alert('Erro ao remover: ' + error.message);
  } else {
    await carregarListaPerfis();
  }
}

async function importarDadosJsonParaSupabase() {
  const fileInput = document.getElementById('arquivoImportarJson');
  const file = fileInput.files[0];
  if (!file) {
    alert('Selecione o arquivo dados.json primeiro!');
    return;
  }

  try {
    const texto = await file.text();
    const json = JSON.parse(texto);
    const chaves = Object.keys(json);

    if (chaves.length === 0) {
      alert('O arquivo JSON está vazio.');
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
          valor: parseFloat(u.valor) || 0,
          valor1: parseFloat(u.valor1 !== undefined ? u.valor1 : u.valor) || 0,
          modo1: u.modo1 !== undefined ? u.modo1 : (u.modo || ''),
          valor2: parseFloat(u.valor2) || 0,
          modo2: u.modo2 || '',
          data_pagto: u.dataPagto || '',
          pago: !!u.pago,
          impresso: !!u.impresso,
          salvo_drive: !!u.salvoDrive,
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

      if (bloco.linkDrive) {
        await supabaseClient.from('config_mensal').upsert({
          chave_mes: chave,
          link_drive: bloco.linkDrive
        });
      }
    }

    alert('✅ Histórico importado com sucesso! Você já pode apagar o arquivo dados.json do seu repositório GitHub.');
    await carregarData();
  } catch (err) {
    alert('Erro ao importar JSON: ' + err.message);
    setStatusSync('sync-err', '⚠️ Erro na importação');
  }
}

async function exportarBackupJson() {
  const [resU, resG, resC, resCfg] = await Promise.all([
    supabaseClient.from('unidades_mensais').select('*'),
    supabaseClient.from('gastos_mensais').select('*'),
    supabaseClient.from('contas_mensais').select('*'),
    supabaseClient.from('config_mensal').select('*')
  ]);

  const backup = {};
  const garantirChave = (k) => {
    if (!backup[k]) backup[k] = { unidades: [], gastos: [], contas: [], linkDrive: '' };
  };

  (resU.data || []).forEach(u => {
    garantirChave(u.chave_mes);
    backup[u.chave_mes].unidades.push({
      apt: u.apt, morador: u.morador, valor: String(u.valor),
      valor1: String(u.valor1), modo1: u.modo1, valor2: String(u.valor2 || ''), modo2: u.modo2,
      dataPagto: u.data_pagto, modo: u.modo1, pago: u.pago, impresso: u.impresso,
      salvoDrive: u.salvo_drive, nomePix1: u.nome_pix1, nomePix2: u.nome_pix2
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

  (resCfg.data || []).forEach(cfg => {
    if (cfg.chave_mes !== 'global') {
      garantirChave(cfg.chave_mes);
      backup[cfg.chave_mes].linkDrive = cfg.link_drive || '';
    }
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
  document.getElementById('resumoCheque').textContent = formatarMoeda(totalCheque);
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

function abrirJanelaRecibo(nomeApt, morador, valorTotal, dataInput, nomeMes, anoSelect) {
  const valorFormatado = formatarMoeda(valorTotal);
  const valorExtenso = numeroParaExtenso(valorTotal);
  const dataFormatada = dataInput ? formatarDataBR(dataInput) : '____/____/________';
  const moradorExibicao = morador || '___________________________';
  const aptExibicao = nomeApt || 'Residencial';

  const janelaRecibo = window.open('', '_blank', 'width=800,height=600');
  let htmlRecibo = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Recibo de Aluguel</title>
    <style>
      body{font-family:Arial,sans-serif;padding:40px;color:#000}
      .recibo-box{border:2px solid #000;padding:30px;max-width:700px;margin:0 auto;border-radius:6px}
      h2{text-align:center;margin-top:0;text-transform:uppercase;letter-spacing:1px;text-decoration:underline}
      .conteudo{font-size:16px;line-height:1.8;margin-top:25px;text-align:justify}
      .campo-linha{margin-top:15px;font-weight:bold}
      .rodape{margin-top:40px;font-style:italic}
      .assinatura{margin-top:60px;text-align:center}
      .linha-assinatura{border-top:1px solid #000;width:300px;margin:0 auto 5px auto}
      @media print{button{display:none}}
    </style></head><body>
    <div class="recibo-box"><h2>RECIBO DE ALUGUEL</h2><div class="conteudo">
    Recebi(emos) de <b>${escapeHtml(moradorExibicao)}</b>, inquilino, a quantia de <b>${valorFormatado} (${valorExtenso})</b>, referente ao pagamento do aluguel mensal do <b>${escapeHtml(aptExibicao)}</b>.</div>
    <div class="campo-linha">Data do pagamento: <u>${dataFormatada}</u></div>
    <div class="campo-linha">Referente ao mês de: <u>${nomeMes} / ${anoSelect}</u></div>
    <div class="rodape">Declaro que o valor acima foi pago integralmente.</div>
    <div class="assinatura"><div class="linha-assinatura"></div><span>Assinatura do Locador / Administrador</span></div></div><br>
    <div style="text-align:center;"><button onclick="window.print()" style="padding:10px 20px;font-size:16px;cursor:pointer;background:#27ae60;color:#fff;border:none;border-radius:4px;">🖨️ Imprimir / Salvar PDF</button></div></body></html>`;

  janelaRecibo.document.write(htmlRecibo);
  janelaRecibo.document.close();
}

function gerarReciboLinha(btn) {
  const tr = btn.closest('tr');
  const inputsTexto = tr.querySelectorAll('input[type="text"]');
  const nomeApt = inputsTexto[0].value;
  const morador = inputsTexto[1].value;

  const v1 = parseFloat(tr.querySelector('.valor-1').value) || 0;
  const v2 = parseFloat(tr.querySelector('.valor-2').value) || 0;
  const vTotal = parseFloat(tr.querySelector('.valor-total').value) || 0;
  const valorTotalParaRecibo = (v1 + v2) > 0 ? (v1 + v2) : vTotal;

  const dataInput = tr.querySelector('input[type="date"]').value;
  const mesIndex = document.getElementById('mesSelect').value;
  const anoSelect = document.getElementById('anoSelect').value;

  abrirJanelaRecibo(nomeApt, morador, valorTotalParaRecibo, dataInput, nomesMeses[mesIndex], anoSelect);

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
    alert("Você já está em Dezembro.");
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
    alert("Não há imóveis cadastrados neste mês para copiar.");
    return;
  }

  const nomeMesAtual = nomesMeses[mesIndex];
  if (!confirm(`Deseja copiar a lista de imóveis e contas de ${nomeMesAtual} para os meses SEGUINTES de ${ano}?`)) return;

  setStatusSync('sync-saving', '⏳ Copiando para os próximos meses...');

  try {
    for (let m = mesIndex + 1; m < 12; m++) {
      const chaveDestino = `${ano}_${m}`;

      await supabaseClient.from('unidades_mensais').delete().eq('chave_mes', chaveDestino);
      const novasUnidades = unidadesOrigem.map(item => ({
        chave_mes: chaveDestino,
        apt: item.apt,
        morador: item.morador,
        valor: item.valor,
        valor1: item.valor,
        modo1: '',
        valor2: 0,
        modo2: '',
        data_pagto: '',
        pago: false,
        impresso: false,
        salvo_drive: false,
        nome_pix1: '',
        nome_pix2: '',
        comprovante_url1: '',
        comprovante_url2: '',
        status_pix: 'pendente',
        obs_pix: ''
      }));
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
    alert('Copiado com sucesso para os próximos meses de ' + ano + '!');
  } catch (err) {
    setStatusSync('sync-err', '⚠️ Erro ao copiar');
    alert('Erro ao copiar: ' + err.message);
  }
}

function imprimirRelatorioPix() {
  const mesIndex = document.getElementById('mesSelect').value;
  const ano = document.getElementById('anoSelect').value;
  const nomeMes = nomesMeses[mesIndex];
  const linhas = document.querySelectorAll('#tabelaCorpoComprovantes tr');

  if (linhas.length === 0) {
    alert('Não há pagamentos em Pix cadastrados neste mês.');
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

// Inicia o sistema
iniciarAplicacao();
