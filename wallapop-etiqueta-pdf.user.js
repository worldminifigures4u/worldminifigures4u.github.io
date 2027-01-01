// ==UserScript==
// @name         Wallapop etiqueta - PDF
// @namespace    figuresplanet
// @version      6.6
// @description  Guarda etiqueta Wallapop em PDF A4 com nome da encomenda em tamanho compacto
// @match        https://*.wallapop.com/*
// @match        https://wallapop-delivery-labels.wallapop.com/*
// @match        https://figuresplanet.com/plataforma.html*
// @run-at       document-idle
// @connect      wallapop-delivery-labels.wallapop.com
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        unsafeWindow
// @require      https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js
// ==/UserScript==

(function () {
  'use strict';

  const STORAGE_NOME_WALLAPOP = 'fp_wallapop_cliente_wallapop';
  const STORAGE_TS_WALLAPOP = 'fp_wallapop_cliente_wallapop_ts';
  const STORAGE_NOME_WALLAPOP_ETIQUETA = 'fp_wallapop_cliente_wallapop_etiqueta';
  const STORAGE_TS_WALLAPOP_ETIQUETA = 'fp_wallapop_cliente_wallapop_etiqueta_ts';
  const STORAGE_BLOQUEIO_FALLBACK = 'fp_wallapop_cliente_bloqueio_fallback_ts';
  const STORAGE_NOME_FIGURESPLANET = 'fp_wallapop_cliente_figuresplanet';
  const STORAGE_TS_FIGURESPLANET = 'fp_wallapop_cliente_figuresplanet_ts';
  const STORAGE_PLATAFORMA_FIGURESPLANET = 'fp_wallapop_cliente_figuresplanet_plataforma';
  const EXPIRACAO_WALLAPOP_MS = 5 * 60 * 1000;
  const EXPIRACAO_WALLAPOP_ETIQUETA_MS = 10 * 60 * 1000;
  const EXPIRACAO_FIGURESPLANET_MS = 30 * 60 * 1000;
  const EXPIRACAO_BLOQUEIO_FALLBACK_MS = 10 * 60 * 1000;

  const A4_LARGURA_MM = 210;
  const A4_ALTURA_MM = 297;
  const FRACAO_ALTURA_ETIQUETA = 0.16;
  const FRACAO_TAMANHO_PDF_ETIQUETA = 0.7; // InPost e outras
  const FRACAO_TAMANHO_PDF_ETIQUETA_CTT = 0.9; // CTT
  const MARGEM_TOPO_MM = 30;
  const MARGEM_PDF_IMPRESSAO_MM = 5;

  function mmParaPt(mm) {
    return (mm * 72) / 25.4;
  }

  function nomeFicheiroSeguro(nome) {
    return nome
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
  }

  function nomeCompradorValido(valor) {
    const nome = nomeFicheiroSeguro(String(valor || '').replace(/^[:\s]+/, ''));
    if (!nome) return '';
    if (/^(comprado por|produto|preço|preco|mostrar|imprimir|método|metodo|total|código|codigo)\b/i.test(nome)) {
      return '';
    }
    return nome;
  }

  function extrairNomeCompradoPorTexto(texto) {
    const idx = String(texto || '').search(/Comprado\s+por/i);
    if (idx >= 0) {
      const linhas = texto
        .slice(idx, idx + 500)
        .split(/\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const rotulo = linhas.findIndex((l) => /^Comprado\s+por\s*:?$/i.test(l));
      if (rotulo >= 0) {
        for (const linha of linhas.slice(rotulo + 1, rotulo + 5)) {
          if (/^(método|metodo|total|produto|código|codigo)\b/i.test(linha)) break;
          const nome = nomeCompradorValido(linha);
          if (nome) return nome;
        }
      }
      const inline = texto.slice(idx, idx + 200).match(/Comprado\s+por\s*:?\s*([^\n\r]+)/i);
      if (inline?.[1]) {
        const nome = nomeCompradorValido(inline[1]);
        if (nome) return nome;
      }
    }
    return '';
  }

  // Texto da pagina incluindo o que esta dentro de componentes (shadow DOM),
  // que document.body.innerText nao apanha. Uma linha por bloco de texto.
  function textoProfundo(raiz) {
    const linhas = [];
    const visitar = (no) => {
      if (!no) return;
      if (no.nodeType === Node.TEXT_NODE) {
        const t = no.nodeValue.replace(/\s+/g, ' ').trim();
        if (t) linhas.push(t);
        return;
      }
      if (no.nodeType !== Node.ELEMENT_NODE && no.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
      if (no.nodeType === Node.ELEMENT_NODE && /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(no.tagName)) return;
      if (no.shadowRoot) visitar(no.shadowRoot);
      no.childNodes.forEach(visitar);
    };
    visitar(raiz);
    return linhas.join('\n');
  }

  function extrairNomeCliente() {
    const nomePagina = extrairNomeCompradoPorTexto(document.body?.innerText || '');
    if (nomePagina) return nomePagina;

    const nomeProfundo = extrairNomeCompradoPorTexto(textoProfundo(document.body));
    if (nomeProfundo) return nomeProfundo;

    const candidatos = [];
    document.querySelectorAll('body *').forEach((el) => {
      const texto = el.textContent || '';
      if (!/Comprado\s+por/i.test(texto)) return;
      if (el.innerText) candidatos.push(el.innerText);
      if (el.parentElement?.innerText) candidatos.push(el.parentElement.innerText);
    });

    for (const texto of candidatos) {
      const nome = extrairNomeCompradoPorTexto(texto);
      if (nome) return nome;
    }
    return null;
  }

  function guardarNomeComChave(nome, chaveNome, chaveTs) {
    const seguro = nomeFicheiroSeguro(String(nome || ''));
    if (!seguro) return false;
    GM_setValue(chaveNome, seguro);
    GM_setValue(chaveTs, Date.now());
    return true;
  }

  function normalizarPlataforma(valor) {
    return String(valor || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase();
  }

  function limparNomeWallapop() {
    GM_setValue(STORAGE_NOME_WALLAPOP, '');
    GM_setValue(STORAGE_TS_WALLAPOP, 0);
  }

  function limparNomeWallapopEtiqueta() {
    GM_setValue(STORAGE_NOME_WALLAPOP_ETIQUETA, '');
    GM_setValue(STORAGE_TS_WALLAPOP_ETIQUETA, 0);
  }

  function limparNomeFiguresPlanet() {
    GM_setValue(STORAGE_NOME_FIGURESPLANET, '');
    GM_setValue(STORAGE_TS_FIGURESPLANET, 0);
    GM_setValue(STORAGE_PLATAFORMA_FIGURESPLANET, '');
  }

  function bloquearFallbackNomeEtiqueta() {
    GM_setValue(STORAGE_BLOQUEIO_FALLBACK, Date.now());
  }

  function desbloquearFallbackNomeEtiqueta() {
    GM_setValue(STORAGE_BLOQUEIO_FALLBACK, 0);
  }

  function fallbackNomeEtiquetaBloqueado() {
    const ts = Number(GM_getValue(STORAGE_BLOQUEIO_FALLBACK, 0)) || 0;
    return ts && Date.now() - ts <= EXPIRACAO_BLOQUEIO_FALLBACK_MS;
  }

  function guardarNomeCliente({ limparSeFalhar = false, guardarParaEtiqueta = false } = {}) {
    const nome = extrairNomeCliente();
    if (guardarNomeComChave(nome, STORAGE_NOME_WALLAPOP, STORAGE_TS_WALLAPOP)) {
      if (guardarParaEtiqueta) {
        guardarNomeComChave(nome, STORAGE_NOME_WALLAPOP_ETIQUETA, STORAGE_TS_WALLAPOP_ETIQUETA);
        desbloquearFallbackNomeEtiqueta();
      }
      return true;
    }
    if (limparSeFalhar) {
      limparNomeWallapop();
      if (guardarParaEtiqueta) {
        limparNomeWallapopEtiqueta();
        bloquearFallbackNomeEtiqueta();
      }
    }
    return false;
  }

  function obterPlataformaFiguresPlanet() {
    const porFuncao = typeof unsafeWindow !== 'undefined'
      ? unsafeWindow.obterPlataformaAtual?.()
      : window.obterPlataformaAtual?.();
    return porFuncao || document.getElementById('plataforma-tipo')?.value || '';
  }

  function guardarNomeEtiqueta(nome) {
    const plataforma = obterPlataformaFiguresPlanet();
    if (normalizarPlataforma(plataforma) !== 'wallapop') {
      limparNomeFiguresPlanet();
      return false;
    }
    if (!guardarNomeComChave(nome, STORAGE_NOME_FIGURESPLANET, STORAGE_TS_FIGURESPLANET)) return false;
    GM_setValue(STORAGE_PLATAFORMA_FIGURESPLANET, 'Wallapop');
    return true;
  }

  function obterNomeEncomendaFiguresPlanet() {
    const nomePorFuncao = typeof unsafeWindow !== 'undefined'
      ? unsafeWindow.obterNomeParaFicheirosPlataforma?.()
      : window.obterNomeParaFicheirosPlataforma?.();
    return nomePorFuncao || document.getElementById('wallapop-nome-encomenda')?.value || '';
  }

  function guardarNomeEncomendaFiguresPlanet() {
    guardarNomeEtiqueta(obterNomeEncomendaFiguresPlanet());
  }

  function obterValorRecente(chaveNome, chaveTs, expiracaoMs) {
    const nome = GM_getValue(chaveNome, '');
    const ts = GM_getValue(chaveTs, 0);
    if (!nome || Date.now() - ts > expiracaoMs) return '';
    return nome;
  }

  function obterNomeFiguresPlanetWallapopRecente() {
    const nome = obterValorRecente(
      STORAGE_NOME_FIGURESPLANET,
      STORAGE_TS_FIGURESPLANET,
      EXPIRACAO_FIGURESPLANET_MS
    );
    if (!nome) return '';

    const plataforma = normalizarPlataforma(GM_getValue(STORAGE_PLATAFORMA_FIGURESPLANET, ''));
    if (plataforma) return plataforma === 'wallapop' ? nome : '';

    // Valores guardados por versoes antigas nao tinham plataforma. So sao aceites
    // se o proprio nome indicar Wallapop, para evitar usar OLX/Todocoleccion/etc.
    return /\bwallapop\b/i.test(nome) ? nome : '';
  }

  function obterNomeEtiqueta() {
    const nomeWallapopEtiqueta = obterValorRecente(
      STORAGE_NOME_WALLAPOP_ETIQUETA,
      STORAGE_TS_WALLAPOP_ETIQUETA,
      EXPIRACAO_WALLAPOP_ETIQUETA_MS
    );
    const nomeWallapop = obterValorRecente(STORAGE_NOME_WALLAPOP, STORAGE_TS_WALLAPOP, EXPIRACAO_WALLAPOP_MS);
    const nomeFiguresPlanet = obterNomeFiguresPlanetWallapopRecente();
    const nome = nomeWallapopEtiqueta || nomeWallapop || (fallbackNomeEtiquetaBloqueado() ? '' : nomeFiguresPlanet);
    return nome ? `Etiqueta - ${nome}` : 'Etiqueta';
  }

  function obterNomePdf() {
    return `${obterNomeEtiqueta()}.pdf`;
  }

  function iniciarCapturaCliente() {
    limparNomeWallapop();
    limparNomeWallapopEtiqueta();
    guardarNomeCliente();

    document.addEventListener(
      'click',
      (e) => {
        // composedPath atravessa os componentes (shadow DOM) ate ao botao real.
        const caminho = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
        const alvo = caminho.find((el) => {
          if (!(el instanceof Element)) return false;
          if (!el.matches('button, a, [role="button"]') && !el.tagName.includes('-')) return false;
          const texto = (el.textContent || '').trim() || textoProfundo(el);
          return texto.length <= 60 && /(imprimir|mostrar) etiqueta/i.test(texto);
        });
        if (alvo) {
          guardarNomeCliente({ limparSeFalhar: true, guardarParaEtiqueta: true });
        }
      },
      true
    );

    const obs = new MutationObserver(guardarNomeCliente);
    if (document.body) {
      obs.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => obs.disconnect(), 120000);
    }
  }

  function iniciarCapturaFiguresPlanet() {
    guardarNomeEncomendaFiguresPlanet();

    document.addEventListener(
      'input',
      (e) => {
        if (e.target?.matches?.('#wallapop-nome-encomenda, #wallapop-nome-cliente')) {
          guardarNomeEncomendaFiguresPlanet();
        }
      },
      true
    );

    document.addEventListener('click', guardarNomeEncomendaFiguresPlanet, true);
    window.addEventListener('beforeunload', guardarNomeEncomendaFiguresPlanet);
    setInterval(guardarNomeEncomendaFiguresPlanet, 3000);
  }

  function calcularTamanhoEtiqueta(pageW, pageH, imgW, imgH) {
    let altura = pageH * FRACAO_ALTURA_ETIQUETA;
    let largura = altura * (imgW / imgH);
    const maxLargura = pageW * 0.9;
    if (largura > maxLargura) {
      largura = maxLargura;
      altura = largura * (imgH / imgW);
    }
    return { largura, altura };
  }

  function detetarTipoBytes(bytes) {
    const u8 = new Uint8Array(bytes);
    if (u8.length >= 4 && u8[0] === 0x25 && u8[1] === 0x50 && u8[2] === 0x44 && u8[3] === 0x46) {
      return 'pdf';
    }
    return 'imagem';
  }

  function detetarTipoEtiqueta(url, contentType, bytes) {
    if (/\.pdf(\?|$)/i.test(url) || /application\/pdf/i.test(contentType || '')) return 'pdf';
    if (/\.(png|jpg|jpeg|webp)(\?|$)/i.test(url) || /^image\//i.test(contentType || '')) return 'imagem';
    return detetarTipoBytes(bytes);
  }

  function obterUrlEtiqueta() {
    if (/\.(png|jpg|jpeg|webp|pdf)(\?|$)/i.test(location.pathname)) {
      return location.href.split('#')[0];
    }
    const embed = document.querySelector('embed[type="application/pdf"], object[type="application/pdf"]');
    if (embed?.src) return embed.src.split('#')[0];
    const img = document.querySelector('img');
    return img ? (img.currentSrc || img.src).split('#')[0] : location.href.split('#')[0];
  }

  async function obterBytesEtiqueta() {
    const url = obterUrlEtiqueta();
    const res = await fetch(url, { credentials: 'include', cache: 'no-store' });
    if (!res.ok) throw new Error('fetch');
    const bytes = await res.arrayBuffer();
    const contentType = res.headers.get('content-type') || '';
    return { bytes, url, tipo: detetarTipoEtiqueta(url, contentType, bytes) };
  }

  async function bytesComFundoBranco(bytes) {
    const blob = new Blob([bytes]);
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();

    const pngBlob = await new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('canvas'))), 'image/png');
    });
    return new Uint8Array(await pngBlob.arrayBuffer());
  }

  async function criarPdf(pngBytes) {
    const { PDFDocument } = PDFLib;
    const pdfDoc = await PDFDocument.create();
    const image = await pdfDoc.embedPng(pngBytes);

    const pageW = mmParaPt(A4_LARGURA_MM);
    const pageH = mmParaPt(A4_ALTURA_MM);
    const { largura, altura } = calcularTamanhoEtiqueta(pageW, pageH, image.width, image.height);
    const x = (pageW - largura) / 2;
    const y = pageH - altura - mmParaPt(MARGEM_TOPO_MM);

    const page = pdfDoc.addPage([pageW, pageH]);
    page.drawImage(image, { x, y, width: largura, height: altura });

    return pdfDoc.save();
  }

  async function criarPdfAPartirDePdf(pdfBytes) {
    const { PDFDocument } = PDFLib;
    const origem = await PDFDocument.load(pdfBytes);
    const [paginaOrigem] = origem.getPages();
    if (!paginaOrigem) throw new Error('pdf-sem-paginas');

    const { width: srcW, height: srcH } = paginaOrigem.getSize();
    let transportadora = '';
    try { transportadora = obterTransportadoraEtiqueta() || extrairTransportadoraWallapop() || ''; } catch (_) {}
    const fracao = /\bctt\b/i.test(transportadora) ? FRACAO_TAMANHO_PDF_ETIQUETA_CTT : FRACAO_TAMANHO_PDF_ETIQUETA;
    const largura = srcW * fracao;
    const altura = srcH * fracao;

    const pdfDoc = await PDFDocument.create();
    const pageW = mmParaPt(A4_LARGURA_MM);
    const pageH = mmParaPt(A4_ALTURA_MM);
    const margem = mmParaPt(MARGEM_PDF_IMPRESSAO_MM);
    const x = margem;
    const y = pageH - altura - margem;

    const paginaEmbutida = await pdfDoc.embedPage(paginaOrigem);
    const page = pdfDoc.addPage([pageW, pageH]);
    page.drawPage(paginaEmbutida, { x, y, width: largura, height: altura });

    return pdfDoc.save();
  }

  async function processarEtiqueta(bytes, tipo) {
    if (tipo === 'pdf') return criarPdfAPartirDePdf(bytes);
    const pngBytes = await bytesComFundoBranco(bytes);
    return criarPdf(pngBytes);
  }

  function descarregar(bytes, nome) {
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nome;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  async function imprimirEtiqueta(bytes) {
    const pngBytes = await bytesComFundoBranco(bytes);
    const blob = new Blob([pngBytes], { type: 'image/png' });
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });

    const titulo = obterNomeEtiqueta();
    const janela = window.open('', '_blank');
    if (!janela) throw new Error('popup');

    janela.document.write(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${titulo}</title>
<style>
  @page { size: A4 portrait; margin: 0; }
  html, body {
    margin: 0; padding: 0; width: ${A4_LARGURA_MM}mm; height: ${A4_ALTURA_MM}mm;
    background: #fff; display: flex; align-items: flex-start; justify-content: center;
    padding-top: ${MARGEM_TOPO_MM}mm; box-sizing: border-box;
  }
  img {
    height: ${FRACAO_ALTURA_ETIQUETA * 100}%;
    width: auto;
    max-width: 90%;
    object-fit: contain;
    display: block;
  }
</style></head>
<body><img src="${dataUrl}" alt="etiqueta"></body></html>`);
    janela.document.close();
    janela.focus();
    setTimeout(() => janela.print(), 600);
  }

  async function guardarPdf(btn) {
    const textoOriginal = btn.textContent;
    btn.textContent = 'A gerar PDF...';
    btn.disabled = true;

    try {
      const { bytes, tipo } = await obterBytesEtiqueta();
      const pdfBytes = await processarEtiqueta(bytes, tipo);
      descarregar(pdfBytes, obterNomePdf());
    } catch (err) {
      console.error('[Wallapop PDF]', err);
      try {
        const { bytes, tipo } = await obterBytesEtiqueta();
        if (tipo === 'pdf') {
          const pdfBytes = await criarPdfAPartirDePdf(bytes).catch(() => null);
          if (pdfBytes) {
            descarregar(pdfBytes, obterNomePdf());
            return;
          }
          descarregar(new Uint8Array(bytes), obterNomePdf());
          return;
        }
        await imprimirEtiqueta(bytes);
        alert(`PDF automático falhou. Use «Guardar como PDF» na janela que abriu (nome: ${obterNomeEtiqueta()}).`);
      } catch (err2) {
        console.error('[Wallapop PDF fallback]', err2);
        alert('Não foi possível criar o PDF. Tenta recarregar a página (F5).');
      }
    } finally {
      btn.textContent = textoOriginal;
      btn.disabled = false;
    }
  }

  function criarBotao() {
    if (document.getElementById('fp-guardar-etiqueta')) return;

    const btn = document.createElement('button');
    btn.id = 'fp-guardar-etiqueta';
    btn.textContent = '⬇ Guardar PDF Etiqueta';
    btn.type = 'button';
    Object.assign(btn.style, {
      position: 'fixed',
      top: '16px',
      right: '16px',
      zIndex: '999999',
      padding: '12px 18px',
      fontSize: '15px',
      fontWeight: '600',
      fontFamily: 'system-ui, sans-serif',
      color: '#000',
      background: '#ffc107',
      border: '2px solid #000',
      borderRadius: '8px',
      cursor: 'pointer',
      boxShadow: '0 4px 12px rgba(0,0,0,0.35)'
    });
    btn.addEventListener('click', () => guardarPdf(btn));
    (document.body || document.documentElement).appendChild(btn);
  }

  function iniciarEtiqueta() {
    document.title = obterNomeEtiqueta();
    criarBotao();
  }

  if (location.hostname === 'figuresplanet.com') {
    iniciarCapturaFiguresPlanet();
  } else if (location.hostname === 'wallapop-delivery-labels.wallapop.com') {
    iniciarEtiqueta();
  } else {
    iniciarCapturaCliente();
  }
})();
