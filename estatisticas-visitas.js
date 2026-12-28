// Estatísticas: secção "Visitas do site" (dados registados por visitas.js nas páginas públicas).
(function () {
    'use strict';

    const NOMES_PAGINAS = {
        '/': 'Loja (início)',
        '/carrinho': 'Carrinho',
        '/favoritos': 'Favoritos',
        '/contactos': 'Contactos',
        '/sobre': 'Sobre',
        '/politicas': 'Políticas',
        '/conta': 'Conta',
        '/historico': 'Histórico'
    };
    const NOMES_DISPOSITIVOS = { telemovel: 'Telemóvel', computador: 'Computador', tablet: 'Tablet', '?': 'Desconhecido' };
    let nomesPaises = null;
    try { nomesPaises = new Intl.DisplayNames(['pt-PT'], { type: 'region' }); } catch (_) { nomesPaises = null; }

    function nomePais(codigo) {
        if (!codigo || codigo === '?') return 'Desconhecido';
        try { return nomesPaises?.of(codigo) || codigo; } catch (_) { return codigo; }
    }

    function nomeOrigem(origem) {
        const o = String(origem || '');
        if (o === 'direto') return 'Direto (link ou favoritos)';
        if (/google\./.test(o)) return 'Google';
        if (/bing\.com/.test(o)) return 'Bing';
        if (/facebook\.com/.test(o)) return 'Facebook';
        if (/instagram\.com/.test(o)) return 'Instagram';
        if (/wallapop/.test(o)) return 'Wallapop';
        if (/vinted/.test(o)) return 'Vinted';
        if (/olx\./.test(o)) return 'OLX';
        if (/todocoleccion/.test(o)) return 'Todocoleccion';
        return o;
    }

    function nomePagina(caminho) {
        return NOMES_PAGINAS[caminho] || caminho;
    }

    function n(valor) {
        return typeof formatarNumeroEstatisticas === 'function'
            ? formatarNumeroEstatisticas(valor)
            : Number(valor || 0).toLocaleString('pt-PT');
    }

    function definirTexto(id, texto) {
        const el = document.getElementById(id);
        if (el) el.textContent = texto;
    }

    function barras(id, lista, rotulo, formatarLabel) {
        if (typeof renderizarBarras !== 'function') return;
        renderizarBarras(id, (lista || []).map((item) => ({ chave: item.chave, quantidade: Number(item.total || 0) })), {
            valorCampo: 'quantidade',
            limite: 12,
            formatarLabel,
            formatarDetalhe: (item) => `${n(item.quantidade)} ${rotulo}`
        });
    }

    function renderizarFiguras(lista) {
        const container = document.getElementById('estatisticas-visitas-figuras');
        if (!container) return;
        container.replaceChildren();
        const el = (tag, classe, texto) => typeof criarElementoEstatisticas === 'function'
            ? criarElementoEstatisticas(tag, classe, texto)
            : Object.assign(document.createElement(tag), { className: classe || '', textContent: texto ?? '' });
        if (!lista?.length) {
            container.appendChild(el('p', 'estatisticas-vazio', 'Ainda sem fotos ampliadas nem figuras adicionadas ao carrinho.'));
            return;
        }
        lista.forEach((item) => {
            const linha = el('div', 'estatisticas-linha estatisticas-visitas-figura-linha');
            const nome = el('span', '', item.nome || `Produto ${item.produto_id}`);
            if (item.referencia) nome.appendChild(el('small', '', item.referencia));
            linha.append(
                nome,
                el('span', '', `${n(item.fotos)} ${Number(item.fotos) === 1 ? 'foto' : 'fotos'}`),
                el('span', '', `${n(item.carrinho)} no carrinho`)
            );
            container.appendChild(linha);
        });
    }

    async function carregarVisitas() {
        if (typeof estatisticasClient === 'undefined' || !estatisticasClient) return;
        const dias = Number(document.getElementById('estatisticas-visitas-dias')?.value || 30);
        definirTexto('estatisticas-visitas-resumo', 'A carregar visitas...');
        const { data, error } = await estatisticasClient.rpc('estatisticas_visitas_admin', { p_dias: dias });
        if (error || !data) {
            console.error('Erro ao carregar visitas.', error);
            definirTexto('estatisticas-visitas-resumo', 'Não foi possível carregar as visitas.');
            return;
        }
        const r = data.resumo || {};
        definirTexto('estatisticas-visitas-visitantes', n(r.visitantes));
        definirTexto('estatisticas-visitas-paginas', n(r.paginas));
        definirTexto('estatisticas-visitas-hoje', n(r.visitantes_hoje));
        definirTexto('estatisticas-visitas-fotos', n(r.fotos));
        definirTexto('estatisticas-visitas-carrinho', n(r.carrinho));
        const periodo = dias === 1 ? 'hoje' : `nos últimos ${dias} dias`;
        definirTexto('estatisticas-visitas-resumo',
            `${n(r.visitantes)} ${Number(r.visitantes) === 1 ? 'visitante' : 'visitantes'} ${periodo} · ${n(r.pesquisas)} pesquisas. ` +
            'Sem cookies; não conta robôs nem os teus dispositivos de administrador.');

        const porDia = (data.por_dia || []).map((d) => ({
            chave: new Date(d.dia + 'T12:00:00').toLocaleDateString('pt-PT', { weekday: 'short', day: '2-digit', month: '2-digit' }),
            total: d.visitantes,
            paginas: d.paginas
        }));
        if (typeof renderizarBarras === 'function') {
            renderizarBarras('estatisticas-visitas-por-dia', porDia.map((d) => ({ chave: d.chave, quantidade: Number(d.total || 0), paginas: d.paginas })), {
                valorCampo: 'quantidade',
                limite: 14,
                manterZeros: true,
                formatarDetalhe: (item) => `${n(item.quantidade)} vis. · ${n(item.paginas)} pág.`
            });
        }
        barras('estatisticas-visitas-origens', (data.origens || []).filter((o) => o.chave !== 'interno'), 'vis.', nomeOrigem);
        barras('estatisticas-visitas-paginas-top', data.paginas, 'vistas', nomePagina);
        barras('estatisticas-visitas-paises', data.paises, 'vis.', nomePais);
        barras('estatisticas-visitas-dispositivos', data.dispositivos, 'vis.', (c) => NOMES_DISPOSITIVOS[c] || c);
        barras('estatisticas-visitas-pesquisas', data.pesquisas, 'pessoas');
        renderizarFiguras(data.figuras);
    }

    function iniciar() {
        document.getElementById('estatisticas-visitas-dias')?.addEventListener('change', () => carregarVisitas().catch(console.error));
        // Espera pela validação de administrador feita por estatisticas.js.
        let tentativas = 0;
        const esperar = setInterval(() => {
            tentativas++;
            const app = document.getElementById('estatisticas-aplicacao');
            if (typeof estatisticasClient !== 'undefined' && estatisticasClient && app && !app.hidden) {
                clearInterval(esperar);
                carregarVisitas().catch(console.error);
            } else if (tentativas > 120) {
                clearInterval(esperar);
            }
        }, 250);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar, { once: true });
    else iniciar();
})();
