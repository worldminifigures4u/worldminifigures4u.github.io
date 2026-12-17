import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const MOLONI_API_URL = "https://api.molonion.pt/v1";
const DEFAULT_ADMIN_EMAIL = "worldminifigures4u@gmail.com";
const DEFAULT_ALLOWED_ORIGINS = [
  "https://figuresplanet.com",
  "https://www.figuresplanet.com",
  "https://worldminifigures4u.github.io",
  "http://localhost:5500",
  "http://localhost:8000",
  "http://127.0.0.1:5500",
  "http://127.0.0.1:8000",
];
const IVA_PT_TAXA = 23;
/**
 * Regime OSS (Balcão Único, regime da União) ativo a partir desta data (dia de Lisboa).
 * A partir dela, as vendas a particulares de outros países da UE levam o IVA do país de
 * destino (imposto Moloni com essa Zona Fiscal). Pode ser antecipada para testes com a
 * variável MOLONI_OSS_INICIO (AAAA-MM-DD).
 */
const OSS_INICIO_PADRAO = "2027-01-01";
/** Países UE (exceto PT) onde se aplica o IVA do destino com OSS; XI = Irlanda do Norte (bens). */
const PAISES_OSS = new Set([
  "AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GR", "HR", "HU",
  "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PL", "RO", "SE", "SI", "SK", "XI",
]);
const LOTE_DESCRICAO = "Lote diverso de figuras";
const PORTES_DESCRICAO = "Portes de envio";
const ORIGENS_FATURA_MOLONI_OPCIONAL = new Set(["olx", "site"]);

type MoloniError = { field?: string; msg?: string };
type MoloniInvoiceResult = {
  documentId?: number;
  number?: number | string;
  status?: number;
  totalValue?: number;
};

type EncomendaRow = {
  id: string;
  codigo_encomenda: string | null;
  estado: string | null;
  origem: string | null;
  total: number | string | null;
  portes: number | string | null;
  metodo_pagamento: string | null;
  pais_cliente: string | null;
  regiao_envio: string | null;
  moloni_document_id: number | null;
  moloni_fatura_numero: string | null;
  data_pagamento: string | null;
  created_at: string | null;
};

type DocumentProductTax = {
  taxId: number;
  value: number;
  ordering: number;
  cumulative: boolean;
};

type DocumentProductLine = {
  productId: number;
  qty: number;
  ordering: number;
  price: number;
  name: string;
  taxes?: DocumentProductTax[];
};

/** Imposto aplicado às linhas da fatura; null = imposto do artigo no Moloni (IVA PT 23%). */
type ImpostoLinha = { taxId: number; value: number; nome: string } | null;

function fatorIva(imposto: ImpostoLinha): number {
  return 1 + (imposto ? imposto.value : IVA_PT_TAXA) / 100;
}

function allowedOrigins(): string[] {
  return (Deno.env.get("ALLOWED_ORIGINS") || DEFAULT_ALLOWED_ORIGINS.join(","))
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function corsHeaders(request: Request): HeadersInit {
  const origin = request.headers.get("origin") || "";
  const allowed = allowedOrigins();
  const isAllowed = allowed.includes(origin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

  return {
    "Access-Control-Allow-Origin": isAllowed ? origin : "https://figuresplanet.com",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
    "Content-Type": "application/json; charset=utf-8",
  };
}

function jsonResponse(request: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: corsHeaders(request),
  });
}

function adminEmails(): string[] {
  return (Deno.env.get("ADMIN_EMAILS") || DEFAULT_ADMIN_EMAIL)
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

function normalizarTexto(valor: unknown): string {
  return String(valor ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

function origemPermiteFaturaMoloni(
  origem: string | null | undefined,
  forcarEmissao: boolean,
): boolean {
  const normalizada = normalizarTexto(origem || "site");
  if (ORIGENS_FATURA_MOLONI_OPCIONAL.has(normalizada)) return forcarEmissao;
  return true;
}

function lerIdPagamentoMoloni(...nomesEnv: string[]): number {
  for (const nome of nomesEnv) {
    const valor = Number(Deno.env.get(nome) || "0");
    if (valor > 0) return valor;
  }
  return 0;
}

type PagamentosMoloniConfig = {
  mbWay: number;
  transferencia: number;
  paypal: number;
  dinheiro: number;
  cartao: number;
  default: number;
};

function carregarPagamentosMoloni(): PagamentosMoloniConfig {
  const transferencia = lerIdPagamentoMoloni(
    "MOLONI_PAYMENT_TRANSFERENCIA",
    "MOLONI_PAYMENT_METHOD_ID",
  );
  const defaultId = lerIdPagamentoMoloni(
    "MOLONI_PAYMENT_DEFAULT",
    "MOLONI_PAYMENT_TRANSFERENCIA",
    "MOLONI_PAYMENT_METHOD_ID",
  );

  return {
    mbWay: lerIdPagamentoMoloni("MOLONI_PAYMENT_MB_WAY", "MOLONI_PAYMENT_TRANSFERENCIA", "MOLONI_PAYMENT_METHOD_ID") || transferencia || defaultId,
    transferencia: transferencia || defaultId,
    paypal: lerIdPagamentoMoloni("MOLONI_PAYMENT_PAYPAL"),
    dinheiro: lerIdPagamentoMoloni("MOLONI_PAYMENT_DINHEIRO"),
    cartao: lerIdPagamentoMoloni("MOLONI_PAYMENT_CARTAO"),
    default: defaultId,
  };
}

function resolverPaymentMethodId(
  metodoPagamento: string | null | undefined,
  pagamentos: PagamentosMoloniConfig,
): number {
  const metodo = normalizarTexto(metodoPagamento);

  if (metodo.includes("paypal")) {
    return pagamentos.paypal || pagamentos.default;
  }
  if (metodo.includes("mb way") || metodo === "mbway") {
    return pagamentos.mbWay || pagamentos.transferencia || pagamentos.default;
  }
  if (metodo.includes("transferencia")) {
    return pagamentos.transferencia || pagamentos.default;
  }
  if (metodo.includes("dinheiro") || metodo.includes("numerario")) {
    return pagamentos.dinheiro || pagamentos.default;
  }
  if (metodo.includes("cartao")) {
    return pagamentos.cartao || pagamentos.default;
  }

  return pagamentos.default;
}

function validarPagamentosMoloni(pagamentos: PagamentosMoloniConfig): string | null {
  if (pagamentos.default > 0) return null;
  if (pagamentos.transferencia > 0) return null;
  return "Configuracao Moloni incompleta: falta MOLONI_PAYMENT_TRANSFERENCIA ou MOLONI_PAYMENT_DEFAULT.";
}

function numero(valor: unknown): number {
  const convertido = Number(valor ?? 0);
  return Number.isFinite(convertido) ? convertido : 0;
}

function arredondarEuro(valor: number): number {
  return Math.round(valor * 100) / 100;
}

function arredondarPrecisao(valor: number, casas: number): number {
  const fator = 10 ** casas;
  return Math.round(valor * fator) / fator;
}

function precoLiquido(valorBruto: number, fator: number): number {
  if (valorBruto <= 0) return 0;
  return arredondarEuro(valorBruto / fator);
}

/** Total com IVA como o Moloni apura no método "ao documento": round(líquido × fator, 2) (ex.: 1.23). */
function totalComIvaDocumento(somaLiquida: number, fator: number): number {
  return arredondarEuro(somaLiquida * fator);
}

/**
 * Converte totais brutos (com IVA) em preços líquidos enviados ao Moloni.
 * Com arredondamento ao documento, alguns totais (ex.: 41,90€) são impossíveis
 * com líquidos a 2 casas — nesses casos usamos mais precisão para o total bater.
 */
function precosLiquidosParaTotalBruto(
  valoresBrutos: number[],
  totalBrutoAlvo: number,
  fator: number,
): number[] {
  const brutos = valoresBrutos.map((valor) => arredondarEuro(Math.max(0, valor)));
  if (!brutos.length) return [];

  let liquidos = brutos.map((valor) => precoLiquido(valor, fator));
  const soma = (valores: number[]) => valores.reduce((acc, valor) => acc + valor, 0);

  if (totalComIvaDocumento(soma(liquidos), fator) === totalBrutoAlvo) {
    return liquidos;
  }

  const indiceAjuste = liquidos.reduce(
    (melhor, valor, indice, lista) => (valor >= lista[melhor] ? indice : melhor),
    0,
  );

  for (const delta of [-0.01, 0.01, -0.02, 0.02, -0.03, 0.03]) {
    const tentativa = liquidos.map((valor, indice) =>
      indice === indiceAjuste ? arredondarEuro(valor + delta) : valor
    );
    if (tentativa[indiceAjuste] <= 0) continue;
    if (totalComIvaDocumento(soma(tentativa), fator) === totalBrutoAlvo) {
      return tentativa;
    }
  }

  // Fallback: repartir o líquido exacto (total/fator) com 6 casas para o IVA ao documento fechar.
  const liquidoExacto = totalBrutoAlvo / fator;
  const somaBrutos = soma(brutos);
  if (somaBrutos <= 0) return liquidos;

  const precisos: number[] = [];
  let acumulado = 0;
  for (let indice = 0; indice < brutos.length; indice += 1) {
    if (indice === brutos.length - 1) {
      precisos.push(arredondarPrecisao(liquidoExacto - acumulado, 6));
      break;
    }
    const parcela = arredondarPrecisao((brutos[indice] / somaBrutos) * liquidoExacto, 6);
    precisos.push(parcela);
    acumulado = arredondarPrecisao(acumulado + parcela, 6);
  }

  if (totalComIvaDocumento(soma(precisos), fator) === totalBrutoAlvo) {
    return precisos;
  }

  return liquidos;
}

function formatarDataIso(data: Date): string {
  return data.toISOString();
}

function formatarDataVencimento(data: Date): string {
  const ano = data.getUTCFullYear();
  const mes = String(data.getUTCMonth() + 1).padStart(2, "0");
  const dia = String(data.getUTCDate()).padStart(2, "0");
  return `${ano}-${mes}-${dia}`;
}

function adicionarDias(data: Date, dias: number): Date {
  const copia = new Date(data);
  copia.setUTCDate(copia.getUTCDate() + dias);
  return copia;
}

function mensagemErrosMoloni(erros: MoloniError[] | null | undefined): string {
  if (!erros?.length) return "Erro desconhecido ao criar fatura no Moloni.";
  return erros.map((erro) => `${erro.field || "campo"}: ${erro.msg || "erro"}`).join("; ");
}

function resolverDestinoFatura(encomenda: EncomendaRow): "PT" | "EST" {
  return resolverPaisFaturaMoloni(encomenda).destino;
}

const ORIGENS_REGIAO_NAO_PAIS = new Set(["wallapop", "vinted", "olx", "todocoleccion"]);

const ISO_POR_PAIS: Record<string, string> = {
  portugal: "PT",
  pt: "PT",
  espanha: "ES",
  espana: "ES",
  spain: "ES",
  es: "ES",
  alemanha: "DE",
  germany: "DE",
  deutschland: "DE",
  de: "DE",
  austria: "AT",
  at: "AT",
  belgica: "BE",
  belgium: "BE",
  be: "BE",
  bulgaria: "BG",
  bg: "BG",
  chequia: "CZ",
  czechia: "CZ",
  "czech republic": "CZ",
  "republica checa": "CZ",
  cz: "CZ",
  chipre: "CY",
  cyprus: "CY",
  cy: "CY",
  croacia: "HR",
  croatia: "HR",
  hr: "HR",
  dinamarca: "DK",
  denmark: "DK",
  dk: "DK",
  eslovaquia: "SK",
  slovakia: "SK",
  sk: "SK",
  eslovenia: "SI",
  slovenia: "SI",
  si: "SI",
  estonia: "EE",
  ee: "EE",
  finlandia: "FI",
  finland: "FI",
  fi: "FI",
  franca: "FR",
  france: "FR",
  fr: "FR",
  grecia: "GR",
  greece: "GR",
  gr: "GR",
  hungria: "HU",
  hungary: "HU",
  hu: "HU",
  irlanda: "IE",
  "republica da irlanda": "IE",
  ireland: "IE",
  ie: "IE",
  "irlanda do norte": "XI",
  "northern ireland": "XI",
  xi: "XI",
  italia: "IT",
  italy: "IT",
  it: "IT",
  letonia: "LV",
  latvia: "LV",
  lv: "LV",
  lituania: "LT",
  lithuania: "LT",
  lt: "LT",
  luxemburgo: "LU",
  luxembourg: "LU",
  lu: "LU",
  malta: "MT",
  mt: "MT",
  "paises baixos": "NL",
  paises_baixos: "NL",
  netherlands: "NL",
  holland: "NL",
  holanda: "NL",
  nl: "NL",
  polonia: "PL",
  poland: "PL",
  pl: "PL",
  romenia: "RO",
  romania: "RO",
  ro: "RO",
  suecia: "SE",
  sweden: "SE",
  se: "SE",
};

/** Clientes Moloni "Consumidor Final" por país (ID interno Moloni). */
const MOLONI_CUSTOMER_ID_POR_ISO: Record<string, number> = {
  PT: 1,
  ES: 2,
  FR: 3,
  DE: 4,
  IT: 5,
  BE: 6,
  XI: 7, // Irlanda do Norte
  IE: 8,
  LU: 9,
  NL: 10,
  SI: 11,
  HR: 12,
  CZ: 13,
  AT: 14,
  SK: 15,
  HU: 16,
  DK: 17,
  BG: 18,
  PL: 19,
  GR: 20,
  RO: 21,
  SE: 22,
};

/** countryId Moloni usa ISO-3166; XI (NI) mapeia para GB. */
const ISO_COUNTRY_ID_POR_FISCAL: Record<string, string> = {
  XI: "GB",
};

type PaisFaturaMoloni = {
  destino: "PT" | "EST";
  iso: string;
  chave: string;
  customerId: number;
  fiscalZone: string;
  /** false = nem regiao_envio nem pais_cliente indicam um país (assumiu-se Portugal). */
  paisConhecido: boolean;
};

function resolverIsoPaisTexto(valor: string): string | null {
  const chave = normalizarTexto(valor).replace(/\s+/g, " ");
  if (!chave || ORIGENS_REGIAO_NAO_PAIS.has(chave)) return null;
  const iso = ISO_POR_PAIS[chave]
    || ISO_POR_PAIS[chave.replace(/\s+/g, "_")]
    || (chave.length === 2 ? chave.toUpperCase() : "");
  const isoFinal = String(iso || "").toUpperCase();
  return isoFinal || null;
}

function resolverFiscalZoneDefault(): string {
  const fiscalZone = String(Deno.env.get("MOLONI_FISCAL_ZONE") || "pt").trim().toLowerCase();
  return /^[a-z]{2}(?:-[a-z]{2})?$/.test(fiscalZone) ? fiscalZone : "pt";
}

function resolverPaisFaturaMoloni(encomenda: EncomendaRow): PaisFaturaMoloni {
  // País de envio: regiao_envio (site/OLX) tem prioridade; pais_cliente (seletor plataformas).
  const candidatos = [
    encomenda.regiao_envio,
    encomenda.pais_cliente,
  ]
    .map((valor) => String(valor || "").trim())
    .filter(Boolean);

  let isoFinal = "PT";
  let chave = "portugal";
  let paisConhecido = false;
  for (const candidato of candidatos) {
    const iso = resolverIsoPaisTexto(candidato);
    if (!iso) continue;
    isoFinal = iso;
    chave = normalizarTexto(candidato).replace(/\s+/g, " ") || chave;
    paisConhecido = true;
    break;
  }

  const customerDefault = Number(Deno.env.get("MOLONI_CUSTOMER_ID") || "1") || 1;
  const customerMapeado = MOLONI_CUSTOMER_ID_POR_ISO[isoFinal];
  const customerId = customerMapeado || customerDefault;
  // Zona fiscal do destino só com cliente Consumidor Final correspondente na Moloni.
  const fiscalZone = customerMapeado
    ? isoFinal.toLowerCase()
    : resolverFiscalZoneDefault();

  return {
    destino: isoFinal === "PT" ? "PT" : "EST",
    iso: isoFinal,
    chave,
    customerId,
    fiscalZone,
    paisConhecido,
  };
}

async function moloniRequest<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const apiKey = Deno.env.get("MOLONI_API_KEY");
  if (!apiKey) {
    throw new Error("MOLONI_API_KEY em falta.");
  }

  const resposta = await fetch(MOLONI_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ query, variables }),
  });

  const payload = await resposta.json().catch(() => ({}));
  if (!resposta.ok) {
    throw new Error(`Moloni HTTP ${resposta.status}.`);
  }
  if (payload.errors?.length) {
    throw new Error(payload.errors.map((erro: { message?: string }) => erro.message || "erro GraphQL").join("; "));
  }

  return payload as T;
}

async function obterCountryIdMoloni(iso: string): Promise<number> {
  const query = `
    query PaisesMoloni($defaultLanguageId: Int) {
      countries(options: { defaultLanguageId: $defaultLanguageId }) {
        data {
          countryId
          iso3166_1
        }
      }
    }
  `;
  const payload = await moloniRequest<{
    data?: { countries?: { data?: Array<{ countryId?: number; iso3166_1?: string }> } };
  }>(query, { defaultLanguageId: 1 });

  const paises = payload.data?.countries?.data || [];
  const fiscal = String(iso || "PT").toUpperCase();
  const alvo = String(ISO_COUNTRY_ID_POR_FISCAL[fiscal] || fiscal).toUpperCase();
  const encontrado = paises.find((pais) => String(pais.iso3166_1 || "").toUpperCase() === alvo);
  if (!encontrado?.countryId) {
    throw new Error(`Nao foi possivel obter countryId Moloni para ${alvo}.`);
  }
  return Number(encontrado.countryId);
}

async function obterCustomerIdMoloniPorNumero(companyId: number, numeroCliente: number): Promise<number> {
  const query = `
    query ClientesMoloni($companyId: Int!) {
      customers(companyId: $companyId) {
        errors { field msg }
        data {
          customerId
          number
          name
        }
      }
    }
  `;
  const payload = await moloniRequest<{
    data?: {
      customers?: {
        errors?: MoloniError[];
        data?: Array<{ customerId?: number; number?: string | number; name?: string }>;
      };
    };
  }>(query, { companyId });

  const resultado = payload.data?.customers;
  if (resultado?.errors?.length) {
    throw new Error(mensagemErrosMoloni(resultado.errors));
  }

  const numeroAlvo = String(numeroCliente).trim();
  const cliente = (resultado?.data || []).find((item) => String(item.number ?? "").trim() === numeroAlvo);
  if (!cliente?.customerId) {
    throw new Error(`Cliente Moloni com codigo ${numeroAlvo} nao encontrado.`);
  }

  return Number(cliente.customerId);
}

function construirLinhasFatura(
  totalBruto: number,
  portesBruto: number,
  productIdLote: number,
  productIdPortes: number,
  imposto: ImpostoLinha,
): DocumentProductLine[] {
  const valorProdutosBruto = arredondarEuro(Math.max(0, totalBruto - portesBruto));
  const valorPortesBruto = arredondarEuro(Math.max(0, portesBruto));
  const totalBrutoAlvo = arredondarEuro(totalBruto);

  const brutos: number[] = [];
  const metadados: Array<{ productId: number; name: string }> = [];

  if (valorProdutosBruto > 0) {
    brutos.push(valorProdutosBruto);
    metadados.push({ productId: productIdLote, name: LOTE_DESCRICAO });
  }
  if (valorPortesBruto > 0) {
    brutos.push(valorPortesBruto);
    metadados.push({ productId: productIdPortes, name: PORTES_DESCRICAO });
  }

  if (!brutos.length) {
    throw new Error("A encomenda nao tem valor faturavel.");
  }

  const precos = precosLiquidosParaTotalBruto(brutos, totalBrutoAlvo, fatorIva(imposto));

  return metadados.map((meta, indice) => ({
    productId: meta.productId,
    qty: 1,
    ordering: indice + 1,
    price: precos[indice],
    name: meta.name,
    // Com OSS, o imposto do destino substitui o do artigo (IVA PT 23%) em todas as linhas, portes incluídos.
    ...(imposto
      ? { taxes: [{ taxId: imposto.taxId, value: imposto.value, ordering: 1, cumulative: false }] }
      : {}),
  }));
}

function dataLisboa(data: Date): string {
  // en-CA formata como AAAA-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Lisbon",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(data);
}

function resolverInicioOss(): string {
  const valor = String(Deno.env.get("MOLONI_OSS_INICIO") || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(valor) ? valor : OSS_INICIO_PADRAO;
}

function aplicaIvaDestinoOss(iso: string, dataEmissao: Date): boolean {
  return PAISES_OSS.has(String(iso || "").toUpperCase()) && dataLisboa(dataEmissao) >= resolverInicioOss();
}

/**
 * Imposto de IVA do país de destino criado no Moloni (Configurações > Impostos, Zona Fiscal = país).
 * Sem ele a fatura não é emitida, para nunca sair a 23% por engano depois do início do OSS.
 */
async function obterImpostoDestinoOss(companyId: number, iso: string): Promise<NonNullable<ImpostoLinha>> {
  const query = `
    query ImpostosMoloni($companyId: Int!) {
      taxes(companyId: $companyId, options: { pagination: { page: 1, qty: 50 } }) {
        data {
          taxId
          name
          value
          fiscalZone
        }
      }
    }
  `;
  const payload = await moloniRequest<{
    data?: {
      taxes?: {
        data?: Array<{ taxId?: number; name?: string; value?: number | string; fiscalZone?: string }>;
      };
    };
  }>(query, { companyId });

  const alvo = String(iso || "").toLowerCase();
  const candidatos = (payload.data?.taxes?.data || [])
    .filter((imposto) => normalizarTexto(imposto.fiscalZone) === alvo)
    .filter((imposto) => numero(imposto.value) > 0 && Number(imposto.taxId) > 0)
    // Se houver mais de uma taxa para o país, usar a normal (a mais alta).
    .sort((a, b) => numero(b.value) - numero(a.value));

  const escolhido = candidatos[0];
  if (!escolhido) {
    throw new Error(
      `Falta no Moloni o imposto de IVA do pais ${iso.toUpperCase()} (OSS). ` +
        `Cria-o em Configuracoes > Impostos com a Zona Fiscal ${iso.toUpperCase()} e volta a emitir a fatura.`,
    );
  }

  return {
    taxId: Number(escolhido.taxId),
    value: numero(escolhido.value),
    nome: String(escolhido.name || ""),
  };
}

function parseDataPagamento(valor: string | null | undefined): Date {
  if (!valor) return new Date();
  const data = new Date(valor);
  if (Number.isNaN(data.getTime())) return new Date();
  return data;
}

async function criarFaturaReciboMoloni(
  encomenda: EncomendaRow,
  companyId: number,
  documentSetId: number,
  productIdLote: number,
  productIdPortes: number,
  paymentMethodId: number,
  invoiceStatus: number,
) {
  const dataEmissao = new Date();
  const vencimento = adicionarDias(dataEmissao, 30);
  const totalBruto = numero(encomenda.total);
  const portesBruto = numero(encomenda.portes);
  const referencia = String(encomenda.codigo_encomenda || encomenda.id).trim();
  const paisFatura = resolverPaisFaturaMoloni(encomenda);
  // Antes do OSS: IVA PT (23%) do artigo; cliente + fiscalZone = país de envio.
  // Com OSS (desde MOLONI_OSS_INICIO / 2027-01-01): particulares de outros países da UE levam o IVA do destino.
  // O regime decide-se pela data em que o IVA é exigível: o pagamento, se for anterior à fatura
  // (art. 8.º CIVA). Ex.: pago a 31/12/2026 e faturado em janeiro = IVA PT 23%.
  const dataPagamento = encomenda.data_pagamento ? parseDataPagamento(encomenda.data_pagamento) : dataEmissao;
  const dataExigibilidade = dataPagamento < dataEmissao ? dataPagamento : dataEmissao;
  // Com OSS, sem país não se sabe o IVA: não assumir Portugal (ex.: encomenda Wallapop só com
  // "wallapop" na região). A fatura fica por emitir até se escolher o país e carregar em Recibo.
  if (!paisFatura.paisConhecido && dataLisboa(dataExigibilidade) >= resolverInicioOss()) {
    throw new Error(
      `Falta o pais do comprador na encomenda ${referencia}. ` +
        `Escolhe o pais de envio na encomenda e carrega em Recibo para emitir a fatura.`,
    );
  }
  const imposto: ImpostoLinha = aplicaIvaDestinoOss(paisFatura.iso, dataExigibilidade)
    ? await obterImpostoDestinoOss(companyId, paisFatura.iso)
    : null;
  const linhas = construirLinhasFatura(totalBruto, portesBruto, productIdLote, productIdPortes, imposto);
  const countryId = await obterCountryIdMoloni(paisFatura.iso);
  const customerId = await obterCustomerIdMoloniPorNumero(companyId, paisFatura.customerId);
  const fiscalZone = paisFatura.fiscalZone;
  const destino = paisFatura.destino;

  const query = `
    mutation EmitirFaturaReciboMoloni($companyId: Int!, $data: InvoiceReceiptInsert!) {
      invoiceReceiptCreate(companyId: $companyId, data: $data) {
        errors { field msg }
        data {
          documentId
          number
          status
          totalValue
        }
      }
    }
  `;

  const payload = await moloniRequest<{
    data?: { invoiceReceiptCreate?: { errors?: MoloniError[]; data?: MoloniInvoiceResult } };
  }>(query, {
    companyId,
    data: {
      documentSetId,
      customerId,
      countryId,
      fiscalZone,
      date: formatarDataIso(dataEmissao),
      expirationDate: formatarDataVencimento(vencimento),
      status: invoiceStatus,
      // Na lista Moloni, Ref. doc. = ourReference; Ref. cliente = yourReference.
      yourReference: destino,
      ourReference: referencia,
      products: linhas,
      payments: [
        {
          paymentMethodId,
          value: totalBruto,
          date: formatarDataIso(dataEmissao),
        },
      ],
    },
  });

  const resultado = payload.data?.invoiceReceiptCreate;
  if (resultado?.errors?.length) {
    throw new Error(mensagemErrosMoloni(resultado.errors));
  }
  if (!resultado?.data?.documentId) {
    throw new Error("Moloni nao devolveu documentId.");
  }

  const totalEmitido = numero(resultado.data.totalValue);
  if (totalEmitido > 0 && arredondarEuro(totalEmitido) !== arredondarEuro(totalBruto)) {
    console.warn(
      `Fatura Moloni ${resultado.data.documentId}: total emitido ${totalEmitido} != total encomenda ${totalBruto}`,
    );
  }

  return {
    ...resultado.data,
    destino,
    country_id: countryId,
    fiscal_zone: fiscalZone,
    customer_id: customerId,
    pais_iso: paisFatura.iso,
    iva_taxa: imposto ? imposto.value : IVA_PT_TAXA,
  };
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders(request) });
  }

  if (request.method !== "POST") {
    return jsonResponse(request, { error: "Metodo nao permitido." }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const companyId = Number(Deno.env.get("MOLONI_COMPANY_ID") || "0");
  const documentSetId = Number(Deno.env.get("MOLONI_DOCUMENT_SET_ID") || "0");
  const productIdLote = Number(Deno.env.get("MOLONI_PRODUCT_ID_LOTE") || "0");
  const productIdPortes = Number(Deno.env.get("MOLONI_PRODUCT_ID_PORTES") || productIdLote || "0");
  const pagamentosMoloni = carregarPagamentosMoloni();
  const invoiceStatus = Number(Deno.env.get("MOLONI_INVOICE_STATUS") || "0");

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return jsonResponse(request, { error: "Configuracao Supabase incompleta." }, 500);
  }
  const erroPagamentos = validarPagamentosMoloni(pagamentosMoloni);
  if (!companyId || !documentSetId || !productIdLote || erroPagamentos) {
    return jsonResponse(request, { error: erroPagamentos || "Configuracao Moloni incompleta." }, 500);
  }

  const authorization = request.headers.get("authorization") || "";
  if (!authorization.toLowerCase().startsWith("bearer ")) {
    return jsonResponse(request, { error: "Sessao obrigatoria." }, 401);
  }

  const supabaseAuth = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authorization } },
  });
  const { data: authData, error: authError } = await supabaseAuth.auth.getUser();
  const email = String(authData?.user?.email || "").toLowerCase();

  if (authError || !email || !adminEmails().includes(email)) {
    return jsonResponse(request, { error: "Acesso reservado ao administrador." }, 403);
  }

  let body: { encomenda_id?: string; forcar_olx?: boolean; forcar_emissao?: boolean } = {};
  try {
    body = await request.json();
  } catch {
    return jsonResponse(request, { error: "JSON invalido." }, 400);
  }

  const forcarEmissao = body.forcar_emissao === true || body.forcar_olx === true;
  const encomendaId = String(body.encomenda_id || "").trim();
  if (!encomendaId) {
    return jsonResponse(request, { error: "encomenda_id obrigatorio." }, 400);
  }

  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey);
  const { data: encomenda, error: encomendaError } = await supabaseAdmin
    .from("encomendas")
    .select("id, codigo_encomenda, estado, origem, total, portes, metodo_pagamento, pais_cliente, regiao_envio, moloni_document_id, moloni_fatura_numero, data_pagamento, created_at")
    .eq("id", encomendaId)
    .maybeSingle();

  if (encomendaError || !encomenda) {
    return jsonResponse(request, { error: "Encomenda nao encontrada." }, 404);
  }

  const encomendaRow = encomenda as EncomendaRow;

  if (!origemPermiteFaturaMoloni(encomendaRow.origem, forcarEmissao)) {
    return jsonResponse(request, { ignorada: true, motivo: "origem_opcional" });
  }

  if (normalizarTexto(encomendaRow.estado) !== "concluido") {
    return jsonResponse(request, { error: "A encomenda tem de estar no estado Concluído." }, 409);
  }

  if (encomendaRow.moloni_document_id) {
    return jsonResponse(request, {
      sucesso: true,
      ja_emitida: true,
      document_id: encomendaRow.moloni_document_id,
      numero: encomendaRow.moloni_fatura_numero,
    });
  }

  try {
    const paymentMethodId = resolverPaymentMethodId(encomendaRow.metodo_pagamento, pagamentosMoloni);
    if (!paymentMethodId) {
      throw new Error("Nao foi possivel determinar o metodo de pagamento Moloni para esta encomenda.");
    }

    const fatura = await criarFaturaReciboMoloni(
      encomendaRow,
      companyId,
      documentSetId,
      productIdLote,
      productIdPortes,
      paymentMethodId,
      invoiceStatus,
    );

    const numeroFatura = fatura.number != null ? String(fatura.number) : null;
    const { error: updateError } = await supabaseAdmin
      .from("encomendas")
      .update({
        moloni_document_id: fatura.documentId,
        moloni_fatura_numero: numeroFatura,
        moloni_fatura_emitida_em: new Date().toISOString(),
        moloni_fatura_erro: null,
      })
      .eq("id", encomendaId);

    if (updateError) {
      return jsonResponse(request, {
        sucesso: true,
        aviso: "Fatura-recibo criada no Moloni, mas nao foi possivel guardar na encomenda.",
        document_id: fatura.documentId,
        numero: numeroFatura,
        total: fatura.totalValue,
      });
    }

    return jsonResponse(request, {
      sucesso: true,
      tipo: "fatura_recibo",
      document_id: fatura.documentId,
      numero: numeroFatura,
      total: fatura.totalValue,
      status: fatura.status,
    });
  } catch (error) {
    const mensagem = error instanceof Error ? error.message : "Erro ao emitir fatura.";
    await supabaseAdmin
      .from("encomendas")
      .update({ moloni_fatura_erro: mensagem })
      .eq("id", encomendaId);

    return jsonResponse(request, { sucesso: false, error: mensagem }, 502);
  }
});
