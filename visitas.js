// Contador de visitas do site (páginas públicas).
// Sem cookies e sem guardar o IP: o servidor cria um código diário anónimo para contar visitantes.
// Não conta robôs nem os dispositivos do administrador.
(function () {
    'use strict';

    const URL_BASE = (typeof SUPABASE_URL !== 'undefined' && SUPABASE_URL) || '';
    const CHAVE = (typeof SUPABASE_KEY !== 'undefined' && SUPABASE_KEY) || '';
    const CHAVE_ADMIN_DISPOSITIVO = 'fp-visitas-ignorar';

    function lerLocal(chave) {
        try { return window.localStorage.getItem(chave); } catch (_) { return null; }
    }

    function gravarLocal(chave, valor) {
        try { window.localStorage.setItem(chave, valor); } catch (_) { /* sem armazenamento */ }
    }

    // O e-mail de administrador vem de app-config.js (emailEhAdmin).
    function emailAdmin(email) {
        return typeof emailEhAdmin === 'function' && !!email && emailEhAdmin(email);
    }

    // Administrador com sessão iniciada: marca este dispositivo para nunca contar (mesmo depois de sair).
    function eDispositivoAdmin() {
        if (lerLocal(CHAVE_ADMIN_DISPOSITIVO) === '1') return true;
        try {
            for (let i = 0; i < window.localStorage.length; i++) {
                const chave = window.localStorage.key(i) || '';
                if (!/^sb-.*-auth-token$/.test(chave)) continue;
                const sessao = JSON.parse(window.localStorage.getItem(chave) || 'null');
                const email = sessao?.user?.email || sessao?.currentSession?.user?.email || '';
                if (emailAdmin(email)) {
                    gravarLocal(CHAVE_ADMIN_DISPOSITIVO, '1');
                    return true;
                }
            }
        } catch (_) { /* ignora */ }
        return false;
    }

    function eRobo() {
        const ua = navigator.userAgent || '';
        return navigator.webdriver === true
            || /bot|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit/i.test(ua);
    }

    const ignorar = !URL_BASE || !CHAVE || eRobo() || eDispositivoAdmin();

    function dispositivo() {
        const ua = navigator.userAgent || '';
        if (/ipad|tablet|(android(?!.*mobile))/i.test(ua)) return 'tablet';
        if (/mobi|iphone|android/i.test(ua)) return 'telemovel';
        return 'computador';
    }

    function pagina() {
        let caminho = window.location.pathname || '/';
        caminho = caminho.replace(/index\.html$/i, '').replace(/\.html$/i, '');
        return caminho || '/';
    }

    // De onde veio a visita: utm_source, ou o site anterior (só o domínio).
    function origem() {
        try {
            const params = new URLSearchParams(window.location.search || '');
            const utm = params.get('utm_source') || params.get('ref');
            if (utm) return utm.slice(0, 60);
            if (!document.referrer) return null;
            const host = new URL(document.referrer).hostname.replace(/^(www|m|l|lm)\./, '');
            if (!host || host === window.location.hostname.replace(/^www\./, '')) return 'interno';
            return host;
        } catch (_) {
            return null;
        }
    }

    function enviar(tipo, dados = {}) {
        if (ignorar) return;
        const corpo = {
            p_tipo: tipo,
            p_pagina: pagina(),
            p_produto_id: dados.produto_id ?? null,
            p_termo: dados.termo ?? null,
            p_origem: tipo === 'pagina' ? origem() : null,
            p_dispositivo: dispositivo()
        };
        try {
            fetch(URL_BASE + '/rest/v1/rpc/registar_visita', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    apikey: CHAVE,
                    Authorization: 'Bearer ' + CHAVE
                },
                body: JSON.stringify(corpo),
                keepalive: true,
                credentials: 'omit'
            }).catch(() => { /* nunca atrapalha o site */ });
        } catch (_) { /* ignora */ }
    }

    // Eventos usados pela loja: foto ampliada e figura adicionada ao carrinho.
    window.registarEventoVisita = function (tipo, dados) {
        if (tipo !== 'foto' && tipo !== 'carrinho') return;
        const id = Number(dados?.produto_id);
        if (!Number.isFinite(id) || id <= 0) return;
        enviar(tipo, { produto_id: id });
    };

    // Pesquisas: envia só o termo final (depois de parar de escrever), sem repetir.
    let temporizadorPesquisa = null;
    let ultimaPesquisa = '';
    function agendarPesquisa(valor) {
        clearTimeout(temporizadorPesquisa);
        const termo = String(valor || '').trim().toLowerCase();
        if (termo.length < 2) return;
        temporizadorPesquisa = setTimeout(() => {
            if (termo === ultimaPesquisa) return;
            ultimaPesquisa = termo;
            enviar('pesquisa', { termo });
        }, 2500);
    }
    document.addEventListener('input', (evento) => {
        const alvo = evento.target;
        if (!alvo || (alvo.id !== 'campo-pesquisa' && alvo.id !== 'campo-pesquisa-menu')) return;
        agendarPesquisa(alvo.value);
    }, true);

    if (!ignorar) {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => enviar('pagina'), { once: true });
        } else {
            enviar('pagina');
        }
    }
})();
