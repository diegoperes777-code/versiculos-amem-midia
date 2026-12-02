/* =======================================================================
   GARIMPO  —  v2
   Vitrine + bot do Telegram + central de vendas de afiliado

   COLE ESTE ARQUIVO INTEIRO NO WORKER "garimpo" E CLIQUE EM DEPLOY.

   Continua funcionando igual ao de antes:
     /add Nome | Preço | Link | Imagem      /listar      /remover
     a vitrine em garimpo.diegoperes777.workers.dev
     o webhook do bot em /tg  e  /setup

   O que entra de novo:
     /app  → painel no celular (Precisa de mim, Ofertas, Campanhas,
             Calendário, Vitrine, Comissões, Conexões)
     fila de publicação que roda sozinha (cron), cliques por canal,
     importação de CSV de comissões, aprovação por botão no Telegram.

   AJUSTES NO PAINEL DA CLOUDFLARE (Settings do Worker):
     1) Bindings > KV namespace
          Variable name: DB   |   Namespace: garimpo-dados     (já está feito)
     2) Variables and Secrets > Add, duas vezes, tipo Secret:
          BOT_TOKEN   = o token do @OGarimpoBrBot
          PAINEL_KEY  = uma senha sua, é ela que abre o /app
          (ficam guardados na Cloudflare, nunca dentro deste arquivo)
     3) Triggers > Cron Triggers > Add  ->  *\/5 * * * *
          (sem isso tudo funciona, mas só publica quando você abre o app)
   ======================================================================= */

const ADMIN_ID_FIXO  = "8973832940";        // seu ID numérico no Telegram
const CANAL          = "@ogarimpobr";       // canal público do Garimpo

/* Guiratinga-MT: UTC-4 o ano inteiro (o Brasil não tem mais horário de verão) */
const FUSO_HORAS = -4;
const FUSO_NOME  = "Guiratinga-MT";

/* O token do bot e a senha do painel NÃO ficam escritos aqui.
   Eles vivem em Settings > Variables and Secrets, no painel da Cloudflare,
   para que este arquivo possa ser copiado e lido sem expor sua conta. */
const seg = (env) => ({
  token: (env && env.BOT_TOKEN) || "",
  admin: String((env && env.ADMIN_ID) || ADMIN_ID_FIXO),
  chave: (env && env.PAINEL_KEY) || "",
});
const FALTA_TOKEN = "Falta a variável BOT_TOKEN no Worker: painel da Cloudflare > Settings > Variables and Secrets > Add > tipo Secret, nome BOT_TOKEN, valor o token do @OGarimpoBrBot.";
const FALTA_CHAVE = "Falta a variável PAINEL_KEY no Worker: painel da Cloudflare > Settings > Variables and Secrets > Add > tipo Secret, nome PAINEL_KEY, valor uma senha sua. É ela que abre o /app.";

/* ======================= ROTEADOR ======================= */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;

    try {
      if (p === "/tg" && request.method === "POST") {
        return await handleTelegram(request, env, ctx);
      }
      if (p === "/setup") return await handleSetup(url, env);

      if (p.startsWith("/img/")) return await handleImagem(p, env);
      if (p === "/foto") return await handleFotoProxy(url);
      if (p === "/manifest.webmanifest") return manifesto();
      if (p === "/sw.js") return trabalhador();
      if (p === "/icone-192.png") return pngResposta(ICONE_192);
      if (p === "/icone-512.png") return pngResposta(ICONE_512);
      if (p === "/icone-mask.png") return pngResposta(ICONE_MASK);
      if (p === "/robots.txt") return robots(url.origin);
      /* link da bio de cada rede: a vitrine passa a saber de onde a pessoa veio */
      if (p === "/ig" || p === "/tt") {
        return new Response(null, { status: 302, headers: { location: "/?de=" + (p === "/ig" ? "instagram" : "tiktok"), "cache-control": "no-store" } });
      }
      if (p === "/sitemap.xml") return await renderSitemap(env, url.origin);

      /* painel */
      if (p === "/app" || p === "/app/") {
        return html(renderPainel());
      }
      if (p.startsWith("/api/")) {
        /* aqui NÃO se roda a fila: aprovar já roda, e rodar de novo em
           paralelo publicava a mesma peça duas vezes no Telegram */
        return await handleApi(p, url, request, env, ctx);
      }

      /* clique rastreado: /ir/<idOferta>?c=<canal> */
      if (p.startsWith("/ir/")) return await handleClique(p, url, env, ctx);

      /* página própria de cada oferta: /o/<id> */
      if (p.startsWith("/o/")) {
        return html(await renderOferta(env, decodeURIComponent(p.slice(3)), origemVisita(url)));
      }

      /* vitrine por categoria (link da bio): /c/artigos-cristaos */
      if (p.startsWith("/c/")) {
        return html(await renderVitrine(env, decodeURIComponent(p.slice(3)), url.searchParams.get("ordem") || "", origemVisita(url)));
      }

      return html(await renderVitrine(env, "", url.searchParams.get("ordem") || "", origemVisita(url)));
    } catch (e) {
      return new Response("Erro: " + (e && e.message ? e.message : e), { status: 500 });
    }
  },

  /* roda com o app fechado, se o Cron Trigger estiver ligado */
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      /* o plano grátis permite 50 chamadas externas por execução: as
         passadas se alternam entre a fila/supervisor e a Lista Garimpo */
      const passada = Math.floor(new Date(event.scheduledTime || Date.now()).getUTCMinutes() / 5);
      if (passada % 2 === 1) {
        const estado = await ler(env);
        await roboRede(env, estado.config.origem || "");
        return;
      }
      await processarFila(env);
      await rotinaSupervisor(env);
    })().catch(() => {}));
  },
};

const html = (corpo, status = 200) =>
  new Response(corpo, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
    },
  });

const jsonOk = (dados) =>
  Response.json(dados, { headers: { "cache-control": "no-store" } });

/* ---------- o app instalável: ícone e manifesto ---------- */
const ICONE_192 = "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";
const ICONE_512 = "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";
const ICONE_MASK = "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";

function pngResposta(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Response(bytes, {
    headers: { "content-type": "image/png", "cache-control": "public, max-age=604800" },
  });
}

/* O Chrome só oferece "Instalar app" quando existe um service worker.
   Este não guarda nada em cache de propósito: assim o app nunca abre
   uma versão velha depois que eu publico uma correção. */
function trabalhador() {
  const js = [
    'self.addEventListener("install", function (e) { self.skipWaiting(); });',
    'self.addEventListener("activate", function (e) { e.waitUntil(self.clients.claim()); });',
    'self.addEventListener("fetch", function (e) { e.respondWith(fetch(e.request)); });',
  ].join("\n");
  return new Response(js, {
    headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-cache" },
  });
}

function manifesto() {
  return Response.json({
    name: "Garimpo",
    short_name: "Garimpo",
    description: "Central de vendas de afiliado: ofertas, campanhas, vitrine e comissões.",
    start_url: "/app",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    lang: "pt-BR",
    background_color: "#f6f6f6",
    theme_color: "#ee4d2d",
    icons: [
      { src: "/icone-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icone-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icone-mask.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  }, { headers: { "content-type": "application/manifest+json; charset=utf-8", "cache-control": "public, max-age=3600" } });
}

/* ======================= TEMPO (fuso de Guiratinga) ======================= */

function agora() { return Date.now(); }
function paraLocal(ms) { return new Date(ms + FUSO_HORAS * 3600000); }
function dataLocalISO(ms = agora()) { return paraLocal(ms).toISOString().slice(0, 10); }
function horaLocal(ms = agora()) { return paraLocal(ms).toISOString().slice(11, 16); }
function carimbo(ms = agora()) {
  const d = paraLocal(ms).toISOString();
  return d.slice(8, 10) + "/" + d.slice(5, 7) + " " + d.slice(11, 16);
}
/* "2026-11-30T12:00" digitado no painel (hora de Guiratinga) -> epoch real */
function localParaEpoch(texto) {
  if (!texto) return 0;
  const m = String(texto).match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!m) return 0;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - FUSO_HORAS * 3600000;
}
function epochParaLocalInput(ms) {
  return paraLocal(ms).toISOString().slice(0, 16);
}

/* ======================= ARMAZENAMENTO (KV) ======================= */

const CHAVE_ESTADO = "estado_v2";

function estadoVazio() {
  return {
    v: 2,
    config: {
      modo: "aprovar",              // "aprovar" | "auto"
      pausa_total: false,
      resumo_diario: { ativo: true, hora: "20:00" },
      midia_paga: { ativa: false, aprovado_em: 0, canal: "", publico: "", criativo: "", orcamento: 0, encerra: "" },
      /* robô do lucro: tudo de graça, com o que o app já tem */
      lucro: {
        reprise: { ativo: true, dias: 7, por_dia: 1, hora: "10:00" },   // volta a divulgar as campeãs
        selecao: { ativo: false, hora: "19:00", qtd: 5 },                // "os mais procurados" no canal
      },
      canais: {
        telegram:  { ativo: true,  limite_dia: 3, autopiloto: false, categorias: [], horarios: ["12:00"] },
        vitrine:   { ativo: true,  limite_dia: 20, autopiloto: true,  categorias: [], horarios: [] },
        /* nestes três o robô não posta sozinho: ele deixa a peça pronta,
           por isso vêm ligados — nada sai sem você concluir no app da rede */
        instagram: { ativo: true, limite_dia: 2, autopiloto: false, categorias: [], horarios: ["12:00"] },
        tiktok:    { ativo: true, limite_dia: 2, autopiloto: false, categorias: [], horarios: ["19:00"] },
        whatsapp:  { ativo: true, limite_dia: 1, autopiloto: false, categorias: [], horarios: ["12:00"] },
      },
    },
    categorias: [
      { slug: "artigos-cristaos", nome: "Artigos cristãos", ativa: true },
      { slug: "casa-cozinha",     nome: "Casa e cozinha",   ativa: true },
      { slug: "moda-acessorios",  nome: "Moda e acessórios", ativa: true },
      { slug: "papelaria-educacao", nome: "Papelaria e educação", ativa: true },
    ],
    ofertas: [],
    campanhas: [],
    fila: [],
    pedidos: [],       // vindos do CSV oficial
    cliques: {},       // "idOferta|canal" -> número
    assinantes: { whatsapp: [], telegram: [] },
    log: [],
    conexoes: {},      // marcadas como conectadas só depois de validar
    criado_em: agora(),
  };
}

async function ler(env) {
  if (!env.DB) return { ...estadoVazio(), _sem_kv: true };
  let e;
  try {
    const raw = await env.DB.get(CHAVE_ESTADO);
    e = raw ? JSON.parse(raw) : null;
  } catch { e = null; }
  if (!e) {
    e = estadoVazio();
    /* traz os produtos que já estão na vitrine antiga */
    try {
      const antigos = JSON.parse((await env.DB.get("produtos")) || "[]");
      for (const p of antigos) {
        e.ofertas.push(migrarProdutoAntigo(p));
      }
    } catch {}
    await gravar(env, e);
  }
  /* completa campos novos sem perder o que já existe */
  const base = estadoVazio();
  e.config = { ...base.config, ...(e.config || {}) };
  e.config.canais = { ...base.config.canais, ...(e.config.canais || {}) };
  e.config.resumo_diario = { ...base.config.resumo_diario, ...(e.config.resumo_diario || {}) };
  e.config.midia_paga = { ...base.config.midia_paga, ...(e.config.midia_paga || {}) };
  const lu = e.config.lucro || {};
  e.config.lucro = {
    reprise: { ...base.config.lucro.reprise, ...(lu.reprise || {}) },
    selecao: { ...base.config.lucro.selecao, ...(lu.selecao || {}) },
  };
  for (const k of ["ofertas", "campanhas", "fila", "pedidos", "log", "categorias"]) {
    if (!Array.isArray(e[k])) e[k] = base[k];
  }
  try { e.cliques = JSON.parse((await env.DB.get("cliques")) || "{}"); } catch { e.cliques = {}; }
  e.conexoes = e.conexoes || {};
  e.assinantes = { whatsapp: [], telegram: [], ...(e.assinantes || {}) };
  return e;
}

async function gravar(env, e) {
  if (!env.DB) return false;
  /* o plano grátis dá 10 ms de CPU por execução: estado enxuto = app rápido */
  if (e.log.length > 150) e.log = e.log.slice(-150);
  if (e.pedidos.length > 1500) e.pedidos = e.pedidos.slice(-1500);
  /* descartada não volta: sai do estado em vez de ficar ocupando a tela */
  e.campanhas = e.campanhas.filter((c) => c.status !== "descartada");
  if (e.campanhas.length > 120) e.campanhas = e.campanhas.slice(0, 120);
  try {
    const paraSalvar = { ...e };
    delete paraSalvar.cliques;   // os cliques moram na chave "cliques", para não serem sobrescritos
    delete paraSalvar._sem_kv;
    await env.DB.put(CHAVE_ESTADO, JSON.stringify(paraSalvar));
    /* de propósito só uma gravação por vez: o plano grátis da Cloudflare
       permite 1.000 gravações de KV por dia e isso aqui gasta uma */
    return true;
  } catch { return false; }
}

function migrarProdutoAntigo(p) {
  return {
    id: p.id || novoId(),
    nome: p.nome || "Sem nome",
    preco: p.preco || "",
    preco_ref: "", preco_ref_fonte: "",
    link: p.link || "",
    imagem: p.imagem || "",
    loja: adivinharLoja(p.link || ""),
    categoria: "",
    beneficio: "", problema: "", detalhes: {},
    fonte: "cadastro manual (/add)",
    consultado_em: p.criado_em || agora(),
    validade: 0,
    status: "ativa",
    criado_em: p.criado_em || agora(),
  };
}
function paraFormatoAntigo(o) {
  return { id: o.id, nome: o.nome, preco: o.preco, link: o.link, imagem: o.imagem, criado_em: o.criado_em };
}

function novoId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function registrar(e, tipo, texto, extra) {
  e.log.push({ em: agora(), tipo, texto, ...(extra || {}) });
}

/* ======================= TELEGRAM (API) ======================= */

async function tg(env, metodo, corpo) {
  const { token } = seg(env);
  if (!token) return { ok: false, description: FALTA_TOKEN };
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/${metodo}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(corpo),
    });
    return await r.json();
  } catch (e) {
    return { ok: false, description: String(e && e.message ? e.message : e) };
  }
}

/* Repasse de foto das lojas, só para o app conseguir desenhar o Story:
   o navegador não deixa exportar uma imagem de outro endereço. Lista
   fechada de lojas, para isto não virar um repassador aberto. */
const FOTOS_PERMITIDAS = [
  "mlstatic.com", "susercontent.com", "shopee.com.br", "tiktokcdn.com", "ibb.co", "imgur.com",
];

async function handleFotoProxy(url) {
  const alvo = url.searchParams.get("u") || "";
  let u;
  try { u = new URL(alvo); } catch { return new Response("link inválido", { status: 400 }); }
  if (u.protocol !== "https:") return new Response("só aceito https", { status: 400 });
  const liberado = FOTOS_PERMITIDAS.some((h) => u.hostname === h || u.hostname.endsWith("." + h));
  if (!liberado) return new Response("loja não permitida aqui", { status: 403 });
  try {
    const r = await fetch(u.toString(), { headers: { accept: "image/*" } });
    if (!r.ok) return new Response("não achei a foto", { status: 404 });
    const tipo = r.headers.get("content-type") || "image/jpeg";
    if (!/^image\//.test(tipo)) return new Response("isso não é uma imagem", { status: 415 });
    return new Response(r.body, {
      headers: {
        "content-type": tipo,
        "cache-control": "public, max-age=86400",
        "access-control-allow-origin": "*",
      },
    });
  } catch {
    return new Response("não consegui buscar a foto", { status: 502 });
  }
}

/* A foto chega pelo Telegram e fica hospedada lá; aqui a gente só
   repassa, para o endereço da imagem nunca carregar o token. */
async function handleImagem(pathname, env) {
  const id = pathname.slice(5).split("?")[0];
  const { token } = seg(env);
  if (!token) return new Response("sem token", { status: 404 });
  try {
    const e = await ler(env);
    const o = e.ofertas.find((x) => x.id === id);
    if (!o || !o.foto_file_id) return new Response("sem foto", { status: 404 });
    const info = await tg(env, "getFile", { file_id: o.foto_file_id });
    if (!info || !info.ok || !info.result || !info.result.file_path) {
      return new Response("sem foto", { status: 404 });
    }
    const r = await fetch("https://api.telegram.org/file/bot" + token + "/" + info.result.file_path);
    if (!r.ok) return new Response("sem foto", { status: 404 });
    return new Response(r.body, {
      headers: {
        "content-type": r.headers.get("content-type") || "image/jpeg",
        "cache-control": "public, max-age=86400",
      },
    });
  } catch {
    return new Response("sem foto", { status: 404 });
  }
}

async function handleSetup(url, env) {
  const { chave, token } = seg(env);
  if (!token) return new Response(FALTA_TOKEN, { status: 500 });
  if (!chave) return new Response(FALTA_CHAVE, { status: 500 });
  if (url.searchParams.get("key") !== chave) {
    return new Response("Chave inválida.", { status: 403 });
  }
  const r = await tg(env, "setWebhook", { url: url.origin + "/tg", allowed_updates: ["message", "callback_query", "my_chat_member"] });
  const info = await tg(env, "getWebhookInfo", {});
  return jsonOk({ setWebhook: r, webhook: info });
}

/* =======================================================================
   ROBÔ 8 — GARIMPEIRO
   Vasculha a API de afiliados da Shopee, pontua o que achou e cadastra
   as melhores como rascunho. Nada vai ao ar sozinho: o benefício é seu
   para escrever e a aprovação é sua para dar.
   ======================================================================= */

const GARIMPO_PADRAO = {
  ativo: true,
  por_rodada: 6,
  min_comissao: 4,
  min_vendas: 30,
  min_nota: 4.3,
  preco_max: 0,
  hora: "08:00",
  ultima_rodada: "",
  buscas: [
    { termo: "bíblia sagrada", categoria: "artigos-cristaos" },
    { termo: "camiseta cristã", categoria: "artigos-cristaos" },
    { termo: "utensílios de cozinha", categoria: "casa-cozinha" },
    { termo: "organizador para casa", categoria: "casa-cozinha" },
    { termo: "acessórios femininos", categoria: "moda-acessorios" },
    { termo: "material escolar", categoria: "papelaria-educacao" },
  ],
};

function cfgGarimpo(e) {
  const c = { ...GARIMPO_PADRAO, ...(e.config.garimpo || {}) };
  if (!Array.isArray(c.buscas) || !c.buscas.length) c.buscas = GARIMPO_PADRAO.buscas;
  return c;
}

function primeiroErro(j) {
  if (!j) return "sem resposta";
  if (j.erro) return String(j.erro);
  if (Array.isArray(j.errors) && j.errors.length) {
    const m = j.errors[0];
    return String((m && (m.message || m.extensions && m.extensions.message)) || JSON.stringify(m));
  }
  return "";
}

const CAMPOS_BUSCA = [
  "itemId", "productName", "imageUrl", "price", "priceMin", "priceMax",
  "priceDiscountRate", "commissionRate", "commission", "sales", "ratingStar",
  "offerLink", "productLink", "shopName",
];

/* pede uma leva por palavra-chave; se a Shopee recusar um campo ou um
   argumento, tira só ele e repete, em vez de a busca inteira falhar */
async function buscarOfertasShopee(env, termo, limite) {
  let campos = CAMPOS_BUSCA.slice();
  let args = ['keyword:"' + String(termo).replace(/["\\]/g, "") + '"', "sortType:2", "limit:" + Number(limite || 20), "page:1"];
  for (let tentativa = 0; tentativa < 8; tentativa++) {
    const query = "query{productOfferV2(" + args.join(",") + "){nodes{" + campos.join(" ") + "}}}";
    const j = await shopeeGraphQL(env, query);
    const nos = j && j.data && j.data.productOfferV2 && j.data.productOfferV2.nodes;
    if (Array.isArray(nos)) return { nodes: nos, campos };
    const msg = primeiroErro(j);
    const mc = /Cannot query field ["'`]?([A-Za-z_]+)/.exec(msg);
    if (mc && campos.indexOf(mc[1]) >= 0 && campos.length > 3) {
      campos = campos.filter((c) => c !== mc[1]);
      continue;
    }
    const ma = /argument ["'`]?([A-Za-z_]+)/.exec(msg);
    if (ma) {
      const antes = args.length;
      args = args.filter((a) => a.indexOf(ma[1] + ":") !== 0);
      if (args.length < antes && args.length) continue;
    }
    return { erro: msg || "a Shopee respondeu de um jeito que não reconheço" };
  }
  return { erro: "a Shopee recusou a consulta depois de várias tentativas" };
}

/* comissão pode vir 0,12 ou 12: normaliza para porcentagem */
function pctComissao(v) {
  const n = Number(v || 0);
  if (!isFinite(n) || n <= 0) return 0;
  return n <= 1 ? n * 100 : n;
}

/* a nota é só das coisas que a Shopee publicou: nada é inventado aqui */
function pontuarGarimpo(n, cfg) {
  const com = pctComissao(n.commissionRate);
  const vendas = Number(n.sales || 0);
  const nota = Number(n.ratingStar || 0);
  const preco = Number(n.price || n.priceMin || 0);
  const desconto = pctComissao(n.priceDiscountRate);

  const faltas = [];
  if (com < cfg.min_comissao) faltas.push("comissão de " + com.toFixed(1) + "% abaixo de " + cfg.min_comissao + "%");
  if (vendas < cfg.min_vendas) faltas.push(vendas + " vendas, abaixo de " + cfg.min_vendas);
  if (nota && nota < cfg.min_nota) faltas.push("nota " + nota.toFixed(1) + ", abaixo de " + cfg.min_nota);
  if (cfg.preco_max > 0 && preco > cfg.preco_max) faltas.push("preço acima do teto");
  if (faltas.length) return { passou: false, faltas };

  const pontos = com * 2 + Math.log10(vendas + 1) * 12 + (nota ? (nota - 4) * 20 : 0) + desconto * 0.3;
  const motivos = ["comissão de " + com.toFixed(1) + "%"];
  if (vendas) motivos.push(vendas + " vendas");
  if (nota) motivos.push("nota " + nota.toFixed(1));
  if (desconto >= 5) motivos.push(desconto.toFixed(0) + "% de desconto segundo a Shopee");
  return { passou: true, pontos, motivos, com, vendas, nota, preco };
}

function jaTenho(e, n) {
  const id = String(n.itemId || "");
  const link = String(n.offerLink || n.productLink || "");
  return e.ofertas.some((o) =>
    (id && String((o.detalhes || {}).item_id || "") === id) ||
    (link && (o.link === link))
  );
}

function reais(v) {
  const n = Number(v || 0);
  if (!isFinite(n) || n <= 0) return "";
  return n.toFixed(2).replace(".", ",");
}

async function rodarGarimpeiro(env, e, forcado) {
  const { appId, secret } = credShopee(env);
  if (!appId || !secret) {
    return { ok: false, erro: "faltam SHOPEE_APP_ID e SHOPEE_SECRET nas variáveis do Worker" };
  }
  const cfg = cfgGarimpo(e);
  if (!cfg.ativo && !forcado) return { ok: false, erro: "o garimpeiro está desligado em Ajustes" };

  const candidatas = [];
  const recusadas = [];
  const erros = [];
  let vistas = 0;

  for (const b of cfg.buscas.slice(0, 8)) {
    const r = await buscarOfertasShopee(env, b.termo, 20);
    if (r.erro) { erros.push(b.termo + ": " + r.erro); continue; }
    for (const n of r.nodes || []) {
      vistas++;
      if (jaTenho(e, n)) continue;
      const p = pontuarGarimpo(n, cfg);
      if (!p.passou) { recusadas.push({ nome: n.productName, faltas: p.faltas }); continue; }
      candidatas.push({ no: n, busca: b, ...p });
    }
  }

  if (!candidatas.length) {
    return {
      ok: erros.length === 0,
      vistas, achadas: 0, cadastradas: 0,
      erro: erros.length ? erros[0] : "",
      erros,
      recusadas: recusadas.length,
    };
  }

  candidatas.sort((a, b) => b.pontos - a.pontos);
  const escolhidas = candidatas.slice(0, Math.max(1, Number(cfg.por_rodada) || 6));

  for (const c of escolhidas) {
    const n = c.no;
    const link = String(n.offerLink || n.productLink || "");
    const o = {
      id: novoId(),
      criado_em: agora(),
      status: "rascunho",
      na_vitrine: false,
      nome: String(n.productName || "").trim(),
      preco: reais(n.price || n.priceMin),
      preco_ref: "",
      preco_ref_fonte: "",
      link,
      /* veio da API oficial de afiliados: o link já é o seu */
      link_confirmado: !!n.offerLink,
      imagem: String(n.imageUrl || "").trim(),
      loja: "shopee",
      categoria: c.busca.categoria || "",
      beneficio: "",
      problema: "",
      fonte: 'garimpeiro: busca "' + c.busca.termo + '" na API de afiliados da Shopee',
      consultado_em: agora(),
      garimpada_em: agora(),
      garimpo_motivos: c.motivos,
      detalhes: {
        item_id: String(n.itemId || ""),
        vendas: c.vendas || 0,
        nota: c.nota || 0,
        comissao_pct: Number(c.com.toFixed(1)),
        loja_shopee: String(n.shopName || ""),
      },
    };
    e.ofertas.unshift(o);
    registrar(e, "garimpada", `${o.nome} garimpada na Shopee (${c.motivos.join(", ")}).`);
  }

  cfg.ultima_rodada = dataLocalISO();
  e.config.garimpo = cfg;
  await gravar(env, e);
  return {
    ok: true,
    vistas,
    achadas: candidatas.length,
    cadastradas: escolhidas.length,
    recusadas: recusadas.length,
    erros,
  };
}

/* =======================================================================
   ROBÔ 1 — OFERTAS
   Aceita links colados, registra fonte e horário da consulta e só
   anuncia desconto quando existe preço de referência verificável.
   ======================================================================= */

const LOJAS = {
  shopee: {
    nome: "Shopee",
    hosts: ["shopee.com.br", "s.shopee.com.br", "shp.ee", "br.shp.ee"],
    param_campanha: "sub_id1",
    api: "exige aprovação no programa de afiliados",
  },
  mercadolivre: {
    nome: "Mercado Livre",
    hosts: ["meli.la", "mercadolivre.com.br", "www.mercadolivre.com.br", "mercadolivre.com", "produto.mercadolivre.com.br", "mercadolibre.com"],
    param_campanha: "",
    api: "exige aprovação no programa de afiliados",
  },
  tiktokshop: {
    nome: "TikTok Shop",
    hosts: ["vt.tiktok.com", "vm.tiktok.com", "tiktok.com", "www.tiktok.com", "shop.tiktok.com"],
    param_campanha: "",
    api: "exige conta de criador habilitada",
  },
  outra: { nome: "Outra loja", hosts: [], param_campanha: "", api: "" },
};

function adivinharLoja(link) {
  let h = "";
  try { h = new URL(link).hostname.toLowerCase(); } catch { return "outra"; }
  for (const [slug, l] of Object.entries(LOJAS)) {
    if (slug === "outra") continue;
    if (l.hosts.some((x) => h === x || h.endsWith("." + x))) return slug;
  }
  return "outra";
}

/* ROBÔ 2 — LINKS: confere o destino e preserva a atribuição da comissão */
function analisarLink(link, lojaEscolhida) {
  const r = { ok: false, loja: "outra", host: "", aviso: "", link: String(link || "").trim() };
  if (!r.link) { r.aviso = "Sem link de afiliado."; return r; }
  let u;
  try { u = new URL(r.link); } catch { r.aviso = "O endereço não é um link válido."; return r; }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    r.aviso = "O link precisa começar com https.";
    return r;
  }
  r.host = u.hostname;
  r.loja = adivinharLoja(r.link);
  if (lojaEscolhida && lojaEscolhida !== "outra" && r.loja !== lojaEscolhida) {
    r.aviso = `O link aponta para ${r.host}, que não é da loja escolhida (${LOJAS[lojaEscolhida].nome}). Confira antes de divulgar.`;
    return r;
  }
  r.ok = true;
  /* nada de reescrever o link: os parâmetros de atribuição ficam como vieram */
  return r;
}

/* acrescenta identificador de campanha só se você ligar isso para a loja */
function linkComCampanha(oferta, canal, config) {
  const bruto = oferta.link;
  const regra = (config.campanha_por_loja || {})[oferta.loja];
  if (!regra || !regra.ativo || !regra.param) return bruto;
  try {
    const u = new URL(bruto);
    if (u.searchParams.has(regra.param)) return bruto;  // já vem marcado: não mexe
    u.searchParams.set(regra.param, "garimpo-" + canal);
    return u.toString();
  } catch { return bruto; }
}

/* o link que vai nas publicações passa pelo nosso contador de cliques */
function linkPublicavel(origem, oferta, canal) {
  return `${origem}/ir/${oferta.id}?c=${encodeURIComponent(canal)}`;
}

function temDescontoVerificavel(o) {
  const a = precoNumero(o.preco_ref), b = precoNumero(o.preco);
  return !!(o.preco_ref && o.preco_ref_fonte && a && b && a > b);
}
function precoNumero(txt) {
  if (!txt) return 0;
  const n = String(txt).replace(/[^\d,.-]/g, "").replace(/\.(?=\d{3}\b)/g, "").replace(",", ".");
  const v = parseFloat(n);
  return isFinite(v) ? v : 0;
}
function precoBonito(txt) {
  const v = precoNumero(txt);
  if (!v) return String(txt || "").trim();
  const [reais, centavos] = v.toFixed(2).split(".");
  return "R$ " + reais.replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "," + centavos;
}
function descontoPct(o) {
  if (!temDescontoVerificavel(o)) return 0;
  const a = precoNumero(o.preco_ref), b = precoNumero(o.preco);
  return Math.round((1 - b / a) * 100);
}

function ofertaPendencias(o, e) {
  const f = [];
  if (!o.nome || o.nome.length < 3) f.push("nome da oferta");
  if (!o.link) f.push("link de afiliado");
  else if (!o.link_confirmado) f.push("confirmar que o link saiu do painel oficial");
  if (!o.preco) f.push("preço conferido");
  if (!o.categoria) f.push("categoria");
  if (!o.beneficio) f.push("benefício principal");
  if (o.validade && o.validade < agora()) f.push("validade vencida: conferir preço");
  const a = analisarLink(o.link, o.loja);
  if (o.link && !a.ok) f.push(a.aviso);
  return f;
}

/* campos que ajudam a pessoa a escolher, por categoria */
const CAMPOS_CATEGORIA = {
  "artigos-cristaos": [
    { k: "tipo", r: "Tipo (Bíblia, camiseta, chaveiro, devocional, marcador)" },
    { k: "traducao", r: "Tradução (só se estiver no anúncio)" },
    { k: "letra", r: "Tamanho da letra" },
    { k: "recursos", r: "Recursos de estudo descritos no anúncio" },
    { k: "estampa", r: "Estampa / versículo" },
    { k: "tecido", r: "Tecido" },
    { k: "medidas", r: "Tabela de medidas" },
    { k: "material", r: "Material" },
    { k: "tamanho", r: "Tamanho / dimensões" },
  ],
  "casa-cozinha": [
    { k: "material", r: "Material" },
    { k: "medidas", r: "Medidas" },
    { k: "capacidade", r: "Capacidade" },
    { k: "lava_loucas", r: "Pode ir à lava-louças?" },
  ],
  "moda-acessorios": [
    { k: "tecido", r: "Tecido" },
    { k: "medidas", r: "Tabela de medidas" },
    { k: "cores", r: "Cores disponíveis" },
  ],
  "papelaria-educacao": [
    { k: "paginas", r: "Páginas / folhas" },
    { k: "faixa_idade", r: "Faixa de idade indicada" },
    { k: "material", r: "Material / acabamento" },
  ],
};

/* ----------------------------------------------------------------------
   API oficial de Afiliados da Shopee.
   Só entra em ação quando as duas chaves existirem em
   Settings > Variables and Secrets:  SHOPEE_APP_ID  e  SHOPEE_SECRET.
   Sem elas, nada muda e o app segue como está hoje.
   ---------------------------------------------------------------------- */

const SHOPEE_API = "https://open-api.affiliate.shopee.com.br/graphql";
const UA_ROBO = "Mozilla/5.0 (compatible; GarimpoBot/1.0; +https://garimpo.diegoperes777.workers.dev)";

function credShopee(env) {
  return {
    appId: String((env && env.SHOPEE_APP_ID) || ""),
    secret: String((env && env.SHOPEE_SECRET) || ""),
  };
}

async function sha256hex(txt) {
  const dados = new TextEncoder().encode(txt);
  const resumo = await crypto.subtle.digest("SHA-256", dados);
  return Array.from(new Uint8Array(resumo)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function shopeeGraphQL(env, query) {
  const { appId, secret } = credShopee(env);
  if (!appId || !secret) return { erro: "sem credenciais" };
  /* o corpo assinado tem de ser idêntico ao corpo enviado, byte por byte */
  const corpo = JSON.stringify({ query });
  const ts = Math.floor(Date.now() / 1000);
  const assinatura = await sha256hex(appId + ts + corpo + secret);
  try {
    const r = await fetch(SHOPEE_API, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "SHA256 Credential=" + appId + ", Timestamp=" + ts + ", Signature=" + assinatura,
      },
      body: corpo,
    });
    return await r.json();
  } catch (e) {
    return { erro: String((e && e.message) || e) };
  }
}

/* campos que a gente pede; se a Shopee recusar algum, ele sai e a
   consulta é refeita, em vez de a importação inteira falhar */
const CAMPOS_SHOPEE = [
  "itemId", "productName", "imageUrl", "price", "priceMin",
  "commissionRate", "offerLink", "productLink", "shopName", "ratingStar", "sales",
];

async function buscarProdutoShopee(env, itemId) {
  let campos = CAMPOS_SHOPEE.slice();
  for (let tentativa = 0; tentativa < 5; tentativa++) {
    const query = "query{productOfferV2(itemId:" + Number(itemId) + "){nodes{" + campos.join(" ") + "}}}";
    const j = await shopeeGraphQL(env, query);
    const nos = j && j.data && j.data.productOfferV2 && j.data.productOfferV2.nodes;
    if (Array.isArray(nos)) return nos[0] || null;
    const texto = JSON.stringify((j && (j.errors || j.erro)) || "");
    const m = texto.match(/Cannot query field [\\"']+([A-Za-z0-9_]+)/);
    if (m && campos.indexOf(m[1]) >= 0 && campos.length > 2) {
      campos = campos.filter((c) => c !== m[1]);
      continue;
    }
    return null;
  }
  return null;
}

/* o link curto esconde os números do produto; seguir o redirecionamento revela */
async function idsDoLinkShopee(link) {
  let alvo = link;
  try {
    const r = await fetch(link, { redirect: "follow", headers: { "user-agent": UA_ROBO } });
    alvo = r.url || link;
  } catch {}
  let m = alvo.match(/-i\.(\d+)\.(\d+)/);
  if (m) return { shopId: m[1], itemId: m[2] };
  m = alvo.match(/\/(\d{5,})\/(\d{5,})/);
  if (m) return { shopId: m[1], itemId: m[2] };
  return null;
}

/* ----------------------------------------------------------------------
   API pública do Mercado Livre.
   Não precisa de chave; quando ela responde, vem nome, preço, foto e
   também as características do anúncio (tecido, cor, medidas).
   Se ela recusar, o app volta a ler a página, como antes.
   ---------------------------------------------------------------------- */

const ML_API = "https://api.mercadolibre.com";

function idsDoLinkML(url) {
  const u = String(url || "");
  let m = u.match(/\/p\/(MLB\d+)/i);
  if (m) return { tipo: "products", id: m[1].toUpperCase() };
  m = u.match(/(MLB)-?(\d{6,})/i);
  if (m) return { tipo: "items", id: "MLB" + m[2] };
  return null;
}

/* nomes que o Mercado Livre usa -> campos das nossas categorias */
const DE_PARA_ML = {
  material: "material", composicao: "tecido", tecido: "tecido",
  cor: "cores", cores: "cores", "cor principal": "cores",
  tamanho: "tamanho", medidas: "medidas", "medidas da embalagem": "medidas",
  altura: "medidas", largura: "medidas", profundidade: "medidas",
  capacidade: "capacidade", "numero de paginas": "paginas",
  "quantidade de paginas": "paginas", idioma: "traducao",
  "idade minima recomendada": "faixa_idade", "faixa etaria": "faixa_idade",
};

function semAcento(t) {
  return String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function detalhesDoML(atributos) {
  const d = {};
  for (const a of atributos || []) {
    const valor = a && (a.value_name || a.value_struct && a.value_struct.number);
    if (!valor) continue;
    const campo = DE_PARA_ML[semAcento(a.name)];
    if (!campo) continue;
    /* medidas podem vir em pedaços: altura, largura, profundidade */
    d[campo] = d[campo] ? d[campo] + " x " + valor : String(valor);
  }
  return d;
}

/* o código do produto também mora dentro da página, e é por ali que a
   gente acha quando o endereço final não volta do redirecionamento */
function idsNoTexto(t) {
  const m = String(t || "").match(/\bMLB-?(\d{8,})\b/);
  return m ? { tipo: "items", id: "MLB" + m[1] } : null;
}

async function buscarNoMercadoLivre(ids) {
  if (!ids) return { erro: "sem código do produto" };
  let j = null, ultimo = 0;
  for (const cabecalho of [{ accept: "application/json" }, { accept: "application/json", "user-agent": UA_ROBO }]) {
    try {
      const r = await fetch(ML_API + "/" + ids.tipo + "/" + ids.id, { headers: cabecalho });
      if (r.ok) { j = await r.json(); break; }
      ultimo = r.status;
    } catch (e) { ultimo = -1; }
  }
  if (!j) return { erro: ultimo === -1 ? "não consegui chamar a API" : "resposta " + ultimo };
  if (!j || (!j.title && !j.name)) return { erro: "a API não reconheceu " + ids.id };

  const fotos = j.pictures || (j.pictures === undefined && j.picture ? [j.picture] : []);
  const primeira = fotos && fotos[0];
  const bb = j.buy_box_winner || {};
  return {
    nome: j.title || j.name || "",
    preco: j.price || bb.price || "",
    imagem: (primeira && (primeira.secure_url || primeira.url)) || j.thumbnail || "",
    detalhes: detalhesDoML(j.attributes),
  };
}

/* ----------------------------------------------------------------------
   Puxar os dados direto da página do produto.
   A loja é quem responde: o que ela não disser fica em branco, nunca
   é inventado aqui.
   ---------------------------------------------------------------------- */

async function importarDoLink(link, env) {
  const r = { ok: false, nome: "", imagem: "", preco: "", loja: "", comissao: "", via: "", detalhes: {}, aviso: "" };
  const a = analisarLink(link, "");
  if (!a.ok) { r.aviso = a.aviso; return r; }
  r.loja = a.loja;

  /* caminho bom: a própria Shopee responde, com dado oficial */
  if (r.loja === "shopee") {
    const cred = credShopee(env);
    if (cred.appId && cred.secret) {
      const ids = await idsDoLinkShopee(link);
      if (ids) {
        const n = await buscarProdutoShopee(env, ids.itemId);
        if (n) {
          r.nome = limparNome(n.productName || "");
          r.imagem = n.imageUrl || "";
          r.preco = limparPreco(n.price || n.priceMin || "");
          r.comissao = n.commissionRate ? String(n.commissionRate) : "";
          r.via = "API oficial da Shopee";
          r.ok = !!(r.nome || r.preco || r.imagem);
          if (r.ok) return r;
        }
      }
    }
  }

  let html = "", pagina = link;
  try {
    const resp = await fetch(link, {
      redirect: "follow",
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; GarimpoBot/1.0; +https://garimpo.diegoperes777.workers.dev)",
        "accept": "text/html,application/xhtml+xml",
        "accept-language": "pt-BR,pt;q=0.9",
      },
    });
    if (!resp.ok) {
      r.aviso = "A loja respondeu " + resp.status + " para esse link. Preencha à mão.";
      return r;
    }
    const inteiro = await resp.text();
    html = inteiro.slice(0, 1000000);
    pagina = resp.url || link;
    if (adivinharLoja(pagina) !== "outra") r.loja = adivinharLoja(pagina);

  } catch (e) {
    r.aviso = "Não consegui abrir esse link daqui. Preencha à mão.";
    return r;
  }

  /* Mercado Livre: a API pública traz o preço e as características que a
     página não mostra. O código do produto vem do endereço final ou,
     quando ele não volta do redirecionamento, de dentro da página. */
  if (r.loja === "mercadolivre") {
    const ids = idsDoLinkML(pagina) || idsDoLinkML(link) || idsNoTexto(html);
    const ml = await buscarNoMercadoLivre(ids);
    if (ml && !ml.erro) {
      r.nome = limparNome(ml.nome);
      r.preco = limparPreco(ml.preco);
      r.imagem = ml.imagem || "";
      r.detalhes = ml.detalhes || {};
      r.via = "API pública do Mercado Livre";
      r.ok = !!(r.nome || r.preco || r.imagem);
      if (r.ok) return r;
    }
    if (ml && ml.erro) r.aviso = "Mercado Livre pela API: " + ml.erro + ". Usei o que a página mostrou. ";
  }

  const head = html.split(/<\/head\s*>/i, 1)[0].slice(0, 150000);
  const produto = produtoEstruturado(html);
  const titulo = limparNome(produto.name || meta(head, ["og:title", "twitter:title"]) || tagTitulo(head));
  const oferta = (Array.isArray(produto.offers) ? produto.offers[0] : produto.offers) || {};
  if (!titulo || /captcha|access denied|acesso negado|iniciar sess[aã]o|faça login|verify you are human|^shopee(?: brasil)?$|^mercado livre(?: brasil)?$|^tiktok(?: shop)?$/i.test(titulo)) {
    r.aviso = "A loja não mostrou o anúncio. Cole o texto de Compartilhar para aproveitar os dados que aparecem nele.";
    return r;
  }
  const foto = Array.isArray(produto.image) ? produto.image[0] : produto.image;
  const imagem = (foto && (foto.url || foto.contentUrl || foto)) || meta(head, ["og:image", "twitter:image"]);
  if (typeof imagem === "string" && imagem) {
    try {
      const url = new URL(imagem, pagina);
      if (/^https?:$/.test(url.protocol)) r.imagem = url.href;
    } catch {}
  }
  r.nome = titulo;
  r.preco = limparPreco(
    oferta.price || oferta.lowPrice ||
    meta(head, ["product:price:amount", "og:price:amount", "twitter:data1"]) ||
    precoNaPagina(html)
  );
  if (!r.nome && !r.imagem && !r.preco) {
    r.aviso = "A loja não devolveu os dados do produto para o nosso robô. Preencha à mão.";
    return r;
  }
  r.ok = true;
  const faltou = [];
  if (!r.nome) faltou.push("nome");
  if (!r.preco) faltou.push("preço");
  if (!r.imagem) faltou.push("foto");
  if (faltou.length) r.aviso = (r.aviso || "") + "A loja não informou: " + faltou.join(", ") + ". Confira e complete.";
  return r;
}

function meta(html, nomes) {
  for (const n of nomes) {
    const padroes = [
      new RegExp('<meta[^>]+(?:property|name)=["\']' + n + '["\'][^>]*content=["\']([^"\']+)', "i"),
      new RegExp('<meta[^>]+content=["\']([^"\']+)["\'][^>]*(?:property|name)=["\']' + n + '["\']', "i"),
    ];
    for (const p of padroes) {
      const m = html.match(p);
      if (m && m[1]) return desescapar(m[1].trim());
    }
  }
  return "";
}
function tagTitulo(html) {
  const m = html.match(/<title[^>]*>([^<]{3,300})<\/title>/i);
  return m ? desescapar(m[1].trim()) : "";
}
/* O Mercado Livre não mostra o preço nas etiquetas simples, mas ele
   está na página: em etiqueta própria, no bloco de dados ou na marcação
   visível, que separa reais e centavos em pedaços. */
function precoNaPagina(html) {
  let m = html.match(/<meta[^>]+itemprop=["']price["'][^>]*content=["']([0-9.,]+)/i)
       || html.match(/<meta[^>]+content=["']([0-9.,]+)["'][^>]*itemprop=["']price["']/i);
  if (m) return m[1];
  m = html.match(/andes-money-amount__fraction[^>]*>\s*([0-9.]+)\s*<\/span>(?:[\s\S]{0,200}?andes-money-amount__cents[^>]*>\s*([0-9]{2}))?/i);
  if (m) return m[1].replace(/\./g, "") + (m[2] ? "," + m[2] : "");
  m = html.match(/"price"\s*:\s*"?([0-9]+(?:\.[0-9]{1,2})?)"?/);
  if (m) return m[1];
  return "";
}

function produtoEstruturado(html) {
  function produto(obj) {
    if (!obj || typeof obj !== "object") return null;
    if (Array.isArray(obj)) {
      for (const item of obj) { const p = produto(item); if (p) return p; }
      return null;
    }
    if ([].concat(obj["@type"] || []).includes("Product")) return obj;
    return produto(obj.mainEntity) || produto(obj["@graph"]);
  }
  for (const bloco of html.matchAll(/<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { const p = produto(JSON.parse(bloco[1])); if (p) return p; } catch {}
  }
  return {};
}
function desescapar(t) {
  return String(t)
    /* as lojas escrevem acento como &#237; — sem isso o nome vem todo picado */
    .replace(/&#x([0-9a-fA-F]+);/g, (m, h) => seguroDoCodigo(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => seguroDoCodigo(parseInt(d, 10)))
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ").trim();
}
function seguroDoCodigo(n) {
  try {
    if (!isFinite(n) || n < 32 || n > 0x10ffff) return "";
    return String.fromCodePoint(n);
  } catch { return ""; }
}
function limparNome(t) {
  let n = String(t || "");
  n = n.split("|")[0].split(" - Shopee")[0].split(" | Shopee")[0].trim();
  n = n.replace(/^(compre|comprar)\s+/i, "");
  if (n.length > 70) {
    const corte = n.slice(0, 70);
    n = corte.slice(0, corte.lastIndexOf(" ") > 30 ? corte.lastIndexOf(" ") : 70).trim();
  }
  return n;
}
function limparPreco(t) {
  const v = precoNumero(t);
  return v ? v.toFixed(2).replace(".", ",") : "";
}

/* =======================================================================
   ROBÔ 3 — CRIAÇÃO
   Uma peça para cada canal, em português natural, sempre identificando
   que é divulgação de afiliado e usando só o que está confirmado.
   ======================================================================= */

/* marcação curta de publicidade no fim dos posts (escolha do dono do canal) */
const AVISO_AFILIADA = "#publi";
/* textos antigos, que ainda podem estar em campanhas já montadas */
const AVISOS_ANTIGOS = [
  ["Divulgação de afiliada: eu recebo uma comissão pelas compras feitas por este link, sem custo a mais para você.", "#publi"],
  ["\nLink de afiliada, sem custo a mais para você.", ""],
  [" É link de afiliada, eu recebo comissão e você não paga nada a mais.", ""],
];
function semAvisoAntigo(t) {
  let r = String(t == null ? "" : t);
  for (const [velho, novo] of AVISOS_ANTIGOS) r = r.split(velho).join(novo);
  return r;
}
/* aplica em todas as peças de uma campanha (textos, roteiros e legendas) */
function pecasAtuais(x) {
  if (typeof x === "string") return semAvisoAntigo(x).split("\n\n#publi\n\n#").join("\n\n#publi #");
  if (Array.isArray(x)) return x.map(pecasAtuais);
  if (x && typeof x === "object") {
    const r = {};
    for (const k of Object.keys(x)) r[k] = pecasAtuais(x[k]);
    return r;
  }
  return x;
}

function detalhesTexto(o, limite = 3) {
  const defs = CAMPOS_CATEGORIA[o.categoria] || [];
  const linhas = [];
  for (const d of defs) {
    const v = (o.detalhes || {})[d.k];
    if (v) linhas.push(`${rotuloCurto(d.k)}: ${v}`);
    if (linhas.length >= limite) break;
  }
  return linhas;
}
function rotuloCurto(k) {
  const m = {
    tipo: "Tipo", traducao: "Tradução", letra: "Letra", recursos: "Estudo",
    estampa: "Estampa", tecido: "Tecido", medidas: "Medidas", material: "Material",
    tamanho: "Tamanho", capacidade: "Capacidade", lava_loucas: "Lava-louças",
    cores: "Cores", paginas: "Páginas", faixa_idade: "Idade",
  };
  return m[k] || k;
}

function pecaTelegram(o, origem, config) {
  const l = [];
  l.push("🛒 " + o.nome);
  if (o.beneficio) l.push(o.beneficio);
  const det = detalhesTexto(o, 3);
  if (det.length) l.push(det.join(" · "));
  if (temDescontoVerificavel(o)) {
    l.push(`De ${precoBonito(o.preco_ref)} por *${precoBonito(o.preco)}* (−${descontoPct(o)}%)`);
    l.push(`_Preço de referência: ${o.preco_ref_fonte}_`);
  } else {
    l.push(`Preço conferido: *${precoBonito(o.preco)}*`);
  }
  l.push(`Loja: ${LOJAS[o.loja] ? LOJAS[o.loja].nome : "loja"} · conferido em ${carimbo(o.consultado_em)}`);
  l.push("");
  l.push(AVISO_AFILIADA);
  return l.join("\n");
}

/* A mesma peça do Telegram, sem a marcação dele e com o link no corpo,
   porque fora do Telegram o link não cabe num botão. É isso que faz o
   post sair igual em todo canto. */
function pecaPadrao(o, origem, canal, config) {
  const l = [];
  l.push("🛒 " + o.nome);
  if (o.beneficio) l.push(o.beneficio);
  const det = detalhesTexto(o, 3);
  if (det.length) l.push(det.join(" · "));
  if (temDescontoVerificavel(o)) {
    l.push(`De ${precoBonito(o.preco_ref)} por ${precoBonito(o.preco)} (−${descontoPct(o)}%)`);
    l.push(`Preço de referência: ${o.preco_ref_fonte}`);
  } else {
    l.push(`Preço conferido: ${precoBonito(o.preco)}`);
  }
  l.push(`Loja: ${LOJAS[o.loja] ? LOJAS[o.loja].nome : "loja"} · conferido em ${carimbo(o.consultado_em)}`);
  l.push("");
  /* vai colado por você no WhatsApp: o link de afiliado direto, que abre a loja sem passar pelo Garimpo */
  l.push(linkComCampanha(o, canal, config || {}));
  l.push("");
  l.push(AVISO_AFILIADA);
  return l.join("\n");
}

function pecaWhatsapp(o) {
  const l = [`*${o.nome}*`];
  if (o.beneficio) l.push(o.beneficio);
  const det = detalhesTexto(o, 2);
  if (det.length) l.push(det.join(" · "));
  l.push(temDescontoVerificavel(o)
    ? `De ${precoBonito(o.preco_ref)} por *${precoBonito(o.preco)}*`
    : `Preço conferido: *${precoBonito(o.preco)}*`);
  l.push("");
  l.push(AVISO_AFILIADA);
  l.push("Para parar de receber, responda SAIR.");
  return l.join("\n");
}

function pecaVitrine(o) {
  const l = [];
  if (o.problema) l.push(o.problema);
  if (o.beneficio) l.push(o.beneficio);
  const det = detalhesTexto(o, 6);
  if (det.length) l.push(det.join(" · "));
  return l.join(" ");
}

function roteiroTikTok(o) {
  const nomeBusca = o.nome;
  const falas = [];
  falas.push({ t: "0-2s", fala: o.problema ? o.problema : `Olha o que resolve isso aqui: ${o.nome}.`, cena: "Mostre o problema acontecendo, sem explicar nada ainda." });
  falas.push({ t: "2-6s", fala: o.beneficio || "Veja o que acontece quando eu uso.", cena: `Produto em uso, bem de perto, mãos aparecendo.` });
  const det = detalhesTexto(o, 2);
  falas.push({ t: "6-11s", fala: det.length ? det.join(". ") + "." : "Detalhe que faz diferença no dia a dia.", cena: "Close no detalhe citado (material, medida, estampa)." });
  falas.push({ t: "11-15s", fala: temDescontoVerificavel(o)
      ? `Saiu de ${precoBonito(o.preco_ref)} por ${precoBonito(o.preco)}.`
      : `Está ${precoBonito(o.preco)}.`, cena: "Antes e depois lado a lado." });
  falas.push({ t: "15-18s", fala: `Procure por "${nomeBusca}" no link da bio. Corre que o preço muda rápido.`, cena: "Você olhando para a câmera, produto na mão." });
  return {
    gancho: falas[0].fala,
    legendas: falas.map((f) => `${f.t} — ${f.fala}`),
    cenas: falas.map((f, i) => `Cena ${i + 1} (${f.t}): ${f.cena}`),
    chamada: `Procure por "${nomeBusca}" no link da bio`,
    hashtags: hashtags(o, "tiktok"),
  };
}

function hashtags(o, rede) {
  const base = { "artigos-cristaos": ["#fé", "#versiculododia", "#presentecristao", "#artigoscristaos"],
                 "casa-cozinha": ["#casaeorganizacao", "#cozinha", "#utilidadesdomesticas", "#organizacao"],
                 "moda-acessorios": ["#look", "#achadinhosdemoda", "#acessorios", "#modafeminina"],
                 "papelaria-educacao": ["#papelaria", "#planner", "#materialescolar", "#estudos"] };
  const loja = { shopee: "#achadinhosshopee", mercadolivre: "#achadosmercadolivre", tiktokshop: "#tiktokshop" }[o.loja];
  /* o TikTok lê hashtag como assunto: poucas e certeiras funcionam melhor */
  const extra = rede === "tiktok" ? ["#tiktokmefezcomprar", "#achadinhos"] : ["#achadinhos", "#achadosdodia", "#garimpo"];
  const todas = [...extra, ...(base[o.categoria] || []), ...(loja ? [loja] : [])];
  return [...new Set(todas)].slice(0, rede === "tiktok" ? 5 : 9).join(" ");
}

/* Legenda pensada para cada rede. No Instagram e no TikTok o endereço
   escrito na legenda não vira toque, então a legenda leva a pessoa ao
   link da bio, e o link rastreado vai na figurinha do Stories. */
function nomeCurto(o) {
  const n = String(o.nome || "").trim();
  if (n.length <= 38) return n;
  const corte = n.slice(0, 38);
  const esp = corte.lastIndexOf(" ");
  return corte.slice(0, esp > 18 ? esp : 38);
}
function linhaPreco(o) {
  return temDescontoVerificavel(o)
    ? `💰 De ${precoBonito(o.preco_ref)} por ${precoBonito(o.preco)} (−${descontoPct(o)}%)`
    : `💰 ${precoBonito(o.preco)} na ${LOJAS[o.loja] ? LOJAS[o.loja].nome : "loja"}`;
}
function legendaInstagram(o) {
  const det = detalhesTexto(o, 3);
  return [
    o.problema ? o.problema : "Achadinho do dia: " + o.nome,
    "",
    "✨ " + o.nome,
    o.beneficio ? "👉 " + o.beneficio : null,
    det.length ? "📌 " + det.join(" · ") : null,
    linhaPreco(o),
    o.cupom ? `🎟️ Cupom: ${o.cupom}` : null,
    "",
    `🔗 Link na bio → procure por "${nomeCurto(o)}"`,
    "📌 Salve este post para achar depois",
    "",
    AVISO_AFILIADA + " " + hashtags(o, "instagram"),
  ].filter((l) => l !== null).join("\n");
}
function legendaTiktok(o) {
  return [
    (o.problema || o.nome) + (o.beneficio ? " — " + o.beneficio : ""),
    linhaPreco(o) + (o.cupom ? ` · cupom ${o.cupom}` : ""),
    `🔗 Link na bio: procure por "${nomeCurto(o)}"`,
    AVISO_AFILIADA + " " + hashtags(o, "tiktok"),
  ].join("\n");
}

function pecaInstagram(o) {
  const r = roteiroTikTok(o);
  const legenda = [
    o.problema || o.nome,
    o.beneficio || "",
    detalhesTexto(o, 3).join(" · "),
    temDescontoVerificavel(o) ? `De ${precoBonito(o.preco_ref)} por ${precoBonito(o.preco)}` : `Preço conferido: ${precoBonito(o.preco)}`,
    "",
    `Procure por "${o.nome}" no link da bio.`,
    "",
    AVISO_AFILIADA + " " + hashtags(o, "instagram"),
  ].filter(Boolean).join("\n");
  return {
    reels: { roteiro: r.legendas, cenas: r.cenas, legenda },
    stories: [
      `Quadro 1: ${o.problema || o.nome}`,
      `Quadro 2: produto em uso — ${o.beneficio || "mostre funcionando"}`,
      `Quadro 3: preço ${precoBonito(o.preco)} + "arrasta" ou figurinha de link`,
      `Quadro 4: "procure por ${o.nome} no link da bio" + #publi`,
    ],
    carrossel: [
      `Capa: ${o.problema || o.nome}`,
      `Foto 2: produto inteiro`,
      ...detalhesTexto(o, 3).map((d, i) => `Foto ${3 + i}: ${d}`),
      `Último: preço ${precoBonito(o.preco)} e como achar na vitrine`,
    ],
    legenda,
  };
}

function montarCampanha(e, oferta, canais, origem) {
  const c = {
    id: novoId(),
    oferta_id: oferta.id,
    nome: oferta.nome,
    canais: canais.slice(),
    status: "rascunho",
    criado_em: agora(),
    pecas: {
      telegram: { texto: pecaTelegram(oferta, origem, e.config) },
      whatsapp: { texto: pecaPadrao(oferta, origem, "whatsapp", e.config), lista: pecaWhatsapp(oferta) },
      vitrine: { texto: pecaVitrine(oferta) },
      tiktok: { ...roteiroTikTok(oferta), legenda: legendaTiktok(oferta), link: linkComCampanha(oferta, "tiktok", e.config) },
      instagram: { ...pecaInstagram(oferta), legenda: legendaInstagram(oferta), link: linkComCampanha(oferta, "instagram", e.config) },
    },
    agenda: [],
    resultados: {},
    pendencias: ofertaPendencias(oferta, e),
  };
  return c;
}

/* =======================================================================
   ROBÔ 4 — PUBLICAÇÃO
   Fila com horário de Guiratinga, limite por canal, conferência antes do
   envio e resultado registrado canal por canal.
   ======================================================================= */

const CANAIS_AUTOMATICOS = ["telegram", "vitrine"];      // o Garimpo publica sozinho
const CANAIS_MANUAIS = ["instagram", "tiktok", "whatsapp"]; // entregam a peça pronta para você

function publicadosHoje(e, canal) {
  const hoje = dataLocalISO();
  let n = 0;
  for (const c of e.campanhas) {
    const r = c.resultados && c.resultados[canal];
    if (r && r.status === "publicado" && dataLocalISO(r.em) === hoje) n++;
  }
  return n;
}

/* a próxima janela do canal: amanhã, no primeiro horário configurado */
function proximaJanela(e, canal) {
  const hs = (((e.config.canais || {})[canal] || {}).horarios || []).slice().sort();
  const amanha = dataLocalISO(agora() + 86400000);
  const alvo = localParaEpoch(amanha + "T" + (hs[0] || "12:00"));
  return alvo > agora() ? alvo : agora() + 6 * 3600000;
}

function agendar(e, campanhaId, canal, quando) {
  /* o supervisor evita duplicata: um item por campanha e canal */
  const existe = e.fila.find((f) => f.campanha_id === campanhaId && f.canal === canal &&
    (f.status === "espera" || f.status === "revisar"));
  if (existe) {
    existe.quando = quando;
    existe.status = "espera";       // corrigiu a oferta? a peça volta para a fila
    existe.erro = "";
    existe.adiado_por = "";
    existe.tentativas = 0;
    return existe;
  }
  const item = { id: novoId(), campanha_id: campanhaId, canal, quando, tentativas: 0, status: "espera", criado_em: agora() };
  e.fila.push(item);
  return item;
}

/* Eleição entre execuções simultâneas. O KV não tem "escreva só se ninguém
   escreveu", então cada execução grava o próprio bilhete e relê: se duas
   gravaram no mesmo instante, só uma relê o bilhete dela e segue. A outra
   desiste, e o cron pega o item na próxima passada. Atrasar é aceitável;
   publicar duas vezes no canal não é. */
async function pegarTravaFila(env) {
  const t0 = Date.now();
  let atual = null;
  try { atual = JSON.parse((await env.DB.get("fila_trava")) || "null"); } catch {}
  if (atual && atual.ate > t0) return null;
  const bilhete = novoId() + t0.toString(36);
  await env.DB.put("fila_trava", JSON.stringify({ bilhete, ate: t0 + 120000 }));
  let dono = null;
  try { dono = JSON.parse((await env.DB.get("fila_trava")) || "null"); } catch {}
  return dono && dono.bilhete === bilhete ? bilhete : null;
}

async function soltarTravaFila(env, bilhete) {
  try {
    const d = JSON.parse((await env.DB.get("fila_trava")) || "null");
    if (d && d.bilhete === bilhete) await env.DB.put("fila_trava", JSON.stringify({ bilhete: "", ate: 0 }));
  } catch {}
}

async function processarFila(env) {
  const e = await ler(env);
  if (e._sem_kv) return { feito: 0, motivo: "KV não ligado" };
  if (e.config.pausa_total) return { feito: 0, motivo: "pausa total ligada" };

  /* "enviando" é a reserva de um item: outra execução simultânea não pega ele.
     Passados 5 minutos, assume-se que aquela execução morreu no meio e o item volta. */
  const ABANDONADO = 5 * 60000;
  const pendentes = e.fila.filter((f) =>
    f.quando <= agora() &&
    (f.status === "espera" ||
     (f.status === "enviando" && agora() - (f.enviando_em || 0) > ABANDONADO)));
  if (!pendentes.length) return { feito: 0 };

  const bilhete = await pegarTravaFila(env);
  if (!bilhete) return { feito: 0, motivo: "outra execução já está publicando" };

  try {
    return await publicarPendentes(env, e, pendentes);
  } finally {
    await soltarTravaFila(env, bilhete);
  }
}

async function publicarPendentes(env, e, pendentes) {
  let feito = 0, mudou = false;
  for (const item of pendentes) {
    const c = e.campanhas.find((x) => x.id === item.campanha_id);
    const o = c ? e.ofertas.find((x) => x.id === c.oferta_id) : null;
    if (!c || !o) { item.status = "erro"; item.erro = "campanha ou oferta apagada"; mudou = true; continue; }

    if (c.status === "descartada") { item.status = "cancelado"; mudou = true; continue; }
    if (c.status !== "aprovada" && e.config.modo === "aprovar" && !canalEmAutopiloto(e, item.canal, o.categoria)) {
      continue; /* espera a sua aprovação */
    }

    /* conferência antes do envio */
    const pend = ofertaPendencias(o, e);
    if (pend.length) {
      item.status = "revisar";
      item.erro = "pausado para revisão: " + pend.join("; ");
      registrar(e, "revisao", `${o.nome} (${item.canal}) pausado: ${pend.join("; ")}`);
      mudou = true;
      continue;
    }
    const canalCfg = e.config.canais[item.canal] || {};
    if (!canalCfg.ativo) { item.status = "revisar"; item.erro = "canal desligado"; mudou = true; continue; }
    const limite = canalCfg.limite_dia || 99;
    if (publicadosHoje(e, item.canal) >= limite) {
      /* o limite é por dia, então a próxima chance é amanhã, no horário do canal */
      item.quando = proximaJanela(e, item.canal);
      item.adiado_por = "limite";
      item.erro = `o ${nomeCanal(item.canal)} já usou os ${limite} posts de hoje; remarcado para ${carimbo(item.quando)}`;
      registrar(e, "limite", `Limite diário do ${item.canal} (${limite}) atingido; ${o.nome} remarcado para ${carimbo(item.quando)}.`);
      mudou = true;
      continue;
    }
    /* já publicado neste canal? não repete */
    if (c.resultados[item.canal] && c.resultados[item.canal].status === "publicado") {
      item.status = "feito"; mudou = true; continue;
    }

    /* reserva antes de enviar, para duas execuções não publicarem a mesma peça */
    item.status = "enviando";
    item.enviando_em = agora();
    await gravar(env, e);

    const r = await publicarCanal(env, e, c, o, item.canal);
    c.resultados[item.canal] = r;
    if (r.status === "publicado" || r.status === "aguardando_voce") {
      item.status = "feito";
      if (r.status === "publicado") feito++;
    } else {
      item.tentativas++;
      item.status = item.tentativas >= 3 ? "erro" : "espera";
      if (item.status === "espera") item.quando = agora() + 15 * 60000 * item.tentativas;
    }
    item.enviando_em = 0;
    mudou = true;
  }

  /* a campanha fica publicada quando todos os canais automáticos saíram */
  for (const c of e.campanhas) {
    if (c.status === "aprovada") {
      const auto = c.canais.filter((x) => CANAIS_AUTOMATICOS.includes(x));
      if (auto.length && auto.every((x) => c.resultados[x] && c.resultados[x].status === "publicado")) {
        c.status = "publicada"; mudou = true;
      }
    }
  }
  e.fila = e.fila.filter((f) => !(f.status === "feito" && f.quando < agora() - 7 * 86400000));
  if (mudou) await gravar(env, e);
  return { feito };
}

function canalEmAutopiloto(e, canal, categoria) {
  const c = e.config.canais[canal];
  if (!c || !c.autopiloto) return false;
  if (!c.categorias || !c.categorias.length) return true;
  return c.categorias.includes(categoria);
}

async function publicarCanal(env, e, campanha, oferta, canal) {
  const origem = e.config.origem || "https://garimpo.diegoperes777.workers.dev";
  /* o que sai nas redes leva o link de afiliado direto da loja; com o
     Sub_id ligado nos Ajustes, ele carrega o nome do canal */
  const url = linkComCampanha(oferta, canal, e.config);

  if (canal === "vitrine") {
    oferta.status = "ativa";
    oferta.na_vitrine = true;
    registrar(e, "publicado", `${oferta.nome} publicado na vitrine`);
    return { status: "publicado", em: agora() };
  }

  if (canal === "telegram") {
    const legenda = semAvisoAntigo(campanha.pecas.telegram.texto);
    const botao = { inline_keyboard: [[{ text: "Ver a oferta na loja", url }]] };
    let r;
    const foto = oferta.foto_file_id || oferta.imagem;
    if (foto) {
      r = await tg(env, "sendPhoto", { chat_id: CANAL, photo: foto, caption: legenda, parse_mode: "Markdown", reply_markup: botao });
    }
    if (!r || !r.ok) {
      r = await tg(env, "sendMessage", { chat_id: CANAL, text: legenda, parse_mode: "Markdown", reply_markup: botao, disable_web_page_preview: false });
    }
    if (r && r.ok) {
      registrar(e, "publicado", `${oferta.nome} publicado no Telegram`, { msg_id: r.result && r.result.message_id });
      return { status: "publicado", em: agora(), msg_id: r.result && r.result.message_id };
    }
    return { status: "falhou", em: agora(), erro: (r && r.description) || "falha no envio" };
  }

  /* Instagram, TikTok e WhatsApp: a peça fica pronta e a postagem é sua.
     Na hora marcada o robô chama você no Telegram com a foto, a legenda
     pronta para copiar e o botão que abre o app direto na campanha. */
  const avisado = await avisarHoraDePostar(env, e, campanha, oferta, canal, url);
  registrar(e, "manual", `${oferta.nome}: peça de ${nomeCanal(canal)} pronta${avisado ? ", avisei você no Telegram" : ", aguardando você concluir"}`);
  return { status: "aguardando_voce", em: agora(), link: url, avisado };
}

async function avisarHoraDePostar(env, e, campanha, oferta, canal, url) {
  if (!seg(env).token) return false;
  const origem = e.config.origem || "https://garimpo.diegoperes777.workers.dev";
  const p = pecasAtuais(campanha.pecas);
  const legenda = canal === "whatsapp" ? (p.whatsapp || {}).texto : ((p[canal] || {}).legenda || "");
  const dica = {
    instagram: "Abra o app, toque em Postar no Stories ou no Feed: a arte sai pronta e a legenda já vai copiada. No Stories, cole o link na figurinha.",
    tiktok: "Abra o app e toque em Postar foto: a arte vertical sai pronta e a legenda já vai copiada. Se for gravar vídeo, o roteiro está na campanha.",
    whatsapp: "Abra o app e toque em Postar: o WhatsApp abre com o texto pronto.",
  }[canal] || "";
  /* sem botão para o link rastreado: um toque seu nele contaria como clique do público */
  const botoes = { inline_keyboard: [[{ text: "📲 Abrir no app", url: `${origem}/app#campanhas` }]] };
  const titulo = `⏰ Hora de postar no ${nomeCanal(canal)}\n\n${oferta.nome}\n${precoBonito(oferta.preco)}\n\n${dica}`;
  let r = null;
  const foto = oferta.foto_file_id || oferta.imagem;
  if (foto) r = await tg(env, "sendPhoto", { chat_id: seg(env).admin, photo: foto, caption: titulo.slice(0, 1000), reply_markup: botoes });
  if (!r || !r.ok) r = await tg(env, "sendMessage", { chat_id: seg(env).admin, text: titulo, reply_markup: botoes });
  /* a legenda vai sozinha numa mensagem, para segurar e copiar inteira */
  if (r && r.ok && legenda) await tg(env, "sendMessage", { chat_id: seg(env).admin, text: legenda.slice(0, 4000), disable_web_page_preview: true });
  return !!(r && r.ok);
}

/* =======================================================================
   ROBÔ 6 — RESULTADOS: cliques por canal e comissões do CSV oficial
   ======================================================================= */

async function handleClique(pathname, url, env, ctx) {
  const id = pathname.slice(4).split("?")[0];
  const canal = url.searchParams.get("c") || "direto";
  let destino = "";
  try {
    const e = await ler(env);
    const o = e.ofertas.find((x) => x.id === id);
    if (o) {
      destino = linkComCampanha(o, canal, e.config);
      if (ctx && ctx.waitUntil) ctx.waitUntil(contarClique(env, id, canal));
    }
  } catch {}
  if (!destino) return html("<p>Oferta não encontrada. <a href='/'>Ver a vitrine</a></p>", 404);
  return new Response(null, { status: 302, headers: { location: destino, "cache-control": "no-store" } });
}

async function contarClique(env, id, canal) {
  if (!env.DB) return;
  try {
    const atual = JSON.parse((await env.DB.get("cliques")) || "{}");
    const k = id + "|" + canal;
    atual[k] = (atual[k] || 0) + 1;
    const hoje = "dia|" + dataLocalISO() + "|" + canal;
    atual[hoje] = (atual[hoje] || 0) + 1;
    /* teto de gravações do dia: o redirecionamento continua funcionando,
       só a contagem para, para o plano grátis nunca virar cobrança */
    const chaveEsc = "escritas|" + dataLocalISO();
    const feitas = (atual[chaveEsc] || 0) + 1;
    if (feitas > 700) return;
    atual[chaveEsc] = feitas;
    await env.DB.put("cliques", JSON.stringify(atual));
  } catch {}
}

function statusComissao(txt) {
  const t = String(txt || "").toLowerCase();
  if (/pag|paid|liberad/.test(t)) return "paga";
  if (/aprov|conclu|complet|entreg/.test(t)) return "aprovada";
  if (/cancel|devolv|estorn|invalid/.test(t)) return "cancelada";
  return "estimada";
}

function lerCSV(texto) {
  const linhas = String(texto).replace(/\r/g, "").split("\n").filter((l) => l.trim());
  if (!linhas.length) return { cabecalho: [], linhas: [] };
  const sep = (linhas[0].match(/;/g) || []).length > (linhas[0].match(/,/g) || []).length ? ";" : ",";
  const parse = (l) => {
    const out = []; let atual = "", dentro = false;
    for (let i = 0; i < l.length; i++) {
      const ch = l[i];
      if (ch === '"') { if (dentro && l[i + 1] === '"') { atual += '"'; i++; } else dentro = !dentro; }
      else if (ch === sep && !dentro) { out.push(atual); atual = ""; }
      else atual += ch;
    }
    out.push(atual);
    return out.map((x) => x.trim());
  };
  const cabecalho = parse(linhas[0]).map((h) => h.toLowerCase());
  return { cabecalho, linhas: linhas.slice(1).map(parse) };
}

function acharColuna(cab, chaves) {
  for (let i = 0; i < cab.length; i++) {
    if (chaves.some((k) => cab[i].includes(k))) return i;
  }
  return -1;
}

function importarComissoes(e, texto, loja) {
  const { cabecalho, linhas } = lerCSV(texto);
  if (!cabecalho.length) return { lidos: 0, novos: 0, repetidos: 0, aviso: "CSV vazio." };
  const iPedido = acharColuna(cabecalho, ["pedido", "order", "id do pedido", "order id"]);
  const iStatus = acharColuna(cabecalho, ["status", "situa"]);
  const iComissao = acharColuna(cabecalho, ["comiss", "commission", "ganho", "receita"]);
  const iData = acharColuna(cabecalho, ["data", "date", "criado"]);
  const iProduto = acharColuna(cabecalho, ["nome do item", "nome do produto", "produto", "item name", "nome"]);
  const iItem = acharColuna(cabecalho, ["id do item", "item id", "itemid", "id do produto"]);
  /* a Shopee devolve as Sub_ids que foram no link: é por elas que dá
     para saber qual canal e qual oferta trouxe cada venda */
  const iSubs = cabecalho.map((c, i) => (/sub.?id/i.test(c) ? i : -1)).filter((i) => i >= 0);
  if (iPedido < 0) {
    return { lidos: linhas.length, novos: 0, repetidos: 0, aviso: "Não achei a coluna do número do pedido. Importe o relatório oficial sem alterar o cabeçalho." };
  }
  let novos = 0, repetidos = 0;
  const vistos = new Set(e.pedidos.map((p) => p.chave));
  for (const l of linhas) {
    const idPedido = l[iPedido];
    if (!idPedido) continue;
    const chave = (loja || "loja") + "|" + idPedido;
    if (vistos.has(chave)) { repetidos++; continue; }   // nunca conta o mesmo pedido duas vezes
    vistos.add(chave);
    novos++;
    e.pedidos.push({
      chave, loja: loja || "", pedido: idPedido,
      produto: iProduto >= 0 ? l[iProduto] : "",
      data: iData >= 0 ? l[iData] : "",
      comissao: iComissao >= 0 ? precoNumero(l[iComissao]) : 0,
      item_id: iItem >= 0 ? String(l[iItem] || "").trim() : "",
      sub_id: iSubs.map((i) => l[i]).filter(Boolean).join(" "),
      status: statusComissao(iStatus >= 0 ? l[iStatus] : ""),
      importado_em: agora(),
    });
  }
  registrar(e, "csv", `CSV de ${loja || "loja"}: ${novos} novos, ${repetidos} repetidos ignorados.`);
  return { lidos: linhas.length, novos, repetidos, aviso: "" };
}

/* de qual canal veio a venda: o Sub_id que o app põe no link é "garimpo-<canal>" */
/* onde cada oferta já saiu (fora a vitrine) e quando: é o que separa
   "pronta" de "publicada" na tela de Ofertas */
function divulgacaoPorOferta(e) {
  const m = {};
  for (const c of e.campanhas) {
    for (const [canal, r] of Object.entries(c.resultados || {})) {
      if (canal === "vitrine" || !r || r.status !== "publicado") continue;
      const d = m[c.oferta_id] || (m[c.oferta_id] = { canais: {}, ultima: 0 });
      d.canais[canal] = Math.max(d.canais[canal] || 0, r.em || 0);
      d.ultima = Math.max(d.ultima, r.em || 0);
    }
  }
  return m;
}
function canalDoPedido(p) {
  const m = String(p.sub_id || "").match(/garimpo-([a-z]+)/i);
  return m ? m[1].toLowerCase() : "";
}
/* liga cada pedido do relatório a uma oferta: pelo id do item da Shopee
   ou, sem ele, pelo começo do nome */
function ofertaDoPedido(e, p, cache) {
  const chave = (p.item_id || "") + "|" + (p.produto || "");
  if (cache && chave in cache) return cache[chave];
  let achada = null;
  if (p.item_id) achada = e.ofertas.find((o) => (o.detalhes || {}).item_id === p.item_id || String(o.link || "").includes(p.item_id)) || null;
  if (!achada && p.produto) {
    const alvo = semAcento(String(p.produto)).toLowerCase().slice(0, 28);
    if (alvo.length >= 10) achada = e.ofertas.find((o) => semAcento(o.nome || "").toLowerCase().slice(0, 28) === alvo ||
      semAcento(String(p.produto)).toLowerCase().includes(semAcento(o.nome || "").toLowerCase().slice(0, 24))) || null;
  }
  if (cache) cache[chave] = achada;
  return achada;
}
function analiseGanhos(e, dias) {
  const limite = agora() - dias * 86400000;
  const porOferta = {}, porCanal = {}, porProduto = {};
  let total = 0;
  const cache = {};
  for (const p of e.pedidos) {
    if (p.status === "cancelada" || p.importado_em < limite) continue;
    total += p.comissao;
    const o = ofertaDoPedido(e, p, cache);
    if (o) porOferta[o.id] = (porOferta[o.id] || 0) + p.comissao;
    const nome = o ? o.nome : (p.produto || "sem nome no relatório");
    porProduto[nome] = porProduto[nome] || { nome, valor: 0, pedidos: 0, id: o ? o.id : "" };
    porProduto[nome].valor += p.comissao;
    porProduto[nome].pedidos++;
    const c = canalDoPedido(p);
    if (c) porCanal[c] = (porCanal[c] || 0) + p.comissao;
  }
  let cliques = 0;
  const desde = dataLocalISO(limite);
  for (const [k, v] of Object.entries(e.cliques || {})) {
    if (k.startsWith("dia|") && k.split("|")[1] >= desde) cliques += v;
  }
  return {
    total, cliques,
    valor_clique: cliques ? total / cliques : 0,
    por_oferta: porOferta,
    por_canal: porCanal,
    produtos: Object.values(porProduto).sort((a, b) => b.valor - a.valor).slice(0, 8),
  };
}

function resumoComissoes(e, dias) {
  const limite = dias ? agora() - dias * 86400000 : 0;
  const r = { estimada: 0, aprovada: 0, paga: 0, cancelada: 0, pedidos: 0, por_loja: {} };
  for (const p of e.pedidos) {
    if (limite && p.importado_em < limite) continue;
    r.pedidos++;
    r[p.status] = (r[p.status] || 0) + p.comissao;
    r.por_loja[p.loja] = r.por_loja[p.loja] || { estimada: 0, aprovada: 0, paga: 0, cancelada: 0 };
    r.por_loja[p.loja][p.status] += p.comissao;
  }
  return r;
}

function cliquesPorCanal(e) {
  const r = {};
  for (const [k, v] of Object.entries(e.cliques || {})) {
    if (k.startsWith("dia|") || k.startsWith("escritas|")) continue;
    const canal = k.split("|")[1] || "direto";
    r[canal] = (r[canal] || 0) + v;
  }
  return r;
}
function cliquesPorCategoria(e) {
  const r = {};
  for (const [k, v] of Object.entries(e.cliques || {})) {
    if (k.startsWith("dia|") || k.startsWith("escritas|")) continue;
    const o = e.ofertas.find((x) => x.id === k.split("|")[0]);
    const cat = (o && o.categoria) || "sem categoria";
    r[cat] = (r[cat] || 0) + v;
  }
  return r;
}
/* os últimos dias, para o gráfico do painel */
function cliquesPorDia(e, dias) {
  const soma = {};
  for (const [k, v] of Object.entries(e.cliques || {})) {
    if (!k.startsWith("dia|")) continue;
    const dia = k.split("|")[1];
    if (!dia) continue;
    soma[dia] = (soma[dia] || 0) + v;
  }
  const saida = [];
  for (let i = dias - 1; i >= 0; i--) {
    const d = dataLocalISO(agora() - i * 86400000);
    saida.push({ dia: d, n: soma[d] || 0 });
  }
  return saida;
}

/* uma passada só pelos cliques: o plano grátis dá 10 ms de CPU */
function cliquesPorOferta(e) {
  if (e._cpo) return e._cpo;
  const m = {};
  for (const [k, v] of Object.entries(e.cliques || {})) {
    if (k.startsWith("dia|") || k.startsWith("escritas|")) continue;
    const id = k.split("|")[0];
    m[id] = (m[id] || 0) + v;
  }
  Object.defineProperty(e, "_cpo", { value: m, enumerable: false, configurable: true });
  return m;
}
function cliquesDaOferta(e, id) {
  return cliquesPorOferta(e)[id] || 0;
}
function _cliquesDaOfertaAntigo(e, id) {
  let n = 0;
  for (const [k, v] of Object.entries(e.cliques || {})) {
    if (!k.startsWith("dia|") && !k.startsWith("escritas|") && k.split("|")[0] === id) n += v;
  }
  return n;
}

/* =======================================================================
   ROBÔ 7 — SUPERVISOR: o que precisa de você, avisos e resumo diário
   ======================================================================= */

function precisaDeMim(e) {
  const t = [];
  for (const o of e.ofertas) {
    if (o.status === "pausada") continue;
    if (o.link && !o.link_confirmado) {
      t.push({ acao: "Confirmar link da " + (LOJAS[o.loja] ? LOJAS[o.loja].nome : "loja"), alvo: o.nome, tela: "produtos", id: o.id });
    } else if (!o.link) {
      t.push({ acao: "Inserir link de afiliado", alvo: o.nome, tela: "produtos", id: o.id });
    }
    if (o.preco_novo && o.status === "ativa") {
      t.push({ acao: "Conferir preço novo (" + precoBonito(o.preco) + " → " + precoBonito(o.preco_novo) + ")", alvo: o.nome, tela: "ofertas", id: o.id });
    }
    if (o.validade && o.validade < agora() && o.status === "ativa") {
      t.push({ acao: "Conferir preço (validade vencida)", alvo: o.nome, tela: "produtos", id: o.id });
    }
  }
  for (const c of e.campanhas) {
    if (c.status === "rascunho") {
      t.push({ acao: "Aprovar campanha", alvo: c.nome, tela: "campanhas", id: c.id });
    }
    for (const canal of CANAIS_MANUAIS) {
      const r = c.resultados && c.resultados[canal];
      if (r && r.status === "aguardando_voce") {
        t.push({ acao: "Concluir publicação no " + nomeCanal(canal), alvo: c.nome, tela: "campanhas", id: c.id });
      }
    }
  }
  for (const f of e.fila) {
    if (f.status === "revisar") {
      const c = e.campanhas.find((x) => x.id === f.campanha_id);
      t.push({ acao: "Revisar peça pausada", alvo: (c ? c.nome : "campanha") + " — " + (f.erro || ""), tela: "calendario", id: f.id });
    }
  }
  return t;
}

function nomeCanal(c) {
  return { telegram: "Telegram", instagram: "Instagram", tiktok: "TikTok", whatsapp: "WhatsApp", vitrine: "Vitrine" }[c] || c;
}

async function rotinaSupervisor(env) {
  const e = await ler(env);
  if (e._sem_kv) return;
  let mudou = false;

  /* uma garimpada por dia, antes da hora de postar */
  const g = cfgGarimpo(e);
  const { appId: gAppId } = credShopee(env);
  if (g.ativo && gAppId && g.ultima_rodada !== dataLocalISO() && horaLocal() >= (g.hora || "08:00")) {
    try {
      const r = await rodarGarimpeiro(env, e, false);
      if (r && r.ok) return;   /* o garimpeiro já gravou o estado */
    } catch (erro) {
      registrar(e, "garimpada", "A garimpada do dia falhou: " + String((erro && erro.message) || erro));
      mudou = true;
    }
  }

  /* tira da vitrine o que venceu */
  for (const o of e.ofertas) {
    if (o.status === "ativa" && o.validade && o.validade < agora() - 86400000) {
      o.status = "vencida"; o.na_vitrine = false; mudou = true;
      registrar(e, "vencida", `${o.nome} saiu da vitrine por validade vencida.`);
    }
  }

  /* vigia de preço: uma vez por hora, poucas ofertas por vez, para não
     gastar gravação nem tempo do plano grátis */
  if (!e.config.ultima_vigia || agora() - e.config.ultima_vigia > 3600000) {
    e.config.ultima_vigia = agora();
    mudou = true;
    const candidatas = e.ofertas.filter((o) =>
      o.status === "ativa" && o.loja === "mercadolivre" && o.link &&
      (!o.preco_checado_em || agora() - o.preco_checado_em > 20 * 3600000)
    ).slice(0, 5);
    for (const o of candidatas) {
      o.preco_checado_em = agora();
      const achado = await conferirPreco(o.link);
      if (!achado) continue;
      const antes = precoNumero(o.preco), agora2 = precoNumero(achado);
      if (!antes || !agora2 || Math.abs(antes - agora2) < 0.01) { o.preco_novo = ""; continue; }
      o.preco_novo = achado;
      const caiu = agora2 < antes;
      registrar(e, "preco", `${o.nome}: ${caiu ? "caiu" : "subiu"} de ${precoBonito(o.preco)} para ${precoBonito(achado)}.`);
      await tg(env, "sendMessage", {
        chat_id: seg(env).admin,
        parse_mode: "Markdown",
        text: (caiu ? "📉 *Preço caiu*" : "📈 *Preço subiu*") + `\n\n${o.nome}\n` +
              `${precoBonito(o.preco)} → *${precoBonito(achado)}*\n\n` +
              (caiu ? "Boa hora para republicar." : "Confira antes de divulgar de novo — a peça ainda anuncia o preço antigo.") +
              `\n\nAbra o painel em Ofertas para aceitar o novo preço.`,
      });
    }
  }

  /* robô do lucro */
  const marcasAntes = e.config.ultima_reprise + "|" + e.config.ultima_selecao;
  try {
    await roboReprise(env, e, false);
    await roboSelecao(env, e, false);
    if (e.config.ultima_reprise + "|" + e.config.ultima_selecao !== marcasAntes) mudou = true;
  } catch (erro) {
    registrar(e, "lucro", "Robô do lucro falhou: " + String((erro && erro.message) || erro));
    mudou = true;
  }

  /* resumo diário no seu Telegram privado */
  const cfg = e.config.resumo_diario;
  if (cfg.ativo && horaLocal() >= (cfg.hora || "20:00") && e.config.ultimo_resumo !== dataLocalISO()) {
    e.config.ultimo_resumo = dataLocalISO();
    mudou = true;
    await enviarResumo(env, e);
  }
  if (mudou) await gravar(env, e);
}

/* =======================================================================
   ROBÔ DO LUCRO — mais vendas sem gastar nada
   1) Reprise: quem já deu clique ou comissão volta a ser divulgado depois
      de alguns dias (público novo chega todo dia no canal).
   2) Seleção do dia: um post no canal com os mais procurados, cada um
      com o seu link rastreado.
   ======================================================================= */

function canaisPadrao(e, o) {
  const lista = [];
  for (const [k, c] of Object.entries(e.config.canais || {})) {
    if (k === "vitrine" || !c || !c.ativo) continue;
    if ((c.categorias || []).length && o.categoria && !c.categorias.includes(o.categoria)) continue;
    lista.push(k);
  }
  return lista.length ? lista : ["telegram"];
}
function proximoHorarioHoje(e, canal) {
  const hs = (((e.config.canais || {})[canal] || {}).horarios || []).slice().sort();
  const agoraHH = horaLocal();
  const h = hs.find((x) => x > agoraHH);
  return h ? localParaEpoch(dataLocalISO() + "T" + h) : agora();
}
function campeasParaReprise(e, dias) {
  const ganhos = analiseGanhos(e, 60).por_oferta;
  const cliques = cliquesPorOferta(e);
  const ultimaTg = {}, emAndamento = new Set();
  for (const c of e.campanhas) {
    const t = c.resultados && c.resultados.telegram;
    if (t && t.status === "publicado") ultimaTg[c.oferta_id] = Math.max(ultimaTg[c.oferta_id] || 0, t.em || 0);
    if (c.status === "rascunho" || c.status === "aprovada") emAndamento.add(c.oferta_id);
  }
  const limite = agora() - dias * 86400000;
  return e.ofertas
    .filter((o) => o.status === "ativa" && o.link && !emAndamento.has(o.id) && (ultimaTg[o.id] || 0) < limite)
    .map((o) => ({ o, nota: (ganhos[o.id] || 0) * 20 + (cliques[o.id] || 0), ganho: ganhos[o.id] || 0, cliques: cliques[o.id] || 0 }))
    .filter((x) => x.nota > 0 && !ofertaPendencias(x.o, e).length)
    .sort((a, b) => b.nota - a.nota);
}
async function roboReprise(env, e, forcado) {
  const r = e.config.lucro.reprise;
  if (!forcado && (!r.ativo || e.config.pausa_total)) return { feitas: 0 };
  if (!forcado && (e.config.ultima_reprise === dataLocalISO() || horaLocal() < (r.hora || "10:00"))) return { feitas: 0 };
  e.config.ultima_reprise = dataLocalISO();
  const escolhidas = campeasParaReprise(e, Math.max(1, Number(r.dias) || 7)).slice(0, Math.max(1, Math.min(5, Number(r.por_dia) || 1)));
  const origem = e.config.origem || "https://garimpo.diegoperes777.workers.dev";
  for (const x of escolhidas) {
    const c = montarCampanha(e, x.o, canaisPadrao(e, x.o), origem);
    c.reprise = true;
    c.motivo = [x.cliques ? x.cliques + " cliques" : "", x.ganho ? "R$ " + x.ganho.toFixed(2).replace(".", ",") + " em comissão" : ""].filter(Boolean).join(" · ");
    e.campanhas.unshift(c);
    if (e.config.modo === "auto" || canalEmAutopiloto(e, "telegram", x.o.categoria)) {
      c.status = "aprovada";
      const quando = proximoHorarioHoje(e, "telegram");
      for (const canal of c.canais) agendar(e, c.id, canal, quando);
      registrar(e, "reprise", `Reprise de ${x.o.nome} (${c.motivo}) agendada para ${carimbo(quando)}.`);
    } else {
      registrar(e, "reprise", `Reprise de ${x.o.nome} (${c.motivo}) esperando sua aprovação.`);
      await mandarPreviaTelegram(env, e, c, x.o, `🔁 *Reprise de campeã* (${c.motivo})\nJá vendeu ou chamou atenção: vale divulgar de novo.`);
    }
  }
  return { feitas: escolhidas.length };
}
function selecaoDoDia(e, qtd) {
  const cliques = cliquesPorOferta(e);
  return ofertasVisiveis(e)
    .filter((o) => !ofertaPendencias(o, e).length)
    .sort((a, b) => (cliques[b.id] || 0) - (cliques[a.id] || 0) || (b.destaque ? 1 : 0) - (a.destaque ? 1 : 0) || b.criado_em - a.criado_em)
    .slice(0, qtd);
}
function textoSelecao(e, lista, origem) {
  const l = ["🔥 Os mais procurados de hoje no Garimpo", ""];
  lista.forEach((o, i) => {
    l.push(`${i + 1}. ${o.nome}`);
    l.push(temDescontoVerificavel(o)
      ? `💰 De ${precoBonito(o.preco_ref)} por ${precoBonito(o.preco)} (−${descontoPct(o)}%)`
      : `💰 ${precoBonito(o.preco)}`);
    if (o.cupom) l.push(`🎟️ Cupom ${o.cupom}`);
    l.push(`👉 ${linkComCampanha(o, "telegram", e.config)}`);
    l.push("");
  });
  l.push(AVISO_AFILIADA);
  return l.join("\n");
}
async function roboSelecao(env, e, forcado) {
  const s = e.config.lucro.selecao;
  if (!forcado && (!s.ativo || e.config.pausa_total)) return { ok: false };
  if (!forcado && (e.config.ultima_selecao === dataLocalISO() || horaLocal() < (s.hora || "19:00"))) return { ok: false };
  if (!seg(env).token) return { ok: false, erro: FALTA_TOKEN };
  e.config.ultima_selecao = dataLocalISO();
  const lista = selecaoDoDia(e, Math.max(3, Math.min(8, Number(s.qtd) || 5)));
  if (lista.length < 3) {
    registrar(e, "selecao", "Seleção do dia não saiu: precisa de pelo menos 3 ofertas prontas no ar.");
    return { ok: false, erro: "precisa de pelo menos 3 ofertas prontas no ar" };
  }
  const origem = e.config.origem || "https://garimpo.diegoperes777.workers.dev";
  const r = await tg(env, "sendMessage", {
    chat_id: CANAL, text: textoSelecao(e, lista, origem), disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[{ text: "🛍️ Ver todos na vitrine", url: origem + "/?de=telegram" }]] },
  });
  if (r && r.ok) {
    registrar(e, "selecao", `Seleção do dia publicada no Telegram com ${lista.length} ofertas.`);
    return { ok: true, n: lista.length };
  }
  registrar(e, "selecao", "Seleção do dia falhou: " + ((r && r.description) || "sem resposta"));
  return { ok: false, erro: (r && r.description) || "sem resposta" };
}

/* =======================================================================
   LISTA GARIMPO — rede de divulgação entre canais e grupos
   Quem quer divulgar o próprio canal coloca o bot como administrador.
   Nos horários combinados o bot publica, em cada participante, uma lista
   com os outros (o @ogarimpobr sempre em primeiro). Tudo de graça: roda
   no plano grátis da Cloudflare e na API do Telegram.
   ======================================================================= */

const CHAVE_REDE = "rede";
const CATS_REDE = [
  ["achadinhos", "🛍️", "Achadinhos e ofertas"],
  ["cristao", "🙏", "Cristão e fé"],
  ["entretenimento", "🎬", "Entretenimento"],
  ["noticias", "📰", "Notícias"],
  ["educacao", "📚", "Educação e cursos"],
  ["outros", "✨", "Outros"],
];
const PERMS_REDE = "post_messages+edit_messages+delete_messages+invite_users";
/* por rodada do cron: cada canal gasta até 3 chamadas e o plano grátis
   permite 50 por execução, junto com o resto do robô */
const REDE_POR_PASSADA = 8;

function redeVazia() {
  return {
    chats: {},
    config: { ativo: true, horarios: ["10:00", "20:00"], apagar_horas: 6, por_lista: 12, no_meu_canal: false, minimo_membros: 0 },
    rodada: "", fila: [], bot: "", webhook_v: 0, meu: {}, listas: 0,
  };
}
async function lerRede(env) {
  const base = redeVazia();
  if (!env.DB) return base;
  try {
    const r = JSON.parse((await env.DB.get(CHAVE_REDE)) || "null");
    if (r) return { ...base, ...r, config: { ...base.config, ...(r.config || {}) }, chats: r.chats || {}, fila: r.fila || [], meu: r.meu || {} };
  } catch {}
  return base;
}
async function gravarRede(env, r) {
  if (!env.DB) return;
  try { await env.DB.put(CHAVE_REDE, JSON.stringify(r)); } catch {}
}
async function nomeDoBot(env, r) {
  if (r.bot) return r.bot;
  const m = await tg(env, "getMe", {});
  if (m && m.ok && m.result) r.bot = m.result.username || "";
  return r.bot;
}
function linkBot(r, sufixo) { return r.bot ? `https://t.me/${r.bot}${sufixo || ""}` : ""; }
function catRede(slug) { return CATS_REDE.find((c) => c[0] === slug) || null; }
function embaralhar(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function textoRegras(r) {
  const hs = (r.config.horarios || []).join(" e ") || "nos horários combinados";
  return [
    "🚀 Lista Garimpo — divulgue seu canal ou grupo de graça",
    "",
    "Como funciona:",
    "1️⃣ Me adicione como administrador no seu canal ou grupo, com permissão para publicar, apagar mensagens e convidar usuários (os botões abaixo já pedem isso).",
    "2️⃣ Pronto! Seu canal entra na lista e aparece nos outros canais e grupos parceiros.",
    `3️⃣ Em troca, eu publico a lista no seu canal às ${hs}` + (r.config.apagar_horas ? ` e apago ${r.config.apagar_horas}h depois.` : "."),
    "",
    "Para sair, é só me remover de administrador.",
    "",
    "🛍️ Também tenho achadinhos: mande OFERTAS ou o nome de um produto.",
  ].join("\n");
}
async function menuRede(env, chatId) {
  const r = await lerRede(env);
  const tinha = r.bot;
  await nomeDoBot(env, r);
  if (!tinha && r.bot) await gravarRede(env, r);
  const botoes = [];
  if (r.bot) {
    botoes.push([{ text: "➕ Adicionar ao meu canal", url: linkBot(r, "?startchannel=true&admin=" + PERMS_REDE) }]);
    botoes.push([{ text: "➕ Adicionar ao meu grupo", url: linkBot(r, "?startgroup=true&admin=" + PERMS_REDE) }]);
  }
  botoes.push([{ text: "📋 Meus canais na lista", callback_data: "rm" }]);
  botoes.push([{ text: "🛍️ Ver os achadinhos do Garimpo", url: "https://t.me/" + CANAL.replace("@", "") }]);
  return tg(env, "sendMessage", { chat_id: chatId, text: textoRegras(r), reply_markup: { inline_keyboard: botoes }, disable_web_page_preview: true });
}

/* o bot foi adicionado, promovido, rebaixado ou removido de um chat */
async function redeMudouMembro(env, up) {
  const chat = up.chat || {}, novo = up.new_chat_member || {}, quem = up.from || {};
  if (!["channel", "supergroup", "group"].includes(chat.type)) return;
  const id = String(chat.id);
  const r = await lerRede(env);
  const { admin } = seg(env);

  if (novo.status !== "administrator") {
    const c = r.chats[id];
    if (c && c.ativo) {
      c.ativo = false; c.saiu_em = agora(); c.problema = "o bot deixou de ser administrador";
      await gravarRede(env, r);
      if (c.dono_id) await tg(env, "sendMessage", { chat_id: c.dono_id, text: `O ${c.titulo} saiu da Lista Garimpo porque eu deixei de ser administrador lá. Para voltar, é só me adicionar de novo como administrador.` });
    } else if (novo.status === "member" && quem.id) {
      await tg(env, "sendMessage", { chat_id: String(quem.id), text: `Entrei no ${chat.title || "chat"}, mas como membro comum. Para participar da Lista Garimpo, me promova a administrador com permissão para publicar e convidar usuários.` });
    }
    return;
  }
  if (r.chats[id] && r.chats[id].bloqueado) return;

  const podePublicar = chat.type !== "channel" || novo.can_post_messages !== false;
  let link = chat.username ? "https://t.me/" + chat.username : "";
  if (!link) {
    const inv = await tg(env, "exportChatInviteLink", { chat_id: id });
    if (inv && inv.ok) link = inv.result;
  }
  const cnt = await tg(env, "getChatMemberCount", { chat_id: id });
  const antigo = r.chats[id] || {};
  const problema = !podePublicar ? "sem permissão para publicar" : (!link ? "sem link público nem permissão para convidar" : "");
  r.chats[id] = {
    ...antigo, id, titulo: chat.title || "Sem nome", tipo: chat.type, username: chat.username || "", link,
    membros: cnt && cnt.ok ? cnt.result : (antigo.membros || 0),
    dono_id: String(quem.id || antigo.dono_id || ""), dono_nome: quem.first_name || antigo.dono_nome || "",
    categoria: antigo.categoria || "", ativo: !problema, problema,
    entrou_em: antigo.entrou_em || agora(), erro: "",
  };
  await gravarRede(env, r);
  const c = r.chats[id];
  if (c.dono_id) {
    if (problema) {
      await tg(env, "sendMessage", { chat_id: c.dono_id, text: `Quase lá! O ${c.titulo} ainda não entrou na Lista Garimpo: ${problema}. Me dê essas permissões de administrador e ele entra sozinho.` });
    } else {
      await tg(env, "sendMessage", {
        chat_id: c.dono_id,
        text: `✅ ${c.titulo} entrou na Lista Garimpo!\n\nEle já aparece nas listas dos canais e grupos parceiros, e a lista é publicada aí às ${(r.config.horarios || []).join(" e ")}.\n\nDe que assunto é o seu canal? Assim ele aparece primeiro para quem gosta do tema:`,
        reply_markup: { inline_keyboard: CATS_REDE.map((k) => [{ text: k[1] + " " + k[2], callback_data: `rc:${id}:${k[0]}` }]) },
      });
    }
  }
  if (admin && String(quem.id) !== admin) {
    await tg(env, "sendMessage", { chat_id: admin, text: `🆕 ${problema ? "Tentou entrar" : "Entrou"} na Lista Garimpo: ${c.titulo} (${milhar(c.membros || 0)} membros)${problema ? " — " + problema : ""}` });
  }
}

function montarLista(r, alvoId) {
  const cfg = r.config, alvo = r.chats[alvoId] || {};
  const todos = Object.values(r.chats).filter((c) => c.ativo && !c.bloqueado && c.link && c.id !== alvoId && (c.membros || 0) >= (Number(cfg.minimo_membros) || 0));
  const mesma = embaralhar(todos.filter((c) => alvo.categoria && c.categoria === alvo.categoria));
  const outras = embaralhar(todos.filter((c) => !mesma.includes(c)));
  const escolhidos = [...mesma, ...outras].slice(0, Math.max(3, Math.min(20, Number(cfg.por_lista) || 12)));
  const botoes = [];
  if (alvoId !== CANAL) botoes.push([{ text: "🛍️ Garimpo · Achadinhos do dia", url: "https://t.me/" + CANAL.replace("@", "") }]);
  for (const c of escolhidos) {
    const k = catRede(c.categoria);
    const nome = c.titulo.length > 32 ? c.titulo.slice(0, 31) + "…" : c.titulo;
    botoes.push([{ text: `${k ? k[1] : "📢"} ${nome}${c.membros ? " · " + milhar(c.membros) : ""}`, url: c.link }]);
  }
  if (r.bot) botoes.push([{ text: "➕ Coloque seu canal nesta lista", url: linkBot(r, "?start=lista") }]);
  const texto = "🚀 LISTA GARIMPO\n\nCanais e grupos parceiros escolhidos para você. Toque para entrar 👇";
  return { texto, botoes, qtd: escolhidos.length };
}

async function enviarListaPara(env, r, id) {
  const meu = id === CANAL;
  const c = meu ? r.meu : r.chats[id];
  if (!c || (!meu && (!c.ativo || c.bloqueado))) return;
  if (c.ultima_msg) { await tg(env, "deleteMessage", { chat_id: id, message_id: c.ultima_msg }); c.ultima_msg = 0; }
  const l = montarLista(r, id);
  if (meu && !l.qtd) return;               // no seu canal só vale a pena com parceiros
  const res = await tg(env, "sendMessage", { chat_id: id, text: l.texto, reply_markup: { inline_keyboard: l.botoes }, disable_web_page_preview: true });
  if (res && res.ok) {
    c.ultima_msg = res.result.message_id; c.ultima_em = agora(); c.envios = (c.envios || 0) + 1; c.erro = "";
    r.listas = (r.listas || 0) + 1;
    if (!meu) {
      const cnt = await tg(env, "getChatMemberCount", { chat_id: id });
      if (cnt && cnt.ok) c.membros = cnt.result;
    }
    return;
  }
  c.erro = (res && res.description) || "falha no envio";
  if (!meu && /kicked|not found|rights|forbidden|administrator|deactivated|upgraded/i.test(c.erro)) {
    c.ativo = false; c.problema = c.erro;
    if (c.dono_id) await tg(env, "sendMessage", { chat_id: c.dono_id, text: `Não consegui publicar a Lista Garimpo no ${c.titulo} (${c.erro}). Ele saiu da lista até eu voltar a ter permissão de administrador.` });
  }
}

/* roda a cada 5 minutos junto com o resto do robô */
async function roboRede(env, origem) {
  if (!env.DB || !seg(env).token) return;
  const r = await lerRede(env);
  let mudou = false;
  /* o Telegram só avisa que o bot entrou num canal se o webhook pedir isso */
  if ((r.webhook_v || 0) < 2 && origem) {
    const w = await tg(env, "setWebhook", { url: origem + "/tg", allowed_updates: ["message", "callback_query", "my_chat_member"] });
    if (w && w.ok) { r.webhook_v = 2; mudou = true; }
  }
  /* a apresentação do bot ("O que este bot pode fazer?") e o menu de comandos */
  if ((r.perfil_v || 0) < 1) {
    await tg(env, "setMyDescription", { description:
      "🚀 Quer ganhar membros para seu canal ou grupo de forma 100% grátis e automática? Você está no lugar certo!\n\n" +
      "👥 Entre na Lista Garimpo: seu canal aparece nos canais parceiros e você descobre canais que combinam com você.\n\n" +
      "🛍️ E ainda tem achadinhos com preço conferido todo dia." });
    await tg(env, "setMyShortDescription", { short_description: "Divulgue seu canal ou grupo de graça na Lista Garimpo 🚀 e veja os achadinhos do dia." });
    await tg(env, "setMyCommands", { commands: [
      { command: "start", description: "Divulgar meu canal ou grupo" },
      { command: "lista", description: "Lista Garimpo: como entrar" },
    ] });
    r.perfil_v = 1; mudou = true;
  }
  if (!r.bot) { await nomeDoBot(env, r); if (r.bot) mudou = true; }
  const cfg = r.config;
  if (cfg.ativo) {
    const devida = (cfg.horarios || []).filter((x) => x <= horaLocal()).sort().pop();
    const chave = devida ? dataLocalISO() + " " + devida : "";
    if (chave && r.rodada !== chave && !String(r.rodada).startsWith("manual " + dataLocalISO() + " " + devida)) {
      r.rodada = chave;
      r.fila = Object.values(r.chats).filter((c) => c.ativo && !c.bloqueado).map((c) => c.id);
      if (cfg.no_meu_canal) r.fila.push(CANAL);
      mudou = true;
    }
  }
  /* manda um pedaço da fila por passada */
  let feitos = 0;
  while (r.fila.length && feitos < REDE_POR_PASSADA) {
    await enviarListaPara(env, r, r.fila.shift());
    feitos++; mudou = true;
  }
  /* apaga as listas antigas no prazo combinado */
  if (cfg.apagar_horas > 0 && feitos < REDE_POR_PASSADA) {
    const limite = agora() - cfg.apagar_horas * 3600000;
    const alvos = [...Object.values(r.chats), ...(r.meu.ultima_msg ? [{ ...r.meu, id: CANAL, _meu: true }] : [])]
      .filter((c) => c.ultima_msg && c.ultima_em < limite).slice(0, REDE_POR_PASSADA - feitos);
    for (const c of alvos) {
      await tg(env, "deleteMessage", { chat_id: c.id, message_id: c.ultima_msg });
      if (c._meu) r.meu.ultima_msg = 0; else r.chats[c.id].ultima_msg = 0;
      mudou = true;
    }
  }
  if (mudou) await gravarRede(env, r);
}

/* botões da lista no chat privado com o dono do canal */
async function handleBotaoRede(env, cq) {
  const quem = String(cq.from && cq.from.id);
  const { admin } = seg(env);
  const dados = String(cq.data || "");
  const responder = (t) => tg(env, "answerCallbackQuery", { callback_query_id: cq.id, text: t || "" });
  const r = await lerRede(env);
  const pode = (c) => c && (c.dono_id === quem || quem === admin);

  if (dados === "rm") {
    const meus = Object.values(r.chats).filter((c) => c.dono_id === quem || quem === admin);
    await responder("");
    if (!meus.length) {
      await tg(env, "sendMessage", { chat_id: quem, text: "Você ainda não tem canal na Lista Garimpo. Toque em “Adicionar ao meu canal” na mensagem acima." });
      return;
    }
    for (const c of meus.slice(0, 10)) {
      const k = catRede(c.categoria);
      await tg(env, "sendMessage", {
        chat_id: quem,
        text: `${c.ativo ? "✅" : "⏸️"} ${c.titulo}\n${milhar(c.membros || 0)} membros · ${k ? k[2] : "sem categoria"}\n${c.ativo ? "Na lista. Listas publicadas aí: " + (c.envios || 0) : "Fora da lista: " + (c.problema || "pausado")}`,
        reply_markup: { inline_keyboard: [[{ text: "🏷️ Trocar categoria", callback_data: "rk:" + c.id }, { text: "🚪 Sair da lista", callback_data: "rs:" + c.id }]] },
      });
    }
    return;
  }
  const [acao, id, cat] = dados.split(":");
  const c = r.chats[id];
  if (!pode(c)) return responder("Só quem cadastrou o canal pode mexer nele.");
  if (acao === "rk") {
    await responder("");
    await tg(env, "sendMessage", { chat_id: quem, text: `Qual é o assunto do ${c.titulo}?`, reply_markup: { inline_keyboard: CATS_REDE.map((k) => [{ text: k[1] + " " + k[2], callback_data: `rc:${id}:${k[0]}` }]) } });
    return;
  }
  if (acao === "rc" && catRede(cat)) {
    c.categoria = cat;
    await gravarRede(env, r);
    await responder("Categoria salva");
    if (cq.message) await tg(env, "editMessageReplyMarkup", { chat_id: quem, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [[{ text: "✅ " + catRede(cat)[2], callback_data: "x:0" }]] } });
    return;
  }
  if (acao === "rs") {
    c.ativo = false; c.problema = "saiu por vontade do dono";
    await gravarRede(env, r);
    await tg(env, "leaveChat", { chat_id: id });
    await responder("Saiu da lista");
    await tg(env, "sendMessage", { chat_id: quem, text: `Pronto, o ${c.titulo} saiu da Lista Garimpo e eu deixei o canal. Se quiser voltar, me adicione de novo.` });
    return;
  }
  return responder("");
}

/* lê de novo a página do produto só para comparar o preço */
async function conferirPreco(link) {
  try {
    const r = await fetch(link, {
      redirect: "follow",
      headers: { "user-agent": UA_ROBO, accept: "text/html" },
    });
    if (!r.ok) return "";
    const inteiro = await r.text();
    const html = inteiro.slice(0, 600000);
    const p = produtoEstruturado(html);
    const oferta = (Array.isArray(p.offers) ? p.offers[0] : p.offers) || {};
    const bruto = oferta.price || meta(html.split(/<\/head\s*>/i, 1)[0].slice(0, 150000), ["product:price:amount", "og:price:amount"]) || precoNaPagina(html);
    return limparPreco(bruto);
  } catch {
    return "";
  }
}

async function enviarResumo(env, e) {
  const { admin } = seg(env);
  const hoje = dataLocalISO();
  const publicados = [];
  for (const c of e.campanhas) {
    for (const [canal, r] of Object.entries(c.resultados || {})) {
      if (r.status === "publicado" && dataLocalISO(r.em) === hoje) publicados.push(`${c.nome} (${nomeCanal(canal)})`);
    }
  }
  const tarefas = precisaDeMim(e);
  const cm = resumoComissoes(e, 30);
  const topo = e.ofertas
    .map((o) => ({ nome: o.nome, n: cliquesDaOferta(e, o.id) }))
    .filter((x) => x.n > 0).sort((a, b) => b.n - a.n).slice(0, 3);

  const l = [`📊 *Garimpo — resumo de ${carimbo().slice(0, 5)}*`, ""];
  l.push(publicados.length ? `Publicado hoje: ${publicados.length}\n• ` + publicados.slice(0, 8).join("\n• ") : "Nada publicado hoje.");
  l.push("");
  l.push(tarefas.length ? `Precisa de você: ${tarefas.length}\n• ` + tarefas.slice(0, 6).map((t) => `${t.acao} — ${t.alvo}`).join("\n• ") : "Nada esperando por você. 👏");
  l.push("");
  l.push(topo.length ? "Mais cliques:\n• " + topo.map((t) => `${t.nome}: ${t.n}`).join("\n• ") : "Cliques: dado indisponível hoje.");
  l.push("");
  l.push(e.pedidos.length
    ? `Comissões (30 dias): estimada R$ ${cm.estimada.toFixed(2)} · aprovada R$ ${cm.aprovada.toFixed(2)} · paga R$ ${cm.paga.toFixed(2)}`
    : "Comissões: dado indisponível (importe o CSV da loja em Comissões).");
  await tg(env, "sendMessage", { chat_id: admin, text: l.join("\n"), parse_mode: "Markdown" });
}

/* =======================================================================
   ROBÔ 5 — ATENDIMENTO + comandos do bot
   ======================================================================= */

async function handleTelegram(request, env, ctx) {
  let up = {};
  try { up = await request.json(); } catch { return new Response("ok"); }
  const { admin } = seg(env);

  if (up.my_chat_member) {
    await redeMudouMembro(env, up.my_chat_member);
    return new Response("ok");
  }
  if (up.callback_query) {
    if (/^r[mskc](:|$)/.test(String(up.callback_query.data || ""))) await handleBotaoRede(env, up.callback_query);
    else await handleBotao(env, up.callback_query, admin);
    return new Response("ok");
  }
  const msg = up.message;
  if (!msg || !msg.chat) return new Response("ok");
  /* em grupo e canal o bot só publica a lista: nunca responde às conversas */
  if (msg.chat.type !== "private") return new Response("ok");
  const chatId = String(msg.chat.id);
  const texto = String(msg.text || "").trim();

  /* /start, /lista e o botão "Coloque seu canal nesta lista" abrem a Lista Garimpo */
  if (/^\/(start|lista)\b/i.test(texto) && (chatId !== admin || /lista/i.test(texto))) {
    await menuRede(env, chatId);
    return new Response("ok");
  }

  if (chatId !== admin) {
    await atendimento(env, chatId, texto, msg);
    return new Response("ok");
  }

  const e = await ler(env);
  e.config.origem = e.config.origem || "https://garimpo.diegoperes777.workers.dev";
  const { chave } = seg(env);
  const linkPainel = `${e.config.origem}/app?k=${encodeURIComponent(chave)}`;
  const resp = (t, extra) => tg(env, "sendMessage", { chat_id: chatId, text: t, parse_mode: "Markdown", disable_web_page_preview: true, ...(extra || {}) });

  /* ---- foto mandada pelo Telegram vira a foto da oferta ---- */
  if (Array.isArray(msg.photo) && msg.photo.length) {
    const maior = msg.photo[msg.photo.length - 1];
    const legenda = String(msg.caption || "").trim().toLowerCase();
    let alvo = null;
    if (legenda) {
      alvo = e.ofertas.find((o) => o.id === legenda) ||
             e.ofertas.find((o) => (o.nome || "").toLowerCase().includes(legenda));
    }
    if (!alvo) alvo = e.ofertas.find((o) => !o.foto_file_id && o.status === "ativa");
    if (!alvo) {
      await resp("Cadastre a oferta primeiro, depois me mande a foto que eu prendo nela.");
      return new Response("ok");
    }
    alvo.foto_file_id = maior.file_id;
    alvo.imagem = e.config.origem + "/img/" + alvo.id;
    registrar(e, "foto", `Foto recebida para ${alvo.nome}.`);
    await gravar(env, e);
    await resp(`📷 Foto salva em *${alvo.nome}*.\n\nSe não era essa oferta, mande a foto de novo escrevendo o nome dela na legenda.`);
    return new Response("ok");
  }

  /* ---- /add Nome | Preço | Link | Imagem  (continua igual ao de antes) ---- */
  if (/^\/add\b/i.test(texto)) {
    const partes = texto.replace(/^\/add\s*/i, "").split("|").map((x) => x.trim());
    if (partes.length < 3 || !partes[0]) {
      await resp("Use assim:\n`/add Nome | Preço | Link | Imagem`\n\nA imagem é opcional. Para cadastrar com categoria, benefício e agendamento, abra o painel:\n" + linkPainel);
      return new Response("ok");
    }
    const [nome, preco, link, imagem] = partes;
    const a = analisarLink(link, "");
    const o = {
      id: novoId(), nome, preco, preco_ref: "", preco_ref_fonte: "",
      link, link_confirmado: true, imagem: imagem || "", loja: a.loja,
      categoria: "", beneficio: "", problema: "", detalhes: {},
      fonte: "cadastro pelo /add", consultado_em: agora(), validade: 0,
      status: "ativa", na_vitrine: true, criado_em: agora(),
    };
    if (!a.ok) {
      await resp("⚠️ " + a.aviso + "\nNão cadastrei. Confira o link e mande de novo.");
      return new Response("ok");
    }
    e.ofertas.unshift(o);
    const c = montarCampanha(e, o, ["telegram", "vitrine"], e.config.origem);
    c.status = "aprovada";
    e.campanhas.unshift(c);
    await gravar(env, e);

    const r = await publicarCanal(env, e, c, o, "telegram");
    c.resultados.telegram = r;
    c.resultados.vitrine = { status: "publicado", em: agora() };
    if (r.status === "publicado") c.status = "publicada";
    await gravar(env, e);

    await resp(r.status === "publicado"
      ? `✅ *${nome}* no canal e na vitrine.\nID: \`${o.id}\`\n\nFalta categoria e benefício para gerar as peças de TikTok e Instagram: ${linkPainel}`
      : `⚠️ Salvei na vitrine, mas o canal recusou: ${r.erro}\nID: \`${o.id}\``);
    return new Response("ok");
  }

  if (/^\/listar\b/i.test(texto)) {
    if (!e.ofertas.length) { await resp("Nenhuma oferta cadastrada."); return new Response("ok"); }
    const l = e.ofertas.slice(0, 25).map((o) => {
      const pend = ofertaPendencias(o, e).length;
      return `• ${o.nome} — ${precoBonito(o.preco)} ${o.status === "ativa" ? "" : "(" + o.status + ")"}${pend ? " ⚠️" + pend : ""}\n  \`${o.id}\` · ${cliquesDaOferta(e, o.id)} cliques`;
    }).join("\n");
    await resp(`*Ofertas (${e.ofertas.length})*\n${l}\n\nPainel: ${linkPainel}`);
    return new Response("ok");
  }

  if (/^\/remover\b/i.test(texto)) {
    const id = texto.replace(/^\/remover\s*/i, "").trim();
    const i = e.ofertas.findIndex((o) => o.id === id);
    if (i < 0) { await resp("Não achei esse ID. Use /listar para ver os IDs."); return new Response("ok"); }
    const nome = e.ofertas[i].nome;
    e.ofertas.splice(i, 1);
    await gravar(env, e);
    await resp(`🗑️ *${nome}* removido da vitrine.`);
    return new Response("ok");
  }

  if (/^\/pausar\b/i.test(texto)) {
    e.config.pausa_total = true; registrar(e, "pausa", "Pausa total ligada pelo Telegram.");
    await gravar(env, e);
    await resp("⏸️ *Todas as publicações pausadas.* Nada sai até você mandar /retomar.");
    return new Response("ok");
  }
  if (/^\/retomar\b/i.test(texto)) {
    e.config.pausa_total = false; registrar(e, "pausa", "Pausa total desligada pelo Telegram.");
    await gravar(env, e);
    await resp("▶️ Publicações liberadas.");
    if (ctx && ctx.waitUntil) ctx.waitUntil(processarFila(env));
    return new Response("ok");
  }
  if (/^\/resumo\b/i.test(texto)) { await enviarResumo(env, e); return new Response("ok"); }
  if (/^\/fila\b/i.test(texto)) {
    const f = e.fila.filter((x) => x.status === "espera");
    await resp(f.length
      ? "*Na fila:*\n" + f.slice(0, 15).map((x) => {
          const c = e.campanhas.find((y) => y.id === x.campanha_id);
          return `• ${carimbo(x.quando)} — ${nomeCanal(x.canal)} — ${c ? c.nome : "?"}`;
        }).join("\n")
      : "Fila vazia.");
    return new Response("ok");
  }

  await resp([
    "*Garimpo*",
    "",
    "`/add Nome | Preço | Link | Imagem` — publica no canal e na vitrine",
    "`/listar` · `/remover <id>`",
    "`/pausar` · `/retomar` · `/fila` · `/resumo`",
    "",
    "Painel no celular: " + linkPainel,
  ].join("\n"));
  return new Response("ok");
}

async function handleBotao(env, cq, admin) {
  const chatId = String(cq.from && cq.from.id);
  const dados = String(cq.data || "");
  const responder = (t) => tg(env, "answerCallbackQuery", { callback_query_id: cq.id, text: t, show_alert: false });
  if (chatId !== admin) return responder("Só o dono da conta aprova campanhas.");

  const e = await ler(env);
  const [acao, id] = dados.split(":");
  const c = e.campanhas.find((x) => x.id === id);
  if (!c) return responder("Campanha não encontrada.");
  const o = e.ofertas.find((x) => x.id === c.oferta_id);

  if (acao === "ap") {
    const pend = o ? ofertaPendencias(o, e) : ["oferta apagada"];
    if (pend.length) { await responder("Falta: " + pend.join("; ")); return; }
    c.status = "aprovada";
    for (const canal of c.canais) agendar(e, c.id, canal, agora());
    registrar(e, "aprovada", `${c.nome} aprovada pelo Telegram.`);
    await gravar(env, e);
    await responder("Aprovada. Publicando.");
    await processarFila(env);
    await tg(env, "editMessageReplyMarkup", { chat_id: chatId, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [[{ text: "✅ Aprovada", callback_data: "x:0" }]] } });
    return;
  }
  if (acao === "ds") {
    c.status = "descartada";
    e.fila = e.fila.filter((f) => f.campanha_id !== c.id);
    registrar(e, "descartada", `${c.nome} descartada pelo Telegram.`);
    await gravar(env, e);
    await responder("Descartada.");
    await tg(env, "editMessageReplyMarkup", { chat_id: chatId, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [[{ text: "🗑️ Descartada", callback_data: "x:0" }]] } });
    return;
  }
  return responder("");
}

async function atendimento(env, chatId, texto, msg) {
  const e = await ler(env);
  const { admin } = seg(env);
  const nome = (msg.from && (msg.from.first_name || msg.from.username)) || "pessoa";

  if (/^sair$|^\/sair$|^parar$/i.test(texto)) {
    e.assinantes.telegram = (e.assinantes.telegram || []).filter((x) => x !== chatId);
    await gravar(env, e);
    await tg(env, "sendMessage", { chat_id: chatId, text: "Pronto, não envio mais ofertas para você. Se quiser voltar, mande OFERTAS." });
    return;
  }
  if (/^ofertas$/i.test(texto)) {
    if (!(e.assinantes.telegram || []).includes(chatId)) e.assinantes.telegram.push(chatId);
    await gravar(env, e);
    await tg(env, "sendMessage", { chat_id: chatId, text: "Combinado! Você vai receber os achadinhos. Para parar, mande SAIR." });
    return;
  }

  /* procura a oferta pelas palavras da pergunta e responde só o que está confirmado */
  const palavras = texto.toLowerCase().split(/\s+/).filter((p) => p.length > 3);
  let melhor = null, pontos = 0;
  for (const o of e.ofertas) {
    if (o.status !== "ativa") continue;
    const alvo = (o.nome + " " + (o.beneficio || "")).toLowerCase();
    let p = 0;
    for (const w of palavras) if (alvo.includes(w)) p++;
    if (p > pontos) { pontos = p; melhor = o; }
  }

  if (melhor && pontos >= 1) {
    const origem = e.config.origem || "https://garimpo.diegoperes777.workers.dev";
    const l = [`*${melhor.nome}*`];
    if (melhor.beneficio) l.push(melhor.beneficio);
    const det = detalhesTexto(melhor, 6);
    if (det.length) l.push(det.join("\n"));
    l.push(`Preço conferido em ${carimbo(melhor.consultado_em)}: *${precoBonito(melhor.preco)}*`);
    l.push("");
    l.push(`Frete, prazo e condições aparecem na página do produto depois que você informa o CEP — é lá que a ${LOJAS[melhor.loja] ? LOJAS[melhor.loja].nome : "loja"} calcula para o seu endereço.`);
    l.push("");
    l.push(AVISO_AFILIADA);
    await tg(env, "sendMessage", {
      chat_id: chatId, text: l.join("\n"), parse_mode: "Markdown",
      reply_markup: { inline_keyboard: [[{ text: "Abrir na loja", url: linkComCampanha(melhor, "telegram", e.config) }]] },
    });
    return;
  }

  /* sem resposta confirmada: encaminha para você */
  await tg(env, "sendMessage", { chat_id: chatId, text: "Boa pergunta! Não tenho esse dado confirmado aqui. Vou verificar e te respondo." });
  await tg(env, "sendMessage", {
    chat_id: admin, parse_mode: "Markdown",
    text: `📩 *Pergunta sem resposta confirmada*\nDe: ${nome} (\`${chatId}\`)\n\n"${texto}"`,
  });
}

/* =======================================================================
   API DO PAINEL
   ======================================================================= */

async function handleApi(p, url, request, env, ctx) {
  /* a lista de produtos da vitrine continua pública, como já era */
  if (p === "/api/produtos") {
    const e = await ler(env);
    return jsonOk(e.ofertas.filter((o) => o.status === "ativa").map(paraFormatoAntigo));
  }

  const { chave } = seg(env);
  if (!chave) return Response.json({ erro: FALTA_CHAVE }, { status: 403 });
  const k = url.searchParams.get("k") || request.headers.get("x-garimpo-key") || "";
  if (k !== chave) return Response.json({ erro: "Senha do painel inválida. Abra o link completo, com ?k=sua-senha." }, { status: 403 });

  const e = await ler(env);
  if (e._sem_kv) return Response.json({ erro: "KV não ligado: Settings > Bindings > DB = garimpo-dados" }, { status: 500 });
  const origemAntiga = e.config.origem;
  e.config.origem = url.origin;

  let corpo = {};
  if (request.method === "POST") { try { corpo = await request.json(); } catch { corpo = {}; } }

  /* ---------- estado completo ---------- */
  if (p === "/api/estado") {
    if (origemAntiga !== url.origin) await gravar(env, e);   // só grava quando muda de endereço
    return jsonOk({
      config: e.config,
      categorias: e.categorias,
      campos_categoria: CAMPOS_CATEGORIA,
      ofertas: (() => {
        const div = divulgacaoPorOferta(e);
        return e.ofertas.map((o) => ({ ...o, pendencias: ofertaPendencias(o, e), cliques: cliquesDaOferta(e, o.id), divulgacao: div[o.id] || null }));
      })(),
      campanhas: e.campanhas.slice(0, 60).map((c) => ({ ...c, pecas: pecasAtuais(c.pecas) })),
      fila: e.fila.filter((f) => f.status === "espera" || f.status === "revisar").sort((a, b) => a.quando - b.quando),
      tarefas: precisaDeMim(e),
      comissoes: { total: resumoComissoes(e, 0), mes: resumoComissoes(e, 30), pedidos: e.pedidos.length, ganhos: analiseGanhos(e, 30),
        ultimo_csv: e.pedidos.reduce((m, p) => Math.max(m, p.importado_em || 0), 0) },
      tem_shopee: !!(credShopee(env).appId && credShopee(env).secret),
      cliques: { por_canal: cliquesPorCanal(e), por_categoria: cliquesPorCategoria(e), por_dia: cliquesPorDia(e, 14) },
      conexoes: statusConexoes(e, !!seg(env).token, !!(credShopee(env).appId && credShopee(env).secret)),
      log: e.log.slice(-40).reverse(),
      agora: epochParaLocalInput(agora()),
      fuso: FUSO_NOME,
      origem: url.origin,
    });
  }

  /* ---------- ofertas ---------- */
  if (p === "/api/oferta") {
    const d = corpo.oferta || {};
    let o = e.ofertas.find((x) => x.id === d.id);
    const a = analisarLink(d.link, d.loja);
    if (!o) {
      o = { id: novoId(), criado_em: agora(), status: "ativa", na_vitrine: true, detalhes: {} };
      e.ofertas.unshift(o);
    }
    Object.assign(o, {
      nome: (d.nome || "").trim(),
      preco: d.preco || "",
      preco_ref: d.preco_ref || "",
      preco_ref_fonte: d.preco_ref_fonte || "",
      link: (d.link || "").trim(),
      link_confirmado: !!d.link_confirmado,
      imagem: (d.imagem || "").trim(),
      loja: d.loja || a.loja,
      categoria: d.categoria || "",
      beneficio: d.beneficio || "",
      problema: d.problema || "",
      detalhes: d.detalhes || o.detalhes || {},
      fonte: d.fonte || o.fonte || "cadastro pelo painel",
      consultado_em: d.consultado_em ? localParaEpoch(d.consultado_em) : (o.consultado_em || agora()),
      validade: d.validade ? localParaEpoch(d.validade) : 0,
      status: d.status || o.status || "ativa",
      cupom: (d.cupom || "").trim().toUpperCase(),
      preco_novo: d.preco ? "" : (o.preco_novo || ""),
      preco_checado_em: o.preco_checado_em || 0,
      destaque: !!d.destaque,
      foto_file_id: o.foto_file_id || "",
    });
    /* só um achado do dia por vez */
    if (o.destaque) for (const x of e.ofertas) if (x !== o) x.destaque = false;
    registrar(e, "oferta", `${o.nome} salva.`);
    await gravar(env, e);
    return jsonOk({ ok: true, id: o.id, pendencias: ofertaPendencias(o, e), aviso: a.ok ? "" : a.aviso });
  }

  if (p === "/api/importar") {
    const r = await importarDoLink((corpo.link || "").trim(), env);
    return jsonOk(r);
  }

  if (p === "/api/oferta/aceitar-preco") {
    const o = e.ofertas.find((x) => x.id === corpo.id);
    if (!o || !o.preco_novo) return Response.json({ erro: "nada para aceitar" }, { status: 404 });
    registrar(e, "preco", `${o.nome}: preço atualizado de ${precoBonito(o.preco)} para ${precoBonito(o.preco_novo)}.`);
    o.preco = o.preco_novo;
    o.preco_novo = "";
    o.consultado_em = agora();
    await gravar(env, e);
    return jsonOk({ ok: true, preco: o.preco });
  }

  if (p === "/api/oferta/apagar") {
    e.ofertas = e.ofertas.filter((o) => o.id !== corpo.id);
    e.campanhas = e.campanhas.filter((c) => c.oferta_id !== corpo.id);
    await gravar(env, e);
    return jsonOk({ ok: true });
  }

  /* ---------- campanhas ---------- */
  /* tira do "fora do ar": confirma o preço de hoje e, se pedido, já monta a campanha */
  if (p === "/api/oferta/reativar") {
    const o = e.ofertas.find((x) => x.id === corpo.id);
    if (!o) return Response.json({ erro: "oferta não encontrada" }, { status: 404 });
    o.status = "ativa";
    o.na_vitrine = true;
    o.consultado_em = agora();
    if (o.validade && o.validade < agora()) o.validade = 0;
    let campanha = null;
    if (corpo.campanha) {
      campanha = e.campanhas.find((c) => c.oferta_id === o.id && c.status === "rascunho") || null;
      if (!campanha) {
        campanha = montarCampanha(e, o, canaisPadrao(e, o).concat("vitrine"), url.origin);
        e.campanhas.unshift(campanha);
      }
    }
    registrar(e, "reativada", `${o.nome} voltou ao ar${campanha ? " com campanha esperando aprovação" : ""}.`);
    await gravar(env, e);
    return jsonOk({ ok: true, pendencias: ofertaPendencias(o, e), campanha_id: campanha ? campanha.id : "" });
  }

  if (p === "/api/campanha/criar") {
    const o = e.ofertas.find((x) => x.id === corpo.oferta_id);
    if (!o) return Response.json({ erro: "oferta não encontrada" }, { status: 404 });
    const canais = (corpo.canais && corpo.canais.length ? corpo.canais : ["telegram", "vitrine"]);
    const c = montarCampanha(e, o, canais, url.origin);
    e.campanhas.unshift(c);
    registrar(e, "campanha", `Campanha criada para ${o.nome}.`);
    await gravar(env, e);
    return jsonOk({ ok: true, campanha: c });
  }

  if (p === "/api/campanha/salvar") {
    const c = e.campanhas.find((x) => x.id === corpo.id);
    if (!c) return Response.json({ erro: "campanha não encontrada" }, { status: 404 });
    if (corpo.pecas) c.pecas = { ...c.pecas, ...corpo.pecas };
    if (corpo.canais) c.canais = corpo.canais;
    await gravar(env, e);
    return jsonOk({ ok: true });
  }

  if (p === "/api/campanha/acao") {
    const c = e.campanhas.find((x) => x.id === corpo.id);
    if (!c) return Response.json({ erro: "campanha não encontrada" }, { status: 404 });
    const o = e.ofertas.find((x) => x.id === c.oferta_id);

    if (corpo.acao === "aprovar") {
      const pend = o ? ofertaPendencias(o, e) : ["oferta apagada"];
      if (pend.length) return jsonOk({ ok: false, pendencias: pend });
      c.status = "aprovada";
      const quando = corpo.quando ? localParaEpoch(corpo.quando) : agora();
      c.agenda = c.canais.map((canal) => ({ canal, quando }));
      for (const canal of c.canais) agendar(e, c.id, canal, quando);
      registrar(e, "aprovada", `${c.nome} aprovada para ${carimbo(quando)}.`);
      await gravar(env, e);
      if (quando <= agora() && ctx && ctx.waitUntil) ctx.waitUntil(processarFila(env));
      return jsonOk({ ok: true });
    }
    if (corpo.acao === "descartar") {
      c.status = "descartada";
      e.fila = e.fila.filter((f) => f.campanha_id !== c.id);
      await gravar(env, e);
      return jsonOk({ ok: true });
    }
    if (corpo.acao === "concluir_manual") {
      c.resultados[corpo.canal] = { status: "publicado", em: agora(), por: "você" };
      registrar(e, "publicado", `${c.nome} marcado como publicado no ${nomeCanal(corpo.canal)} por você.`);
      await gravar(env, e);
      return jsonOk({ ok: true });
    }
    if (corpo.acao === "refazer_pecas") {
      if (!o) return jsonOk({ ok: false, erro: "oferta apagada" });
      c.pecas = montarCampanha(e, o, c.canais, e.config.origem || url.origin).pecas;
      c.nome = o.nome;
      c.pendencias = ofertaPendencias(o, e);
      registrar(e, "pecas", `Peças de ${c.nome} refeitas com os dados atuais da oferta.`);
      await gravar(env, e);
      return jsonOk({ ok: true });
    }
    if (corpo.acao === "pedir_aprovacao_telegram") {
      await mandarPreviaTelegram(env, e, c, o);
      await gravar(env, e);
      return jsonOk({ ok: true });
    }
    return Response.json({ erro: "ação desconhecida" }, { status: 400 });
  }

  /* ---------- fila / config / categorias / csv / conexões ---------- */
  if (p === "/api/fila/processar") {
    await gravar(env, e);
    const r = await processarFila(env);
    return jsonOk({ ok: true, ...r });
  }
  if (p === "/api/garimpar") {
    const r = await rodarGarimpeiro(env, e, true);
    return jsonOk(r);
  }
  if (p === "/api/fila/antecipar") {
    const f = e.fila.find((x) => x.id === corpo.id);
    if (!f) return jsonOk({ ok: false, erro: "item não está mais na fila" });
    f.quando = agora();
    f.status = "espera";
    f.erro = "";
    f.adiado_por = "";
    f.tentativas = 0;
    const c = e.campanhas.find((x) => x.id === f.campanha_id);
    registrar(e, "antecipado", `${c ? c.nome : "campanha"} (${nomeCanal(f.canal)}) trazido para agora por você.`);
    await gravar(env, e);
    const r = await processarFila(env);
    return jsonOk({ ok: true, processou: r });
  }
  if (p === "/api/fila/remover") {
    e.fila = e.fila.filter((f) => f.id !== corpo.id);
    await gravar(env, e);
    return jsonOk({ ok: true });
  }

  if (p === "/api/config") {
    const limitesAntes = {};
    for (const k of Object.keys(e.config.canais || {})) limitesAntes[k] = (e.config.canais[k] || {}).limite_dia || 0;
    e.config = { ...e.config, ...(corpo.config || {}) };
    if (corpo.config && corpo.config.canais) e.config.canais = { ...e.config.canais, ...corpo.config.canais };
    /* levantou o limite de um canal? o que estava preso por ele volta para a fila agora */
    let soltos = 0;
    for (const f of e.fila) {
      if (f.status !== "espera" || f.adiado_por !== "limite") continue;
      const novo = (e.config.canais[f.canal] || {}).limite_dia || 0;
      if (novo > (limitesAntes[f.canal] || 0) && publicadosHoje(e, f.canal) < novo) {
        f.quando = agora(); f.erro = ""; f.adiado_por = ""; soltos++;
      }
    }
    if (soltos) registrar(e, "limite", `${soltos} publicação(ões) liberada(s) pelo limite novo.`);
    registrar(e, "config", "Configuração alterada.");
    await gravar(env, e);
    if (soltos && ctx && ctx.waitUntil) ctx.waitUntil(processarFila(env));
    return jsonOk({ ok: true, config: e.config, soltos });
  }
  /* ---------- Lista Garimpo ---------- */
  if (p.startsWith("/api/rede")) {
    const r = await lerRede(env);
    if (p === "/api/rede/config") {
      const c = corpo.config || {};
      r.config = { ...r.config, ...c, horarios: Array.isArray(c.horarios) && c.horarios.length ? c.horarios.sort() : r.config.horarios };
      await gravarRede(env, r);
    } else if (p === "/api/rede/chat") {
      const c = r.chats[String(corpo.id)];
      if (c) {
        c.bloqueado = !!corpo.bloqueado;
        if (c.bloqueado) { c.ativo = false; c.problema = "bloqueado"; }
        else if (c.problema === "bloqueado") { c.ativo = true; c.problema = ""; }
        await gravarRede(env, r);
      }
    } else if (p === "/api/rede/enviar") {
      await nomeDoBot(env, r);
      r.rodada = "manual " + dataLocalISO() + " " + horaLocal();
      r.fila = Object.values(r.chats).filter((c) => c.ativo && !c.bloqueado).map((c) => c.id);
      if (r.config.no_meu_canal) r.fila.push(CANAL);
      let enviados = 0;
      while (r.fila.length && enviados < REDE_POR_PASSADA) { await enviarListaPara(env, r, r.fila.shift()); enviados++; }
      await gravarRede(env, r);
      return jsonOk({ ok: true, enviados, fila: r.fila.length });
    }
    const antes = r.bot;
    await nomeDoBot(env, r);
    if (r.bot && !antes) await gravarRede(env, r);
    return jsonOk({
      config: r.config, bot: r.bot, convite: linkBot(r, "?start=lista"), listas: r.listas || 0, fila: r.fila.length,
      chats: Object.values(r.chats).sort((a, b) => (b.ativo - a.ativo) || (b.membros || 0) - (a.membros || 0)),
    });
  }
  if (p === "/api/lucro/reprise") {
    const r = await roboReprise(env, e, true);
    await gravar(env, e);
    return jsonOk({ ok: true, ...r });
  }
  if (p === "/api/lucro/selecao") {
    if (corpo.previa) {
      const lista = selecaoDoDia(e, Math.max(3, Math.min(8, Number(e.config.lucro.selecao.qtd) || 5)));
      return jsonOk({ ok: true, texto: textoSelecao(e, lista, url.origin), n: lista.length });
    }
    const r = await roboSelecao(env, e, true);
    await gravar(env, e);
    return jsonOk(r);
  }
  if (p === "/api/pausa") {
    e.config.pausa_total = !!corpo.valor;
    registrar(e, "pausa", e.config.pausa_total ? "Pausa total ligada." : "Pausa total desligada.");
    await gravar(env, e);
    return jsonOk({ ok: true, pausa_total: e.config.pausa_total });
  }
  if (p === "/api/categoria") {
    const c = corpo.categoria || {};
    const slug = (c.slug || c.nome || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (!slug) return Response.json({ erro: "nome inválido" }, { status: 400 });
    const ja = e.categorias.find((x) => x.slug === slug);
    if (ja) { ja.nome = c.nome || ja.nome; if (c.ativa !== undefined) ja.ativa = !!c.ativa; }
    else e.categorias.push({ slug, nome: c.nome || slug, ativa: c.ativa !== false });
    await gravar(env, e);
    return jsonOk({ ok: true, categorias: e.categorias });
  }
  if (p === "/api/csv") {
    const r = importarComissoes(e, corpo.texto || "", corpo.loja || "");
    await gravar(env, e);
    return jsonOk({ ok: true, ...r, comissoes: resumoComissoes(e, 0) });
  }
  if (p === "/api/testar-telegram") {
    const { admin } = seg(env);
    const r = await tg(env, "sendMessage", { chat_id: admin, text: "✅ Teste do Garimpo: o painel está falando com o bot." });
    const r2 = await tg(env, "getChat", { chat_id: CANAL });
    e.conexoes.telegram = { validado_em: r.ok ? agora() : 0, canal_ok: !!(r2 && r2.ok), erro: r.ok ? "" : (r.description || "") };
    await gravar(env, e);
    return jsonOk({ ok: !!r.ok, canal: r2 && r2.ok ? "ok" : (r2 && r2.description) || "sem acesso ao canal", erro: r.description || "" });
  }
  return Response.json({ erro: "rota não encontrada" }, { status: 404 });
}

async function mandarPreviaTelegram(env, e, c, o, nota) {
  const { admin } = seg(env);
  const pend = o ? ofertaPendencias(o, e) : ["oferta apagada"];
  const texto = [
    ...(nota ? [nota, ""] : []),
    "*Aprovar esta campanha?*", "",
    semAvisoAntigo(c.pecas.telegram.texto), "",
    `Canais: ${c.canais.map(nomeCanal).join(", ")}`,
    pend.length ? "⚠️ Falta: " + pend.join("; ") : "Tudo conferido.",
  ].join("\n");
  const botoes = { inline_keyboard: [[{ text: "✅ Aprovar e publicar", callback_data: "ap:" + c.id }, { text: "🗑️ Descartar", callback_data: "ds:" + c.id }]] };
  const fotoPrevia = o && (o.foto_file_id || o.imagem);
  if (fotoPrevia) {
    const r = await tg(env, "sendPhoto", { chat_id: admin, photo: fotoPrevia, caption: texto, parse_mode: "Markdown", reply_markup: botoes });
    if (r && r.ok) return r;
  }
  return tg(env, "sendMessage", { chat_id: admin, text: texto, parse_mode: "Markdown", reply_markup: botoes, disable_web_page_preview: true });
}

/* ---------- central de conexões: o que de fato funciona ---------- */
function statusConexoes(e, temToken, temShopee) {
  const tgOk = !!(e.conexoes.telegram && e.conexoes.telegram.validado_em);
  const F = (v) => v;
  return [
    {
      id: "telegram", nome: "Telegram — canal @ogarimpobr", via: "Bot @OGarimpoBrBot (token no servidor)",
      estado: tgOk ? "conectado" : (temToken ? "não validado" : "falta o BOT_TOKEN"),
      funcoes: { consulta: "na", links: "na", materiais: "na", publicar: tgOk ? "ok" : "testar", agendar: "ok", metricas: "parcial" },
      obs: !temToken ? FALTA_TOKEN
        : (tgOk ? "Publica, agenda e registra o envio. Cliques contados pelo nosso redirecionador."
                : "Toque em “Testar conexão” para validar antes de marcar como conectado."),
    },
    {
      id: "vitrine", nome: "Vitrine pública (link da bio)", via: "Este próprio Worker",
      estado: "conectado",
      funcoes: { consulta: "na", links: "ok", materiais: "ok", publicar: "ok", agendar: "ok", metricas: "ok" },
      obs: "Busca, categorias e contagem de cliques por canal já funcionam.",
    },
    {
      id: "shopee", nome: "Shopee Afiliados", via: "Painel oficial de afiliados",
      estado: temShopee ? "API ligada" : "link colado",
      funcoes: {
        consulta: temShopee ? "ok" : "credencial",
        links: "manual",
        materiais: temShopee ? "ok" : "credencial",
        publicar: "na", agendar: "na", metricas: "csv",
      },
      obs: temShopee
        ? "Chaves da API no ar: colar o link já traz nome, preço, foto e comissão da própria Shopee."
        : "A API de afiliados exige aprovação. Até lá: gere o link no painel da Shopee e cole aqui — os parâmetros são preservados. Ao colar, o app busca os dados públicos. As chaves habilitam a consulta pela API oficial.",
    },
    {
      id: "mercadolivre", nome: "Mercado Livre Afiliados", via: "Painel oficial de afiliados",
      estado: "link colado",
      funcoes: { consulta: "credencial", links: "manual", materiais: "credencial", publicar: "na", agendar: "na", metricas: "csv" },
      obs: "Mesmo caminho da Shopee: link gerado no painel oficial e relatório em CSV.",
    },
    {
      id: "tiktokshop", nome: "TikTok Shop para Criadores", via: "App do TikTok",
      estado: "link colado",
      funcoes: { consulta: "credencial", links: "manual", materiais: "credencial", publicar: "manual", agendar: "na", metricas: "csv" },
      obs: "Quando o produto estiver na sua vitrine do TikTok Shop, prefira o vínculo pelo app; aqui fica o roteiro e a chamada.",
    },
    {
      id: "instagram", nome: "Instagram", via: "Arte pronta + um toque para postar",
      estado: temToken ? "aviso ligado" : "peça pronta",
      funcoes: { consulta: "na", links: "ok", materiais: "ok", publicar: "manual", agendar: "ok", metricas: "parcial" },
      obs: "Postar sozinho exige conta profissional e app aprovado pela Meta. Até lá, o Garimpo faz quase tudo: na hora marcada avisa você no Telegram; no app, um toque monta a arte do Stories ou do Feed, abre o Instagram com ela e deixa copiado o link (Stories) ou a legenda (Feed). O link da bio /ig separa os cliques que vêm do Instagram.",
    },
    {
      id: "tiktok", nome: "TikTok (perfil)", via: "Arte pronta + um toque para postar",
      estado: temToken ? "aviso ligado" : "peça pronta",
      funcoes: { consulta: "na", links: "ok", materiais: "ok", publicar: "manual", agendar: "ok", metricas: "parcial" },
      obs: "Postar sozinho exige o app aprovado pelo TikTok. Até lá: aviso no Telegram na hora marcada, um toque monta a foto vertical e abre o TikTok com a legenda copiada, e o roteiro de vídeo fica na campanha. O link da bio /tt separa os cliques que vêm do TikTok.",
    },
    {
      id: "whatsapp", nome: "WhatsApp Business", via: "Lista de interessados",
      estado: "peça pronta",
      funcoes: { consulta: "na", links: "ok", materiais: "ok", publicar: "manual", agendar: "manual", metricas: "indisponivel" },
      obs: "Envio automático exige a API oficial aprovada. Só envie a quem pediu; toda mensagem já sai com a forma de sair.",
    },
  ].map((x) => F(x));
}

/* =======================================================================
   VITRINE PÚBLICA — abre no celular, serve de link da bio
   ======================================================================= */

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function linkSeguro(u) {
  const s = String(u || "").trim();
  return /^https:\/\//i.test(s) || /^http:\/\//i.test(s) ? s : "";
}

/* ---------- identidade visual das páginas públicas ----------
   Um só conjunto de cores e fontes para a vitrine e a página da oferta,
   com modo escuro automático quando o celular da pessoa está no escuro. */

const REDES_PUBLICAS = [
  { id: "telegram",  nome: "Telegram",  arroba: "@ogarimpobr",       url: "https://t.me/ogarimpobr" },
  { id: "instagram", nome: "Instagram", arroba: "@versiculosamem33", url: "https://www.instagram.com/versiculosamem33" },
  { id: "tiktok",    nome: "TikTok",    arroba: "@versiculosamem",   url: "https://www.tiktok.com/@versiculosamem" },
];

/* ícones desenhados à mão em SVG: nada de biblioteca externa para pesar a página */
const ICO = {
  busca: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  share: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v13"/><path d="m7 8 5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>',
  seta: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>',
  voltar: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
  topo: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>',
  cupom: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9a3 3 0 0 0 0 6v3a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-3a3 3 0 0 0 0-6V6a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1z"/><path d="M13 5v2M13 11v2M13 17v2"/></svg>',
  escudo: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/></svg>',
  relogio: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  estrela: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="m12 2 3 6.6 7 .8-5.2 4.8 1.4 7L12 17.8 5.8 21.2l1.4-7L2 9.4l7-.8z"/></svg>',
  telegram: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M21.9 4.3 18.7 19.4c-.2 1-.9 1.3-1.8.8l-4.9-3.6-2.4 2.3c-.3.3-.5.5-1 .5l.3-5 9.2-8.3c.4-.4-.1-.6-.6-.2L6.1 13.1 1.2 11.6c-1-.3-1-1 .2-1.5L20.6 2.6c.9-.3 1.6.2 1.3 1.7z"/></svg>',
  instagram: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg>',
  tiktok: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M16.6 2h-3.3v13.2a2.9 2.9 0 1 1-2.9-2.9c.3 0 .6 0 .9.1V9a6.3 6.3 0 1 0 5.3 6.2V8.6a7.9 7.9 0 0 0 4.4 1.3V6.6a4.5 4.5 0 0 1-4.4-4.6z"/></svg>',
};

const FONTES_PUBLICAS = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Outfit:wght@600;700;800&display=swap">`;

const CSS_PUBLICO = `
:root{
  --bg:#f7f5f2;--card:#ffffff;--ink:#17140f;--ink2:#5c574f;--ink3:#9b958c;--line:#ebe6df;--chip:#efebe5;
  --brand:#ee4d2d;--brand2:#ff7b47;--brandink:#c43a1c;--brandsoft:#fff0ea;
  --ok:#137a46;--oksoft:#e5f5eb;--gold:#a87412;--goldsoft:#fdf3dc;
  --shadow:0 1px 2px rgba(23,20,15,.05),0 10px 30px -12px rgba(23,20,15,.16);
  --shadow2:0 18px 40px -18px rgba(196,58,28,.45);
  --r:18px;--display:'Outfit','Inter',system-ui,sans-serif;
}
@media (prefers-color-scheme:dark){:root{
  --bg:#0e0d0c;--card:#191816;--ink:#f5f2ed;--ink2:#bdb6ac;--ink3:#7f786f;--line:#2a2724;--chip:#24221f;
  --brandsoft:#2b1710;--brandink:#ff8a63;--ok:#52c98d;--oksoft:#12281c;--gold:#e7b75a;--goldsoft:#2a2112;
  --shadow:0 1px 2px rgba(0,0,0,.4),0 10px 30px -12px rgba(0,0,0,.6);
}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit}
button{font:inherit;color:inherit;cursor:pointer}
img{display:block}
.marca{font-family:var(--display);font-weight:800;letter-spacing:-.03em}
.toast{position:fixed;left:50%;bottom:calc(24px + env(safe-area-inset-bottom));transform:translate(-50%,20px);opacity:0;background:var(--ink);color:var(--bg);padding:12px 18px;border-radius:999px;font-size:14px;font-weight:600;pointer-events:none;transition:.25s ease;z-index:50;white-space:nowrap;box-shadow:var(--shadow)}
.toast.on{opacity:1;transform:translate(-50%,0)}
.selo-off{background:#137a46;color:#fff;font-weight:700;font-size:12px;padding:3px 8px;border-radius:999px;letter-spacing:.01em}
.aviso-afiliado{max-width:1100px;margin:0 auto;padding:8px 20px calc(36px + env(safe-area-inset-bottom));color:var(--ink3);font-size:12px;line-height:1.6;text-align:center}
.aviso-afiliado b{color:var(--ink2);font-weight:600}
`;

/* preço com centavos menores, como nas boas lojas: R$ 89,90 */
function precoHTML(txt) {
  const b = precoBonito(txt);
  const m = String(b).match(/^R\$ ([\d.]+),(\d{2})$/);
  if (!m) return esc(b || "consulte");
  return `<small>R$</small>${esc(m[1])}<small>,${esc(m[2])}</small>`;
}
function nomeLoja(o) { return LOJAS[o.loja] ? LOJAS[o.loja].nome : "Loja"; }
function jsonLd(obj) {
  return `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, "\\u003c")}</script>`;
}
/* de qual rede a pessoa chegou: /ig e /tt na bio levam ?de=instagram/tiktok */
const REDES_ORIGEM = ["instagram", "tiktok", "telegram", "whatsapp"];
function origemVisita(url) {
  const d = String(url.searchParams.get("de") || "").toLowerCase();
  return REDES_ORIGEM.includes(d) ? d : "";
}
function ofertasVisiveis(e) {
  return e.ofertas.filter((o) => {
    if (o.status !== "ativa" || !o.link) return false;
    if (o.validade && o.validade < agora() - 86400000) return false;
    return true;
  });
}
/* prova social que vem da própria Shopee (o garimpeiro guarda vendas e nota) */
function milhar(n) {
  if (n >= 1000) return (Math.round(n / 100) / 10).toString().replace(".", ",").replace(/,0$/, "") + " mil";
  return String(n);
}
function provaSocial(o) {
  const d = o.detalhes || {};
  const v = Number(d.vendas) || 0, nt = Number(d.nota) || 0;
  const p = [];
  if (nt >= 4) p.push("★ " + nt.toFixed(1).replace(".", ","));
  if (v >= 50) p.push(milhar(v) + " vendidos");
  return p.join(" · ");
}
function prazoTexto(o) {
  if (!o.validade) return "";
  const faltam = o.validade - agora();
  if (faltam <= 0) return "último dia";
  const horas = Math.round(faltam / 3600000);
  if (horas <= 48) return "acaba em " + Math.max(horas, 1) + "h";
  return "";
}

/* script compartilhado: copiar cupom, compartilhar e o aviso que some sozinho */
const JS_PUBLICO = `
function toast(t){var x=document.getElementById("toast");x.textContent=t;x.classList.add("on");clearTimeout(x._t);x._t=setTimeout(function(){x.classList.remove("on");},2200);}
function copiarTexto(t,ok){
  if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(function(){toast(ok);}).catch(function(){toast("Não deu para copiar");});}
  else toast("Não deu para copiar");
}
(function(){
  var de="";
  try{de=new URLSearchParams(location.search).get("de")||"";if(de)sessionStorage.setItem("garimpo_de",de);else de=sessionStorage.getItem("garimpo_de")||"";}catch(e){}
  if(["instagram","tiktok","telegram","whatsapp"].indexOf(de)<0)return;
  var as=document.querySelectorAll('a[href^="/ir/"]');
  for(var i=0;i<as.length;i++){var h=as[i].getAttribute("href");as[i].setAttribute("href",h.split("?")[0]+"?c="+de);}
})();
document.addEventListener("click",function(ev){
  var c=ev.target.closest("[data-cupom]");
  if(c){ev.preventDefault();copiarTexto(c.getAttribute("data-cupom"),"Cupom "+c.getAttribute("data-cupom")+" copiado");return;}
  var s=ev.target.closest("[data-url]");
  if(s){
    ev.preventDefault();
    var d={title:s.getAttribute("data-nome"),text:s.getAttribute("data-nome"),url:s.getAttribute("data-url")};
    if(navigator.share)navigator.share(d).catch(function(){});
    else copiarTexto(d.url,"Link copiado");
  }
});
`;

async function renderVitrine(env, catSlug, ordem, de = "") {
  const e = await ler(env);
  const cats = e.categorias.filter((c) => c.ativa);
  const atual = cats.find((c) => c.slug === catSlug);
  const origem = e.config.origem || "https://garimpo.diegoperes777.workers.dev";

  const todas = ofertasVisiveis(e);
  let visiveis = todas.filter((o) => !catSlug || o.categoria === catSlug);
  const cliquesVit = cliquesPorOferta(e);
  /* as 3 mais clicadas ganham o selo "em alta" (só com procura de verdade) */
  const emAlta = new Set(todas.filter((o) => (cliquesVit[o.id] || 0) >= 5)
    .sort((a, b) => cliquesVit[b.id] - cliquesVit[a.id]).slice(0, 3).map((o) => o.id));

  if (ordem === "desconto") {
    visiveis.sort((a, b) => descontoPct(b) - descontoPct(a) || b.criado_em - a.criado_em);
  } else if (ordem === "preco") {
    visiveis.sort((a, b) => (precoNumero(a.preco) || 1e9) - (precoNumero(b.preco) || 1e9));
  } else if (ordem === "procurados") {
    visiveis.sort((a, b) => (cliquesVit[b.id] || 0) - (cliquesVit[a.id] || 0) || b.criado_em - a.criado_em);
  } else {
    visiveis.sort((a, b) => (b.destaque ? 1 : 0) - (a.destaque ? 1 : 0) || b.criado_em - a.criado_em);
  }

  const destaque = !ordem ? visiveis.find((o) => o.destaque) : null;
  const lista = destaque ? visiveis.filter((o) => o !== destaque) : visiveis;
  const contaCat = (slug) => todas.filter((o) => o.categoria === slug).length;

  const chips = [
    `<a class="chip ${catSlug ? "" : "on"}" href="/">Todas <i>${todas.length}</i></a>`,
    ...cats.filter((c) => contaCat(c.slug) || c.slug === catSlug)
      .map((c) => `<a class="chip ${catSlug === c.slug ? "on" : ""}" href="/c/${esc(c.slug)}">${esc(c.nome)} <i>${contaCat(c.slug)}</i></a>`),
  ].join("");

  const base = catSlug ? "/c/" + encodeURIComponent(catSlug) : "/";
  const ordens = [["", "Recentes"], ["procurados", "Mais procurados"], ["desconto", "Maior desconto"], ["preco", "Menor preço"]]
    .map(([v, r]) => `<a class="ord ${ordem === v || (!ordem && !v) ? "on" : ""}" href="${base}${v ? "?ordem=" + v : ""}">${r}</a>`)
    .join("");

  const ultima = todas.reduce((m, o) => Math.max(m, o.consultado_em || 0, o.criado_em || 0), 0);

  function selos(o) {
    const s = [];
    if (temDescontoVerificavel(o)) s.push(`<span class="selo-off">−${descontoPct(o)}%</span>`);
    const p = prazoTexto(o);
    if (p) s.push(`<span class="selo-prazo">${ICO.relogio} ${esc(p)}</span>`);
    if (emAlta.has(o.id)) s.push(`<span class="selo-alta">🔥 em alta</span>`);
    return s.length ? `<span class="selos">${s.join("")}</span>` : "";
  }

  function cartao(o) {
    const img = linkSeguro(o.imagem);
    const det = detalhesTexto(o, 2).join(" · ");
    return `<article class="p" data-busca="${esc((o.nome + " " + (o.beneficio || "") + " " + det).toLowerCase())}">
  <a class="ft" href="/o/${esc(o.id)}" aria-label="${esc(o.nome)}">
    ${img ? `<img src="${esc(img)}" alt="${esc(o.nome)}" loading="lazy" decoding="async">` : `<span class="semfoto">sem foto</span>`}
    ${selos(o)}
    <span class="lj">${esc(nomeLoja(o))}</span>
  </a>
  <button class="sh" data-nome="${esc(o.nome)}" data-url="${esc(origem)}/o/${esc(o.id)}" aria-label="Compartilhar">${ICO.share}</button>
  <div class="in">
    <a class="nm" href="/o/${esc(o.id)}">${esc(o.nome)}</a>
    ${provaSocial(o) ? `<span class="ps">${esc(provaSocial(o))}</span>` : ""}
    <div class="pr"><b>${precoHTML(o.preco)}</b>${temDescontoVerificavel(o) ? `<s>${esc(precoBonito(o.preco_ref))}</s>` : ""}</div>
    ${o.cupom ? `<button class="cp" data-cupom="${esc(o.cupom)}">${ICO.cupom}<span>${esc(o.cupom)}</span></button>` : ""}
    <a class="cta" href="/ir/${esc(o.id)}?c=${de || "vitrine"}" rel="nofollow sponsored noopener" target="_blank">Ver na loja ${ICO.seta}</a>
  </div>
</article>`;
  }

  function heroi(o) {
    const img = linkSeguro(o.imagem);
    return `<section class="hero" data-busca="${esc((o.nome + " " + (o.beneficio || "")).toLowerCase())}">
  <a class="hft" href="/o/${esc(o.id)}">
    ${img ? `<img src="${esc(img)}" alt="${esc(o.nome)}" decoding="async" fetchpriority="high">` : `<span class="semfoto">sem foto</span>`}
    ${selos(o)}
  </a>
  <div class="hin">
    <span class="kick">${ICO.estrela} Achado do dia</span>
    <a class="hnm" href="/o/${esc(o.id)}">${esc(o.nome)}</a>
    ${o.beneficio ? `<p class="hwhy">“${esc(o.beneficio)}”</p>` : ""}
    <div class="pr big"><b>${precoHTML(o.preco)}</b>${temDescontoVerificavel(o) ? `<s>${esc(precoBonito(o.preco_ref))}</s>` : ""}</div>
    <p class="hmeta">na ${esc(nomeLoja(o))} · preço conferido em ${esc(carimbo(o.consultado_em))}</p>
    ${o.cupom ? `<button class="cp" data-cupom="${esc(o.cupom)}">${ICO.cupom}<span>Cupom ${esc(o.cupom)} · tocar para copiar</span></button>` : ""}
    <div class="hbt">
      <a class="cta" href="/ir/${esc(o.id)}?c=${de || "vitrine"}" rel="nofollow sponsored noopener" target="_blank">Ver na loja ${ICO.seta}</a>
      <button class="sec" data-nome="${esc(o.nome)}" data-url="${esc(origem)}/o/${esc(o.id)}" aria-label="Compartilhar">${ICO.share}</button>
    </div>
  </div>
</section>`;
  }

  const capa = linkSeguro((destaque && destaque.imagem) || (visiveis[0] && visiveis[0].imagem) || "");
  const titulo = "Garimpo · Achadinhos" + (atual ? " · " + atual.nome : "");
  const descricao = visiveis.length
    ? `${visiveis.length} achadinho${visiveis.length > 1 ? "s" : ""} garimpado${visiveis.length > 1 ? "s" : ""} a dedo${atual ? " em " + atual.nome : ""} — preço conferido e link direto para a loja.`
    : "Achadinhos garimpados a dedo, com preço conferido e link direto para a loja.";

  const ld = jsonLd({
    "@context": "https://schema.org", "@type": "ItemList", name: titulo,
    itemListElement: visiveis.slice(0, 30).map((o, i) => ({ "@type": "ListItem", position: i + 1, url: `${origem}/o/${o.id}`, name: o.nome })),
  });

  const redes = REDES_PUBLICAS.map((r) =>
    `<a class="rd" href="${esc(r.url)}" target="_blank" rel="noopener" aria-label="${esc(r.nome)} ${esc(r.arroba)}">${ICO[r.id]}</a>`).join("");

  return `<!DOCTYPE html>
<html lang="pt-BR"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(titulo)}</title>
<meta name="description" content="${esc(descricao)}">
<link rel="canonical" href="${esc(origem + base)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Garimpo">
<meta property="og:locale" content="pt_BR">
<meta property="og:title" content="${esc(titulo)}">
<meta property="og:description" content="${esc(descricao)}">
${capa ? `<meta property="og:image" content="${esc(capa)}">` : ""}
<meta name="twitter:card" content="${capa ? "summary_large_image" : "summary"}">
<link rel="icon" href="/icone-192.png" sizes="192x192">
<link rel="apple-touch-icon" href="/icone-192.png">
<meta name="theme-color" content="#ee4d2d" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0e0d0c" media="(prefers-color-scheme: dark)">
${FONTES_PUBLICAS}
${ld}
<style>${CSS_PUBLICO}
.capa{position:relative;overflow:hidden;background:radial-gradient(120% 90% at 0% 0%,#ff8a52 0%,#ee4d2d 45%,#b9341a 100%);color:#fff;padding:calc(22px + env(safe-area-inset-top)) 20px 64px}
.capa:after{content:"";position:absolute;right:-60px;top:-80px;width:260px;height:260px;border-radius:50%;background:radial-gradient(circle,rgba(255,255,255,.22),rgba(255,255,255,0) 70%)}
.capa .ct{max-width:1100px;margin:0 auto;position:relative;z-index:1}
.perfil{display:flex;align-items:center;gap:14px}
.perfil img{width:58px;height:58px;border-radius:18px;background:#fff;padding:5px;box-shadow:0 8px 22px -8px rgba(0,0,0,.35)}
.capa h1{margin:0;font-size:30px;line-height:1}
.capa .lema{margin:6px 0 0;font-size:13px;opacity:.92;letter-spacing:.02em}
.capa .stat{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px;align-items:center}
.capa .pill{background:rgba(255,255,255,.16);backdrop-filter:blur(6px);border:1px solid rgba(255,255,255,.22);padding:6px 11px;border-radius:999px;font-size:12px;font-weight:600}
.redes{display:flex;gap:8px;margin-left:auto}
.rd{width:36px;height:36px;border-radius:50%;display:grid;place-items:center;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.22);color:#fff}
.barra{position:sticky;top:0;z-index:10;margin-top:-44px;padding:0 12px}
.barra .ct{max-width:1100px;margin:0 auto;background:color-mix(in srgb,var(--card) 88%,transparent);backdrop-filter:saturate(1.6) blur(14px);-webkit-backdrop-filter:saturate(1.6) blur(14px);border:1px solid var(--line);border-radius:22px;padding:10px;box-shadow:var(--shadow);transition:border-radius .2s}
.busca{position:relative}
.busca svg{position:absolute;left:14px;top:50%;transform:translateY(-50%);color:var(--ink3)}
.busca input{width:100%;padding:12px 14px 12px 42px;border:1px solid var(--line);border-radius:14px;font:inherit;font-size:16px;background:var(--bg);color:var(--ink);outline:none;transition:border-color .15s,box-shadow .15s}
.busca input:focus{border-color:var(--brand);box-shadow:0 0 0 4px color-mix(in srgb,var(--brand) 18%,transparent)}
.rolar{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;padding-top:10px}
.rolar::-webkit-scrollbar{display:none}
.chip,.ord{flex:0 0 auto;padding:8px 13px;border-radius:999px;background:var(--chip);color:var(--ink);text-decoration:none;font-size:13.5px;font-weight:500;white-space:nowrap;transition:background .15s,color .15s}
.chip i{font-style:normal;opacity:.55;font-size:12px;margin-left:2px}
.chip.on{background:var(--ink);color:var(--bg)}
.chip.on i{opacity:.7}
.ord{background:transparent;color:var(--ink2);padding:6px 10px;font-size:12.5px}
.ord.on{color:var(--brandink);background:var(--brandsoft);font-weight:600}
main{max-width:1100px;margin:0 auto;padding:16px 12px 8px}
.hero{display:grid;background:var(--card);border-radius:24px;overflow:hidden;box-shadow:var(--shadow);margin-bottom:16px;border:1px solid var(--line)}
.hft{position:relative;display:block;background:#fff;aspect-ratio:4/3}
.hft img{width:100%;height:100%;object-fit:contain}
.hin{padding:18px 18px 20px}
.kick{display:inline-flex;align-items:center;gap:6px;background:var(--goldsoft);color:var(--gold);font-weight:700;font-size:12px;letter-spacing:.06em;text-transform:uppercase;padding:6px 10px;border-radius:999px}
.hnm{display:block;font-family:var(--display);font-weight:700;font-size:23px;line-height:1.15;letter-spacing:-.02em;margin:12px 0 8px;text-decoration:none}
.hwhy{margin:0 0 12px;color:var(--ink2);font-size:14.5px;line-height:1.5}
.hmeta{margin:6px 0 0;color:var(--ink3);font-size:12px}
.hbt{display:flex;gap:8px;margin-top:14px}
.hbt .cta{flex:1;padding:15px}
.sec{flex:0 0 auto;width:52px;border:1px solid var(--line);background:var(--card);border-radius:14px;display:grid;place-items:center;color:var(--ink)}
@media (min-width:720px){.hero{grid-template-columns:1.05fr 1fr}.hft{aspect-ratio:auto;min-height:340px}.hin{padding:32px;align-self:center}.hnm{font-size:30px}}
.grade{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
@media (min-width:720px){.grade{grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}}
@media (min-width:1000px){.grade{grid-template-columns:repeat(4,minmax(0,1fr))}}
.p{position:relative;background:var(--card);border-radius:var(--r);overflow:hidden;display:flex;flex-direction:column;box-shadow:var(--shadow);border:1px solid var(--line);transition:transform .2s ease,box-shadow .2s ease;animation:sobe .45s ease both}
.p:hover{transform:translateY(-2px)}
@keyframes sobe{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
.ft{position:relative;display:block;aspect-ratio:1/1;background:#fff}
.ft img{width:100%;height:100%;object-fit:contain}
.semfoto{width:100%;height:100%;display:grid;place-items:center;color:var(--ink3);font-size:12px;background:var(--chip)}
.selos{position:absolute;left:8px;top:8px;display:flex;flex-direction:column;align-items:flex-start;gap:5px}
.selo-alta{display:inline-flex;align-items:center;gap:3px;background:#fff;color:#c43a1c;font-size:11px;font-weight:700;padding:3px 8px;border-radius:999px;box-shadow:0 1px 4px rgba(0,0,0,.12)}
.ps{font-size:11.5px;color:var(--gold);font-weight:600;margin-top:-2px}
.selo-prazo{display:inline-flex;align-items:center;gap:4px;background:#17140f;color:#fff;font-size:11px;font-weight:600;padding:3px 8px;border-radius:999px}
.lj{position:absolute;left:8px;bottom:8px;background:rgba(255,255,255,.92);color:#5c574f;font-size:10.5px;font-weight:600;padding:3px 8px;border-radius:999px;border:1px solid #eee}
.sh{position:absolute;right:8px;top:8px;width:34px;height:34px;border-radius:50%;border:0;background:rgba(255,255,255,.92);color:#17140f;display:grid;place-items:center;box-shadow:0 2px 8px rgba(0,0,0,.12)}
.in{padding:10px 12px 12px;display:flex;flex-direction:column;gap:6px;flex:1}
.nm{font-size:13.5px;font-weight:500;line-height:1.3;text-decoration:none;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:2.6em}
.pr{display:flex;align-items:baseline;flex-wrap:wrap;gap:2px 8px}
.pr b{font-family:var(--display);font-size:21px;font-weight:700;letter-spacing:-.02em;color:var(--ink)}
.pr b small{font-size:.6em;font-weight:600}
.pr b small:first-child{margin-right:2px}
.pr s{color:var(--ink3);font-size:12px}
.pr.big b{font-size:34px;color:var(--brandink)}
.pr.big s{font-size:14px}
.cp{display:inline-flex;align-items:center;gap:6px;align-self:flex-start;border:1px dashed var(--brand);background:var(--brandsoft);color:var(--brandink);border-radius:10px;padding:5px 9px;font-size:12px;font-weight:700;letter-spacing:.02em}
.hin .cp{margin-top:12px;padding:9px 12px;font-size:13px}
.cta{margin-top:auto;display:flex;align-items:center;justify-content:center;gap:6px;background:linear-gradient(180deg,var(--brand2),var(--brand));color:#fff;text-decoration:none;padding:11px 10px;border-radius:12px;font-size:14px;font-weight:700;box-shadow:var(--shadow2);transition:filter .15s,transform .1s}
.cta:active{transform:scale(.98)}
.cta:hover{filter:brightness(1.05)}
.vazio{background:var(--card);border:1px dashed var(--line);border-radius:var(--r);padding:36px 20px;text-align:center;color:var(--ink2);grid-column:1/-1}
.vazio b{display:block;color:var(--ink);font-family:var(--display);font-size:18px;margin-bottom:4px}
.tg{max-width:1100px;margin:20px auto 0;padding:0 12px}
.tg a{display:flex;align-items:center;gap:14px;background:var(--card);border:1px solid var(--line);border-radius:20px;padding:16px;text-decoration:none;box-shadow:var(--shadow)}
.tg .ic{width:44px;height:44px;border-radius:14px;background:#229ED9;color:#fff;display:grid;place-items:center;flex:0 0 auto}
.tg b{display:block;font-size:15px}
.tg span{color:var(--ink2);font-size:13px}
.tg .ir{margin-left:auto;color:var(--ink3)}
.subir{position:fixed;right:16px;bottom:calc(20px + env(safe-area-inset-bottom));width:46px;height:46px;border-radius:50%;border:1px solid var(--line);background:var(--card);color:var(--ink);display:grid;place-items:center;box-shadow:var(--shadow);opacity:0;transform:translateY(10px);pointer-events:none;transition:.25s}
.subir.on{opacity:1;transform:none;pointer-events:auto}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style></head><body>
<header class="capa">
  <div class="ct">
    <div class="perfil">
      <img src="/icone-192.png" alt="Garimpo" width="58" height="58">
      <div>
        <h1 class="marca">Garimpo</h1>
        <p class="lema">${atual ? esc(atual.nome) : "achadinhos garimpados todo dia"}</p>
      </div>
    </div>
    <div class="stat">
      <span class="pill">${visiveis.length} oferta${visiveis.length === 1 ? "" : "s"} no ar</span>
      ${ultima ? `<span class="pill">atualizado ${esc(carimbo(ultima))}</span>` : ""}
      <span class="redes">${redes}</span>
    </div>
  </div>
</header>
<div class="barra"><div class="ct">
  <label class="busca">${ICO.busca}<input type="search" id="q" placeholder="O que você está procurando?" autocomplete="off" enterkeyhint="search" aria-label="Buscar"></label>
  <nav class="rolar" aria-label="Categorias">${chips}</nav>
  <nav class="rolar" aria-label="Ordenar">${ordens}</nav>
</div></div>
<main id="lista">
  ${destaque ? heroi(destaque) : ""}
  <div class="grade" id="grade">
    ${lista.map(cartao).join("") || (destaque ? "" : `<div class="vazio"><b>Nada por aqui agora</b>Novos achados chegam todo dia. Volte mais tarde!</div>`)}
  </div>
</main>
<div class="tg"><a href="https://t.me/ogarimpobr" target="_blank" rel="noopener">
  <span class="ic">${ICO.telegram}</span>
  <span><b>Receba os achados primeiro</b><span>Entre no canal @ogarimpobr no Telegram</span></span>
  <span class="ir">${ICO.seta}</span>
</a></div>
<footer class="aviso-afiliado">
  <b>Transparência:</b> os links são de afiliado — eu recebo uma comissão pelas compras feitas por aqui, sem custo a mais para você.
  Preço, frete e disponibilidade são confirmados na página da própria loja.
</footer>
<button class="subir" id="subir" aria-label="Voltar ao topo">${ICO.topo}</button>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script>${JS_PUBLICO}
var q=document.getElementById("q"),lista=document.getElementById("lista"),grade=document.getElementById("grade");
q.addEventListener("input",function(){
  var t=q.value.toLowerCase().trim(),n=0,cards=lista.querySelectorAll("[data-busca]");
  for(var i=0;i<cards.length;i++){
    var ok=!t||cards[i].getAttribute("data-busca").indexOf(t)>=0;
    cards[i].style.display=ok?"":"none";
    if(ok)n++;
  }
  var v=document.getElementById("nada");
  if(!n&&!v){var d=document.createElement("div");d.id="nada";d.className="vazio";d.innerHTML="<b>Nada com esse nome</b>Tente outra palavra ou veja todas as categorias.";grade.appendChild(d);}
  if(n&&v)v.remove();
});
var subir=document.getElementById("subir");
addEventListener("scroll",function(){subir.classList.toggle("on",scrollY>700);},{passive:true});
subir.onclick=function(){scrollTo({top:0,behavior:"smooth"});};
</script>
</body></html>`;
}

async function renderOferta(env, id, de = "") {
  const e = await ler(env);
  const o = e.ofertas.find((x) => x.id === id);
  const origem = e.config.origem || "https://garimpo.diegoperes777.workers.dev";
  if (!o || o.status !== "ativa" || !o.link) {
    const outras = ofertasVisiveis(e).sort((a, b) => b.criado_em - a.criado_em).slice(0, 4);
    return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Oferta encerrada · Garimpo</title>
<meta name="robots" content="noindex">
${FONTES_PUBLICAS}
<style>${CSS_PUBLICO}
.fim{max-width:520px;margin:0 auto;padding:64px 20px 24px;text-align:center}
.fim img{width:64px;height:64px;border-radius:18px;margin:0 auto 18px}
.fim h1{font-family:var(--display);font-size:26px;margin:0 0 8px;letter-spacing:-.02em}
.fim p{color:var(--ink2);margin:0 0 22px}
.fim a.b{display:inline-flex;gap:6px;align-items:center;background:var(--brand);color:#fff;text-decoration:none;padding:13px 20px;border-radius:14px;font-weight:700}
.mini{max-width:520px;margin:10px auto 40px;padding:0 16px;display:grid;gap:8px}
.mini a{display:flex;gap:12px;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:10px;text-decoration:none}
.mini img{width:56px;height:56px;border-radius:12px;object-fit:contain;background:#fff}
.mini b{font-size:14px;font-weight:500}
.mini span{display:block;font-family:var(--display);font-weight:700;color:var(--brandink)}
</style></head><body>
<div class="fim"><img src="/icone-192.png" alt=""><h1>Essa oferta saiu do ar</h1>
<p>O preço mudou ou o produto acabou. Mas tem achado novo esperando por você.</p>
<a class="b" href="/">Ver os achadinhos de agora ${ICO.seta}</a></div>
${outras.length ? `<div class="mini">${outras.map((x) => `<a href="/o/${esc(x.id)}">${linkSeguro(x.imagem) ? `<img src="${esc(linkSeguro(x.imagem))}" alt="" loading="lazy">` : ""}<div><b>${esc(x.nome)}</b><span>${esc(precoBonito(x.preco))}</span></div></a>`).join("")}</div>` : ""}
</body></html>`;
  }
  const img = linkSeguro(o.imagem);
  const det = detalhesTexto(o, 8);
  const temDesc = temDescontoVerificavel(o);
  const cat = e.categorias.find((c) => c.slug === o.categoria);
  const loja = nomeLoja(o);
  const desc = [o.beneficio || o.problema || "", precoBonito(o.preco) + " na " + loja].filter(Boolean).join(" · ");
  const prazo = prazoTexto(o);
  const vistas = new Set([o.id]);
  const relacionadas = [];
  for (const x of ofertasVisiveis(e).sort((a, b) => (b.categoria === o.categoria) - (a.categoria === o.categoria) || b.criado_em - a.criado_em)) {
    if (vistas.has(x.id)) continue;
    vistas.add(x.id);
    relacionadas.push(x);
    if (relacionadas.length >= 4) break;
  }
  const preco = precoNumero(o.preco);
  const ld = jsonLd({
    "@context": "https://schema.org", "@type": "Product", name: o.nome,
    ...(img ? { image: [img] } : {}),
    description: o.beneficio || o.problema || o.nome,
    ...(cat ? { category: cat.nome } : {}),
    offers: {
      "@type": "Offer", url: `${origem}/o/${o.id}`, priceCurrency: "BRL",
      ...(preco ? { price: preco.toFixed(2) } : {}),
      availability: "https://schema.org/InStock",
      seller: { "@type": "Organization", name: loja },
      ...(o.validade ? { priceValidUntil: new Date(o.validade).toISOString().slice(0, 10) } : {}),
    },
  });

  return `<!DOCTYPE html>
<html lang="pt-BR"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(o.nome)} · Garimpo</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(origem)}/o/${esc(o.id)}">
<meta property="og:type" content="product">
<meta property="og:site_name" content="Garimpo">
<meta property="og:locale" content="pt_BR">
<meta property="og:title" content="${esc(o.nome)} — ${esc(precoBonito(o.preco))}">
<meta property="og:description" content="${esc(desc)}">
${img ? `<meta property="og:image" content="${esc(img)}">` : ""}
${preco ? `<meta property="product:price:amount" content="${preco.toFixed(2)}"><meta property="product:price:currency" content="BRL">` : ""}
<meta name="twitter:card" content="${img ? "summary_large_image" : "summary"}">
<link rel="icon" href="/icone-192.png" sizes="192x192">
<link rel="apple-touch-icon" href="/icone-192.png">
<meta name="theme-color" content="#f7f5f2" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0e0d0c" media="(prefers-color-scheme: dark)">
${FONTES_PUBLICAS}
${ld}
<style>${CSS_PUBLICO}
.topo{position:sticky;top:0;z-index:10;display:flex;align-items:center;gap:10px;padding:calc(10px + env(safe-area-inset-top)) 12px 10px;background:color-mix(in srgb,var(--bg) 85%,transparent);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px)}
.topo .vt{width:40px;height:40px;border-radius:50%;display:grid;place-items:center;background:var(--card);border:1px solid var(--line);text-decoration:none}
.topo .tt{display:flex;align-items:center;gap:8px;text-decoration:none;min-width:0}
.topo .tt img{width:28px;height:28px;border-radius:9px}
.topo .tt b{font-size:17px}
.topo .tt span{color:var(--ink3);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.topo .sh{margin-left:auto;width:40px;height:40px;border-radius:50%;display:grid;place-items:center;background:var(--card);border:1px solid var(--line)}
.pag{max-width:1040px;margin:0 auto;padding:4px 12px 140px;display:grid;gap:16px}
@media (min-width:820px){.pag{grid-template-columns:1fr 1fr;align-items:start;padding-top:16px}.vit{position:sticky;top:72px}}
.vit{position:relative;background:#fff;border-radius:24px;overflow:hidden;border:1px solid var(--line);aspect-ratio:1/1;box-shadow:var(--shadow)}
.vit img{width:100%;height:100%;object-fit:contain}
.vit .selo-off{position:absolute;left:14px;top:14px;font-size:14px;padding:6px 12px}
.inf{padding:4px 4px 0}
.migalha{display:flex;gap:6px;align-items:center;font-size:12px;color:var(--ink3);margin-bottom:8px}
.migalha a{text-decoration:none;color:var(--ink2);font-weight:500}
h1{font-family:var(--display);font-size:26px;line-height:1.15;letter-spacing:-.02em;margin:0 0 14px;font-weight:700}
.precobox{background:var(--card);border:1px solid var(--line);border-radius:20px;padding:16px 18px;box-shadow:var(--shadow)}
.precobox .de{color:var(--ink3);font-size:14px}
.precobox .de s{margin-right:6px}
.precobox .por{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.precobox .por b{font-family:var(--display);font-size:40px;font-weight:700;letter-spacing:-.03em;color:var(--brandink);line-height:1.05}
.precobox .por b small{font-size:.5em;font-weight:600}
.precobox .por b small:first-child{margin-right:3px}
.precobox .meta{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.etq{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:600;padding:5px 10px;border-radius:999px;background:var(--chip);color:var(--ink2)}
.etq.ok{background:var(--oksoft);color:var(--ok)}
.etq.al{background:var(--brandsoft);color:var(--brandink)}
.etq.gd{background:var(--goldsoft);color:var(--gold)}
.cupao{display:flex;align-items:center;gap:12px;width:100%;margin-top:12px;border:1.5px dashed var(--brand);background:var(--brandsoft);color:var(--brandink);border-radius:16px;padding:12px 14px;text-align:left}
.cupao b{font-family:var(--display);font-size:18px;letter-spacing:.06em;display:block}
.cupao small{font-size:12px;opacity:.85}
.cupao .ac{margin-left:auto;font-weight:700;font-size:13px}
.porque{position:relative;margin:16px 0 0;background:var(--card);border:1px solid var(--line);border-radius:20px;padding:18px 18px 16px 18px}
.porque .q{position:absolute;top:-14px;left:16px;width:30px;height:30px;border-radius:50%;background:var(--brand);color:#fff;display:grid;place-items:center;font-family:Georgia,serif;font-size:22px;line-height:1;padding-top:6px}
.porque small{display:block;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--brandink);margin-bottom:6px}
.porque p{margin:0;font-size:15.5px;line-height:1.55}
.porque .prob{color:var(--ink2);font-size:14px;margin-top:8px}
.ficha{margin-top:16px;background:var(--card);border:1px solid var(--line);border-radius:20px;overflow:hidden}
.ficha h2,.rel h2{font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink3);margin:0;padding:14px 18px 6px;font-weight:700}
.ficha dl{margin:0;padding:0 18px 8px}
.ficha div{display:flex;justify-content:space-between;gap:16px;padding:11px 0;border-top:1px solid var(--line);font-size:14px}
.ficha div:first-child{border-top:0}
.ficha dt{color:var(--ink2)}
.ficha dd{margin:0;font-weight:600;text-align:right}
.conf{display:flex;gap:10px;align-items:flex-start;margin-top:16px;color:var(--ink2);font-size:13px;line-height:1.5;padding:0 4px}
.conf svg{flex:0 0 auto;color:var(--ok);margin-top:2px}
.rel{grid-column:1/-1;margin-top:8px}
.rel h2{padding:0 4px 10px}
.rel .gr{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
@media (min-width:820px){.rel .gr{grid-template-columns:repeat(4,minmax(0,1fr))}}
.rel a{background:var(--card);border:1px solid var(--line);border-radius:16px;overflow:hidden;text-decoration:none;display:block}
.rel img,.rel .semfoto{width:100%;aspect-ratio:1/1;object-fit:contain;background:#fff}
.rel .semfoto{display:grid;place-items:center;color:var(--ink3);font-size:12px;background:var(--chip)}
.rel span{display:block;padding:8px 10px 0;font-size:13px;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.rel b{display:block;padding:4px 10px 10px;font-family:var(--display);font-size:17px}
.dock{position:fixed;left:0;right:0;bottom:0;z-index:20;padding:10px 12px calc(10px + env(safe-area-inset-bottom));background:color-mix(in srgb,var(--card) 90%,transparent);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);border-top:1px solid var(--line)}
.dock .ct{max-width:1040px;margin:0 auto;display:flex;align-items:center;gap:12px}
.dock .vl{min-width:0}
.dock .vl small{display:block;color:var(--ink3);font-size:11px}
.dock .vl b{font-family:var(--display);font-size:22px;letter-spacing:-.02em}
.dock .vl b small{display:inline;font-size:.55em;color:inherit}
.dock .cta{margin-left:auto;flex:1;max-width:340px;display:flex;align-items:center;justify-content:center;gap:8px;background:linear-gradient(180deg,var(--brand2),var(--brand));color:#fff;text-decoration:none;padding:15px 18px;border-radius:16px;font-size:16px;font-weight:700;box-shadow:var(--shadow2)}
.dock .cta:active{transform:scale(.98)}
</style></head><body>
<header class="topo">
  <a class="vt" href="${cat ? "/c/" + esc(cat.slug) : "/"}" aria-label="Voltar">${ICO.voltar}</a>
  <a class="tt" href="/"><img src="/icone-192.png" alt=""><b class="marca">Garimpo</b><span>${esc(cat ? cat.nome : "Achadinhos")}</span></a>
  <button class="sh" data-nome="${esc(o.nome)}" data-url="${esc(origem)}/o/${esc(o.id)}" aria-label="Compartilhar">${ICO.share}</button>
</header>
<div class="pag">
  <div class="vit">
    ${img ? `<img src="${esc(img)}" alt="${esc(o.nome)}" fetchpriority="high">` : `<span class="semfoto">sem foto</span>`}
    ${temDesc ? `<span class="selo-off">−${descontoPct(o)}%</span>` : ""}
  </div>
  <div class="inf">
    <div class="migalha"><a href="/">Vitrine</a>${cat ? ` › <a href="/c/${esc(cat.slug)}">${esc(cat.nome)}</a>` : ""}</div>
    <h1>${esc(o.nome)}</h1>
    <div class="precobox">
      ${temDesc ? `<div class="de"><s>${esc(precoBonito(o.preco_ref))}</s>preço de referência</div>` : ""}
      <div class="por"><b>${precoHTML(o.preco)}</b>${temDesc ? `<span class="selo-off">${descontoPct(o)}% OFF</span>` : ""}</div>
      <div class="meta">
        <span class="etq">na ${esc(loja)}</span>
        <span class="etq ok">${ICO.escudo} preço conferido ${esc(carimbo(o.consultado_em))}</span>
        ${prazo ? `<span class="etq al">${ICO.relogio} ${esc(prazo)}</span>` : ""}
        ${provaSocial(o) ? `<span class="etq gd">${esc(provaSocial(o))} na ${esc(loja)}</span>` : ""}
        ${cliquesDaOferta(e, o.id) >= 10 ? `<span class="etq">🔥 ${milhar(cliquesDaOferta(e, o.id))} pessoas já foram ver</span>` : ""}
      </div>
      ${o.cupom ? `<button class="cupao" data-cupom="${esc(o.cupom)}">${ICO.cupom}<span><small>Cupom de desconto</small><b>${esc(o.cupom)}</b></span><span class="ac">Copiar</span></button>` : ""}
    </div>
    ${o.beneficio || o.problema ? `<div class="porque"><span class="q">“</span><small>Por que eu indico</small>
      ${o.beneficio ? `<p>${esc(o.beneficio)}</p>` : ""}
      ${o.problema ? `<p class="${o.beneficio ? "prob" : ""}">${esc(o.problema)}</p>` : ""}</div>` : ""}
    ${det.length ? `<section class="ficha"><h2>Ficha do produto</h2><dl>${det.map((d) => {
      const i = d.indexOf(":");
      return `<div><dt>${esc(d.slice(0, i))}</dt><dd>${esc(d.slice(i + 1).trim())}</dd></div>`;
    }).join("")}</dl></section>` : ""}
    <p class="conf">${ICO.escudo}<span>Você compra direto na ${esc(loja)}, com a garantia e a entrega dela. Frete e estoque aparecem lá, antes de pagar.</span></p>
  </div>
  ${relacionadas.length ? `<section class="rel"><h2>Você também pode gostar</h2><div class="gr">${relacionadas.map((x) => {
      const fx = linkSeguro(x.imagem);
      return `<a href="/o/${esc(x.id)}">${fx ? `<img src="${esc(fx)}" alt="" loading="lazy">` : `<span class="semfoto">sem foto</span>`}<span>${esc(x.nome)}</span><b>${esc(precoBonito(x.preco))}</b></a>`;
    }).join("")}</div></section>` : ""}
</div>
<footer class="aviso-afiliado">
  <b>Transparência:</b> link de afiliado — eu recebo uma comissão pelas compras feitas por aqui, sem custo a mais para você.
</footer>
<div class="dock"><div class="ct">
  <div class="vl"><small>${temDesc ? "de " + esc(precoBonito(o.preco_ref)) + " por" : "preço na loja"}</small><b>${precoHTML(o.preco)}</b></div>
  <a class="cta" href="/ir/${esc(o.id)}?c=${de || "pagina"}" rel="nofollow sponsored noopener" target="_blank">Ver na ${esc(loja)} ${ICO.seta}</a>
</div></div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script>${JS_PUBLICO}</script>
</body></html>`;
}

/* ---------- para o Google achar as ofertas ---------- */
async function renderSitemap(env, origem) {
  const e = await ler(env);
  const urls = [origem + "/"]
    .concat(e.categorias.filter((c) => c.ativa).map((c) => origem + "/c/" + encodeURIComponent(c.slug)))
    .concat(ofertasVisiveis(e).map((o) => origem + "/o/" + encodeURIComponent(o.id)));
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls.map((u) => `  <url><loc>${esc(u)}</loc></url>`).join("\n") + `\n</urlset>\n`;
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600" } });
}
function robots(origem) {
  return new Response(`User-agent: *\nAllow: /\nDisallow: /app\nDisallow: /api/\nDisallow: /ir/\nDisallow: /setup\nSitemap: ${origem}/sitemap.xml\n`,
    { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=86400" } });
}

/* =======================================================================
   PAINEL NO CELULAR  —  /app?k=<chave>
   ======================================================================= */

function renderPainel() {
  return `<!DOCTYPE html>
<html lang="pt-BR"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Garimpo</title>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Outfit:wght@600;700;800&display=swap">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#ee4d2d">
<meta name="mobile-web-app-capable" content="yes">
<link rel="icon" href="/icone-192.png" sizes="192x192">
<link rel="apple-touch-icon" href="/icone-192.png">
<style>
:root{
  --bg:#f5f3f0;--card:#fff;--ink:#17140f;--ink2:#5c574f;--ink3:#9b958c;--line:#ece7e0;--chip:#f0ece6;--campo:#faf8f5;
  --brand:#ee4d2d;--brand2:#ff7b47;--brandink:#c43a1c;--brandsoft:#fff0ea;
  --ok:#137a46;--oksoft:#e5f5eb;--al:#8a5a00;--alsoft:#fff4dc;--no:#c3341a;--nosoft:#ffece6;--gold:#a87412;--goldsoft:#fdf3dc;
  --shadow:0 1px 2px rgba(23,20,15,.04),0 8px 24px -12px rgba(23,20,15,.14);
  --display:'Outfit','Inter',system-ui,sans-serif;
}
@media (prefers-color-scheme:dark){:root{
  --bg:#0e0d0c;--card:#191816;--ink:#f5f2ed;--ink2:#bdb6ac;--ink3:#837c73;--line:#2a2724;--chip:#24221f;--campo:#141311;
  --brandsoft:#2b1710;--brandink:#ff8a63;--ok:#52c98d;--oksoft:#12281c;--al:#e7b75a;--alsoft:#2a2112;--no:#ff8a70;--nosoft:#2e1510;--gold:#e7b75a;--goldsoft:#2a2112;
  --shadow:0 1px 2px rgba(0,0,0,.4),0 8px 24px -12px rgba(0,0,0,.6);
}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased;padding-bottom:calc(88px + env(safe-area-inset-bottom))}
button{font-family:inherit;cursor:pointer;color:inherit}
header{position:sticky;top:0;z-index:20;padding:calc(12px + env(safe-area-inset-top)) 16px 12px;background:color-mix(in srgb,var(--bg) 86%,transparent);backdrop-filter:saturate(1.5) blur(16px);-webkit-backdrop-filter:saturate(1.5) blur(16px);border-bottom:1px solid transparent;transition:border-color .2s}
header.rolou{border-bottom-color:var(--line)}
.perfil{display:flex;align-items:center;gap:12px;max-width:720px;margin:0 auto}
.perfil img{width:42px;height:42px;border-radius:13px;flex:0 0 auto;box-shadow:0 6px 16px -8px rgba(196,58,28,.6)}
h1{margin:0;font-size:22px;line-height:1.05}
.bio{margin:2px 0 0;color:var(--ink3);font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.marcanome{font-family:var(--display);font-weight:800;letter-spacing:-.03em}
main{max-width:720px;margin:0 auto;padding:6px 16px 32px;display:grid;grid-template-columns:minmax(0,1fr);gap:12px}
main>*{animation:entra .28s ease both}
@keyframes entra{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
.titulo{font-family:var(--display);font-weight:700;font-size:26px;letter-spacing:-.025em;margin:6px 2px 0;line-height:1.1}
.titulo small{display:block;font-family:Inter,system-ui,sans-serif;font-weight:500;font-size:13px;color:var(--ink3);letter-spacing:0;margin-top:4px}
.card{background:var(--card);border-radius:20px;padding:16px;border:1px solid var(--line);box-shadow:var(--shadow);min-width:0}
.card h2{margin:0 0 10px;font-size:16px;font-weight:700;display:flex;align-items:center;gap:8px;letter-spacing:-.01em}
.card h3{margin:16px 0 6px;font-size:11.5px;color:var(--ink3);text-transform:uppercase;letter-spacing:.08em;font-weight:700}
.quadro{width:100%;height:calc(100vh - 300px);min-height:420px;border:1px solid var(--line);border-radius:16px;background:var(--bg);display:block}
.minifoto{width:64px;height:64px;border-radius:14px;object-fit:contain;background:#fff;border:1px solid var(--line);flex:0 0 auto}
.item{padding:14px 0;border-top:1px solid var(--line)}
.item:first-of-type{border-top:0;padding-top:4px}
.item .topo{display:flex;gap:12px;align-items:flex-start}
.item .tit{font-size:15px;line-height:1.3}
.acoes{display:flex;gap:8px;margin-top:12px}
.acoes .b{flex:1;margin:0;width:auto;padding:10px 6px;font-size:13px}
.camp .cab{display:flex;gap:12px;align-items:flex-start}
.camp .cab .tag{flex:0 0 auto;margin-top:2px}
.camp .cab .tit{font-size:15px;line-height:1.3}
.passo{margin-top:12px;background:var(--campo);border:1px solid var(--line);border-radius:14px;padding:12px}
.passo .frase{margin:0 0 10px;font-size:13.5px;line-height:1.5;color:var(--ink2)}
.passo label{margin-top:0}
.passo .b{margin-bottom:0}
.passo .b+.b,.passo .acoes{margin-top:8px}
.passo .acoes .b,.canalpend .acoes .b{margin-top:0}
.passo .aviso{margin-top:0;margin-bottom:10px}
.canalpend{margin-top:10px;font-size:13px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px}
.canalpend .cab2{display:flex;gap:10px;align-items:center}
.canalpend .acoes{flex-wrap:wrap;margin-top:10px}
.canalpend .acoes .b{flex:1 1 auto;padding:9px 10px}
.rede-ic{width:34px;height:34px;border-radius:11px;display:grid;place-items:center;color:#fff;flex:0 0 auto}
.rede-ic.instagram{background:linear-gradient(45deg,#f9a03f,#e1306c 55%,#833ab4)}
.rede-ic.tiktok{background:#111}
.rede-ic.whatsapp{background:#25d366}
.rede-ic.telegram{background:#229ED9}
.canalpend b{font-size:14px}
.sub2{color:var(--ink3)}
details.tudo{margin-top:12px;border-top:1px solid var(--line);padding-top:10px}
details.tudo>summary{font-weight:600}
.secao{font-size:11.5px;color:var(--ink3);text-transform:uppercase;letter-spacing:.08em;font-weight:700;margin:10px 4px -2px;display:flex;align-items:center;gap:6px}
.secao span{background:var(--chip);color:var(--ink2);border-radius:999px;padding:1px 8px;font-size:11px;letter-spacing:0}
.secao:first-child{margin-top:0}
.selo{position:relative;overflow:hidden;background:radial-gradient(120% 100% at 0% 0%,#ff8a52 0%,#ee4d2d 45%,#b9341a 100%);border-radius:24px;padding:32px 20px 28px;text-align:center;color:#fff;box-shadow:0 18px 40px -18px rgba(196,58,28,.6)}
.selo:after{content:"";position:absolute;right:-70px;top:-90px;width:240px;height:240px;border-radius:50%;background:radial-gradient(circle,rgba(255,255,255,.25),rgba(255,255,255,0) 70%)}
.selo img{width:72px;height:72px;border-radius:20px;background:#fff;padding:6px;box-shadow:0 10px 24px -10px rgba(0,0,0,.4);position:relative}
.selo .nome{font-family:var(--display);font-weight:800;font-size:46px;line-height:1;letter-spacing:-.035em;margin-top:14px;position:relative}
.selo .lema{font-size:12px;letter-spacing:.16em;text-transform:uppercase;opacity:.9;margin-top:10px;position:relative}
.rede{display:flex;align-items:center;gap:12px;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:14px 14px 14px 0;margin-top:8px;text-decoration:none;color:inherit;overflow:hidden;box-shadow:var(--shadow)}
.rede .barra{width:5px;align-self:stretch;background:var(--cor);border-radius:0 6px 6px 0;flex:0 0 auto}
.rede b{display:block;font-size:15px}
.rede .sub{margin-top:2px}
.rede .seta{color:var(--ink3);font-size:22px;line-height:1;flex:0 0 auto}
.achado{background:var(--oksoft);color:var(--ok);border-radius:14px;padding:12px 14px;font-size:13.5px;line-height:1.5;margin-top:10px}
.linha{display:flex;gap:10px;align-items:center;padding:11px 0;border-top:1px solid var(--line)}
.linha:first-of-type{border-top:0}
.cresce{flex:1;min-width:0}
.tit{font-weight:600;font-size:14px}
.sub{color:var(--ink3);font-size:12.5px;margin-top:2px;line-height:1.4}
label{display:block;font-size:12.5px;font-weight:500;color:var(--ink2);margin:12px 0 5px}
input,select,textarea{width:100%;padding:12px 13px;border:1px solid var(--line);border-radius:12px;font-size:16px;font-family:inherit;background:var(--campo);color:var(--ink);outline:none;transition:border-color .15s,box-shadow .15s}
input:focus,select:focus,textarea:focus{border-color:var(--brand);box-shadow:0 0 0 4px color-mix(in srgb,var(--brand) 16%,transparent);background:var(--card)}
textarea{min-height:90px;resize:vertical}
.dupla{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}
.b{background:linear-gradient(180deg,var(--brand2),var(--brand));color:#fff;border:0;border-radius:14px;padding:13px 16px;font-size:15px;font-weight:700;width:100%;margin-top:12px;box-shadow:0 10px 22px -14px rgba(196,58,28,.8);transition:transform .1s,filter .15s,opacity .15s}
.b:active{transform:scale(.98)}
.b:disabled{opacity:.6}
.b.sec{background:var(--chip);color:var(--ink);box-shadow:none}
.b.linha2{width:auto;padding:8px 12px;font-size:13px;margin:0;border-radius:11px}
.b.perigo{background:var(--nosoft);color:var(--no);box-shadow:none}
.mini{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.tag{font-size:11px;font-weight:600;padding:3px 9px;border-radius:999px;background:var(--chip);color:var(--ink2);white-space:nowrap}
.tag.ok{background:var(--oksoft);color:var(--ok)}
.tag.al{background:var(--alsoft);color:var(--al)}
.tag.no{background:var(--nosoft);color:var(--no)}
.tag.gar{background:var(--goldsoft);color:var(--gold)}
.mini .tag{white-space:normal;line-height:1.35;max-width:100%}
.chk{display:flex;gap:10px;align-items:flex-start;margin:10px 0}
.chk input{width:22px;height:22px;flex:0 0 auto;margin-top:0;accent-color:var(--brand)}
.chk span{font-size:13.5px;line-height:1.45}
.vazio{color:var(--ink3);font-size:13.5px;padding:6px 0}
.aviso{background:var(--alsoft);color:var(--al);border-radius:14px;padding:11px 13px;font-size:13px;line-height:1.5;margin-top:10px}
.pausado{background:var(--nosoft);border-color:transparent;color:var(--no)}
.pausado .sub{color:var(--no);opacity:.85}
pre{white-space:pre-wrap;word-break:break-word;background:var(--campo);border:1px solid var(--line);border-radius:12px;padding:12px;font-size:13px;font-family:inherit;margin:6px 0 0;color:var(--ink)}
details{margin-top:8px}
summary{font-size:13.5px;color:var(--brandink);cursor:pointer;font-weight:600;padding:4px 0}
.graf{display:flex;gap:4px;align-items:flex-end;height:110px;margin:14px 0 6px}
.graf .b{flex:1;display:flex;align-items:flex-end;height:100%;background:none;box-shadow:none;padding:0;margin:0;border-radius:0}
.graf i{display:block;width:100%;background:linear-gradient(180deg,var(--brand2),var(--brand));border-radius:6px 6px 3px 3px;min-height:3px}
.graf .b.vazio i{background:var(--chip)}
.graf .b.hoje i{background:linear-gradient(180deg,#ffb38a,var(--brand2));box-shadow:0 0 0 2px var(--brandsoft)}
.legenda{display:flex;justify-content:space-between;color:var(--ink3);font-size:11px}
/* indicadores */
.kpis{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.kpi{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:14px;box-shadow:var(--shadow);text-align:left;cursor:pointer;width:100%}
.kpi small{display:block;color:var(--ink3);font-size:12px;font-weight:500}
.kpi b{display:block;font-family:var(--display);font-size:28px;font-weight:700;letter-spacing:-.03em;margin-top:4px;line-height:1.1}
.kpi .var{display:inline-block;margin-top:6px;font-size:11.5px;font-weight:700;padding:2px 7px;border-radius:999px;background:var(--chip);color:var(--ink2)}
.kpi .var.up{background:var(--oksoft);color:var(--ok)}
.kpi .var.dn{background:var(--nosoft);color:var(--no)}
.kpi.dest{background:linear-gradient(150deg,#ff8a52,#ee4d2d 55%,#c43a1c);border-color:transparent;color:#fff}
.kpi.dest small,.kpi.dest .var{color:#fff;opacity:.95}
.kpi.dest .var{background:rgba(255,255,255,.2)}
/* plano para faturar */
.plano{border-color:color-mix(in srgb,var(--gold) 35%,var(--line))}
.prog{height:7px;border-radius:7px;background:var(--chip);overflow:hidden;margin:2px 0 6px}
.prog i{display:block;height:100%;background:linear-gradient(90deg,var(--gold),#e7b75a);border-radius:7px}
.passo-l{align-items:flex-start}
.passo-l .bola{width:20px;height:20px;border-radius:50%;border:2px solid var(--line);flex:0 0 auto;margin-top:1px}
.passo-l .b{flex:0 0 auto}
/* ranking */
.rank{display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid var(--line)}
.rank:first-of-type{border-top:0}
.rank .pos{width:26px;height:26px;border-radius:50%;display:grid;place-items:center;font-weight:800;font-size:12px;background:var(--chip);color:var(--ink2);flex:0 0 auto}
.rank:nth-of-type(1) .pos{background:var(--goldsoft);color:var(--gold)}
.rank .minifoto{width:44px;height:44px;border-radius:11px}
.rank .barrinha{height:5px;border-radius:5px;background:var(--chip);margin-top:6px;overflow:hidden}
.rank .barrinha i{display:block;height:100%;background:var(--brand);border-radius:5px}
.rank .n{font-family:var(--display);font-weight:700;font-size:17px}
/* abas de ofertas */
.abas{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
.abas button{border:1px solid var(--line);background:var(--card);border-radius:14px;padding:9px 4px 8px;display:flex;flex-direction:column;align-items:center;gap:2px;position:relative;overflow:hidden}
.abas button b{font-family:var(--display);font-size:22px;line-height:1.05}
.abas button span{font-size:11.5px;font-weight:600;color:var(--ink2);white-space:nowrap}
.abas button:before{content:"";position:absolute;left:0;right:0;top:0;height:3px;background:var(--chip)}
.abas button.no:before{background:var(--no)}
.abas button.al:before{background:#e7a33c}
.abas button.ok:before{background:var(--ok)}
.abas button.on{border-color:var(--ink);box-shadow:0 0 0 1px var(--ink)}
.abas button.on.no{background:var(--nosoft)}
.abas button.on.al{background:var(--alsoft)}
.abas button.on.ok{background:var(--oksoft)}
.abas button.on.no b{color:var(--no)}.abas button.on.ok b{color:var(--ok)}.abas button.on.al b{color:var(--al)}
.nome2{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.estado{margin-top:12px;border-radius:14px;padding:11px 13px;font-size:13px;line-height:1.45;border:1px solid transparent}
.estado b{display:block;font-size:13.5px;margin-bottom:2px}
.estado ul{margin:4px 0 0;padding-left:18px}
.estado .b{margin-top:10px;padding:11px}
.estado.falta{background:var(--nosoft);color:var(--no)}
.estado.pronta{background:var(--alsoft);color:var(--al)}
.estado.pub{background:var(--oksoft);color:var(--ok)}
.estado.fora{background:var(--chip);color:var(--ink2)}
.item .rotg{display:none}
.buscando .item .rotg{display:inline-block}
.of-falta .rotg{background:var(--nosoft);color:var(--no)}
.of-prontas .rotg{background:var(--alsoft);color:var(--al)}
.of-publicadas .rotg{background:var(--oksoft);color:var(--ok)}
/* filtros e busca */
.filtros{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;margin:0 -16px;padding:0 16px}
.filtros::-webkit-scrollbar{display:none}
.filtros button{flex:0 0 auto;border:1px solid var(--line);background:var(--card);border-radius:999px;padding:8px 13px;font-size:13px;font-weight:500;white-space:nowrap}
.filtros button.on{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.filtros button i{font-style:normal;opacity:.55;margin-left:3px}
.procura{position:relative}
.procura input{padding-left:40px;background:var(--card)}
.procura svg{position:absolute;left:13px;top:50%;transform:translateY(-50%);color:var(--ink3)}
.dupla-b{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px}
.dupla-b .b{margin:0}
/* esqueleto enquanto carrega */
.skel{background:linear-gradient(90deg,var(--chip) 25%,var(--card) 50%,var(--chip) 75%);background-size:200% 100%;animation:brilho 1.2s infinite linear;border-radius:18px}
@keyframes brilho{from{background-position:200% 0}to{background-position:-200% 0}}
.carregando{display:grid;gap:12px}
/* navegação de baixo */
.nav{position:fixed;left:0;right:0;bottom:0;z-index:30;background:color-mix(in srgb,var(--card) 90%,transparent);backdrop-filter:saturate(1.6) blur(18px);-webkit-backdrop-filter:saturate(1.6) blur(18px);border-top:1px solid var(--line);padding:6px 6px calc(6px + env(safe-area-inset-bottom))}
.nav .in{max-width:720px;margin:0 auto;display:grid;grid-template-columns:repeat(5,1fr)}
.nav button{position:relative;border:0;background:none;display:flex;flex-direction:column;align-items:center;gap:3px;padding:6px 0 4px;font-size:10.5px;font-weight:600;color:var(--ink3);border-radius:14px}
.nav button svg{width:23px;height:23px}
.nav button.on{color:var(--brandink)}
.nav button.on svg{transform:translateY(-1px)}
.nav .bdg{position:absolute;top:2px;left:calc(50% + 6px);min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--brand);color:#fff;font-size:10.5px;font-weight:700;display:grid;place-items:center;border:2px solid var(--card)}
.veu{position:fixed;inset:0;z-index:40;background:rgba(10,8,6,.45);opacity:0;pointer-events:none;transition:opacity .2s}
.veu.on{opacity:1;pointer-events:auto}
.folha{position:fixed;left:0;right:0;bottom:0;z-index:41;background:var(--card);border-radius:24px 24px 0 0;padding:10px 16px calc(18px + env(safe-area-inset-bottom));transform:translateY(105%);transition:transform .28s cubic-bezier(.2,.8,.2,1);max-width:720px;margin:0 auto}
.folha.on{transform:none}
.folha .pega{width:40px;height:5px;border-radius:3px;background:var(--line);margin:0 auto 12px}
.folha .grade{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.folha button{border:1px solid var(--line);background:var(--campo);border-radius:16px;padding:14px 6px;display:flex;flex-direction:column;align-items:center;gap:6px;font-size:12.5px;font-weight:600}
.folha button svg{width:24px;height:24px;color:var(--brandink)}
.folha button.on{border-color:var(--brand);background:var(--brandsoft)}
/* aviso que some sozinho */
.toast{position:fixed;left:50%;bottom:calc(92px + env(safe-area-inset-bottom));transform:translate(-50%,16px);opacity:0;max-width:calc(100% - 32px);background:var(--ink);color:var(--bg);padding:12px 18px;border-radius:16px;font-size:14px;font-weight:600;line-height:1.4;pointer-events:none;transition:.25s ease;z-index:60;box-shadow:0 12px 30px -10px rgba(0,0,0,.4);white-space:pre-line;text-align:center}
.toast.on{opacity:1;transform:translate(-50%,0)}
.toast.erro{background:var(--no);color:#fff}
</style></head><body>
<header id="cabeca">
  <div class="perfil">
    <img src="/icone-192.png" alt="Garimpo">
    <div class="cresce">
      <h1 class="marcanome">Garimpo</h1>
      <p class="bio" id="bio">carregando…</p>
    </div>
    <button id="btpausa" class="b linha2 sec">...</button>
  </div>
</header>
<main id="app"><div class="carregando"><div class="skel" style="height:170px"></div><div class="skel" style="height:64px"></div><div class="skel" style="height:64px"></div><div class="skel" style="height:64px"></div></div></main>
<nav class="nav" id="tabs" aria-label="Telas"></nav>
<div class="veu" id="veu"></div>
<div class="folha" id="folha" role="dialog" aria-label="Mais telas"></div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script>
var REDES=[
  ["Telegram","@ogarimpobr","https://t.me/ogarimpobr","#229ED9","canal dos achadinhos"],
  ["Instagram","@versiculosamem33","https://www.instagram.com/versiculosamem33","#C13584","Versículos Amém"],
  ["TikTok","@versiculosamem","https://www.tiktok.com/@versiculosamem","#010101","Versículos Amém"]
];
var CANAIS=[["telegram","Telegram"],["vitrine","Vitrine"],["instagram","Instagram"],["tiktok","TikTok"],["whatsapp","WhatsApp"]];
var MANUAIS={instagram:1,tiktok:1,whatsapp:1};
var garimpoResultado=null, dicaPostagem=null;
var view=(["lista","marca","inicio","ofertas","campanhas","agenda","vitrine","comissoes","conexoes","ajustes"].indexOf(location.hash.slice(1))>=0)?location.hash.slice(1):"marca", S=null, editando=null, rascunho=null, abrirForm=false, detalhesPuxados={};

var K=new URLSearchParams(location.search).get("k")||"";
try{ if(K) localStorage.setItem("garimpo_k",K); else K=localStorage.getItem("garimpo_k")||""; }catch(e){}

function h(s){return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}
function el(id){return document.getElementById(id);}
function money(n){return "R$ "+(Number(n)||0).toFixed(2).replace(".",",");}

function api(rota,corpo){
  var op={method:corpo?"POST":"GET",headers:{"x-garimpo-key":K,"content-type":"application/json"}};
  if(corpo)op.body=JSON.stringify(corpo);
  return fetch(rota+"?k="+encodeURIComponent(K),op).then(function(r){
    if(r.status===403)throw new Error("SENHA");
    return r.json();
  });
}
function carregar(){
  if(!K){telaEntrar("");return Promise.resolve();}
  return api("/api/estado").then(function(d){
    if(d.erro)throw new Error(d.erro);
    S=d; pintar();
  }).catch(function(e){
    if(e.message==="SENHA"){telaEntrar("Senha incorreta. Tente de novo.");return;}
    el("app").innerHTML='<div class="card"><h2>Não consegui carregar</h2><p class="sub">'+h(e.message)+'</p></div>';
  });
}
/* aberto pelo ícone, sem senha no endereço: pede uma vez e guarda no aparelho */
function telaEntrar(msg){
  el("tabs").innerHTML="";
  el("btpausa").style.display="none";
  el("app").innerHTML='<div class="card"><h2>Entrar no Garimpo</h2>'+
    (msg?'<div class="aviso">'+h(msg)+'</div>':'<p class="sub">Digite a senha do painel. Ela fica guardada neste aparelho.</p>')+
    '<label>Senha do painel</label><input type="password" id="senha" autocomplete="current-password">'+
    '<button class="b" id="entrar">Entrar</button></div>';
  el("entrar").onclick=function(){
    var v=el("senha").value.trim();
    if(!v)return;
    K=v;
    try{localStorage.setItem("garimpo_k",v);}catch(e){}
    el("btpausa").style.display="";
    carregar();
  };
  el("senha").addEventListener("keydown",function(ev){ if(ev.key==="Enter")el("entrar").click(); });
  el("senha").focus();
}

/* ---------------- navegação ---------------- */
/* cinco atalhos embaixo, ao alcance do polegar; o resto fica no "Mais" */
var NAV=[["marca","Marca"],["inicio","Início"],["ofertas","Ofertas"],["campanhas","Campanhas"],["mais","Mais"]];
var MAIS=[["lista","Lista"],["agenda","Calendário"],["vitrine","Vitrine"],["comissoes","Comissões"],["conexoes","Conexões"],["ajustes","Ajustes"]];
/* as tarefas do servidor usam nomes antigos de tela */
var TELA={produtos:"ofertas",calendario:"agenda"};
function svg(d){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">'+d+'</svg>';}
var IC={
  marca:svg('<path d="M12 3 3 8l9 5 9-5z"/><path d="m3 13 9 5 9-5"/>'),
  inicio:svg('<path d="M4 11 12 4l8 7"/><path d="M6 10v9h12v-9"/><path d="M10 19v-5h4v5"/>'),
  ofertas:svg('<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.5"/>'),
  campanhas:svg('<path d="M4 10v4l11 5V5z"/><path d="M15 9a3 3 0 0 1 0 6"/><path d="M7 15v4"/>'),
  mais:svg('<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>'),
  lista:svg('<path d="M5 15c-1.5 1-2 3.5-2 6 2.5 0 5-.5 6-2"/><path d="M9 18 6 15c1-4 4.5-9.5 12-12-.5 7.5-6 11-10 12z"/><circle cx="14.5" cy="9.5" r="1.5"/>'),
  agenda:svg('<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>'),
  vitrine:svg('<path d="M4 9 5.5 4h13L20 9"/><path d="M4 9h16v2a3 3 0 0 1-5.3 2 3 3 0 0 1-5.4 0A3 3 0 0 1 4 11z"/><path d="M5 13v7h14v-7"/>'),
  comissoes:svg('<rect x="2" y="6" width="20" height="13" rx="3"/><circle cx="12" cy="12.5" r="2.5"/><path d="M6 10v5M18 10v5"/>'),
  conexoes:svg('<path d="M9 15 15 9"/><path d="M11 6.5 13 4.5a4 4 0 0 1 5.6 5.6L16.5 12"/><path d="M13 17.5 11 19.5a4 4 0 0 1-5.6-5.6L7.5 12"/>'),
  ajustes:svg('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>'),
  busca:'<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>'
};
var filtroOf="todas";
var REDE_IC={
  instagram:'<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg>',
  tiktok:'<svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor"><path d="M16.6 2h-3.3v13.2a2.9 2.9 0 1 1-2.9-2.9c.3 0 .6 0 .9.1V9a6.3 6.3 0 1 0 5.3 6.2V8.6a7.9 7.9 0 0 0 4.4 1.3V6.6a4.5 4.5 0 0 1-4.4-4.6z"/></svg>',
  whatsapp:'<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M12 2a10 10 0 0 0-8.6 15l-1.4 5 5.2-1.4A10 10 0 1 0 12 2zm5.3 13.9c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .2-3.3-.7-2.8-1.1-4.6-4-4.7-4.2-.1-.2-1.1-1.5-1.1-2.9s.7-2 1-2.3c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 2c.1.2.1.4 0 .5l-.4.6-.4.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.3 2.4 1.5.3.1.5.1.6-.1l.9-1.1c.2-.3.4-.2.7-.1l1.9.9c.3.1.5.2.5.3.1.2.1.7-.1 1.3z"/></svg>',
  telegram:'<svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor"><path d="M21.9 4.3 18.7 19.4c-.2 1-.9 1.3-1.8.8l-4.9-3.6-2.4 2.3c-.3.3-.5.5-1 .5l.3-5 9.2-8.3c.4-.4-.1-.6-.6-.2L6.1 13.1 1.2 11.6c-1-.3-1-1 .2-1.5L20.6 2.6c.9-.3 1.6.2 1.3 1.7z"/></svg>'
};

/* aviso que aparece embaixo e some sozinho, no lugar das caixas de alerta */
function toast(t,erro){
  var x=el("toast");if(!x)return;
  x.textContent=t;x.className="toast on"+(erro?" erro":"");
  clearTimeout(x._t);
  x._t=setTimeout(function(){x.className="toast"+(erro?" erro":"");},Math.min(7000,2200+String(t).length*35));
}
window.alert=function(t){toast(String(t==null?"":t));};

function irPara(v){
  view=TELA[v]||v;
  if(view==="lista")REDE=null;abrirForm=false;editando=null;
  fecharFolha();pintar();window.scrollTo(0,0);
}
function contaCampanhas(){
  if(!S)return 0;
  return S.campanhas.filter(function(c){return c.status==="rascunho"||(c.status!=="descartada"&&pendentesManuais(c).length);}).length;
}
function pintarTabs(){
  var emMais=MAIS.some(function(m){return m[0]===view;});
  var t=NAV.map(function(v){
    var n=0;
    if(v[0]==="inicio"&&S)n=S.tarefas.length;
    if(v[0]==="campanhas")n=contaCampanhas();
    var on=view===v[0]||(v[0]==="mais"&&emMais);
    var rot=v[1];
    if(v[0]==="mais"&&emMais){for(var i=0;i<MAIS.length;i++)if(MAIS[i][0]===view)rot=MAIS[i][1];}
    return '<button class="'+(on?"on":"")+'" data-v="'+v[0]+'" aria-label="'+h(v[1])+'">'+IC[v[0]]+'<span>'+h(rot)+'</span>'+
      (n?'<span class="bdg">'+(n>99?"99+":n)+'</span>':'')+'</button>';
  }).join("");
  el("tabs").innerHTML='<div class="in">'+t+'</div>';
  var bs=el("tabs").querySelectorAll("button");
  for(var i=0;i<bs.length;i++)bs[i].onclick=function(){
    var v=this.getAttribute("data-v");
    if(v==="mais"){abrirFolha();return;}
    irPara(v);
  };
}
function abrirFolha(){
  el("folha").innerHTML='<div class="pega"></div><div class="grade">'+MAIS.map(function(m){
    return '<button class="'+(view===m[0]?"on":"")+'" data-v="'+m[0]+'">'+IC[m[0]]+h(m[1])+'</button>';
  }).join("")+'</div>';
  var bs=el("folha").querySelectorAll("button");
  for(var i=0;i<bs.length;i++)bs[i].onclick=function(){irPara(this.getAttribute("data-v"));};
  el("veu").className="veu on";el("folha").className="folha on";
}
function fecharFolha(){
  if(el("veu"))el("veu").className="veu";
  if(el("folha"))el("folha").className="folha";
}
function pintarPausa(){
  var p=S&&S.config.pausa_total;
  var b=el("btpausa");
  b.style.display="";
  b.textContent=p?"Retomar":"Pausar tudo";
  b.className="b linha2 "+(p?"perigo":"sec");
  b.onclick=function(){
    if(!p&&!confirm("Pausar todas as publicações até você retomar?"))return;
    b.disabled=true;
    api("/api/pausa",{valor:!p}).then(function(){toast(p?"Publicações retomadas":"Tudo pausado");return carregar();});
  };
}
var TITULOS={
  ofertas:function(){
    var c={falta:0,publicadas:0};S.ofertas.forEach(function(x){var g=grupoOferta(x);if(c[g]!==undefined)c[g]++;});
    return ["Ofertas",S.ofertas.length+" no total · "+c.publicadas+" publicada"+(c.publicadas===1?"":"s")+(c.falta?" · "+c.falta+" com algo faltando":"")];},
  campanhas:function(){var n=contaCampanhas();return ["Campanhas",n?n+" esperando um passo seu":"tudo em dia"];},
  lista:function(){return ["Lista Garimpo","divulgação entre canais e grupos do Telegram"];},
  agenda:function(){return ["Calendário",S.fila.length+" na fila · hora de "+S.fuso];},
  vitrine:function(){return ["Vitrine","como o cliente vê"];},
  comissoes:function(){return ["Comissões",S.comissoes.pedidos?S.comissoes.pedidos+" pedidos importados":"importe o relatório da loja"];},
  conexoes:function(){return ["Conexões","o que está ligado de verdade"];},
  ajustes:function(){return ["Ajustes","robô, canais e categorias"];}
};
function pintar(){
  pintarTabs(); pintarPausa();
  var f={lista:vLista,inicio:vInicio,vitrine:vVitrine,ofertas:vOfertas,campanhas:vCampanhas,agenda:vAgenda,comissoes:vComissoes,marca:vMarca,conexoes:vConexoes,ajustes:vAjustes}[view];
  if(!f){view="inicio";f=vInicio;}
  var t=TITULOS[view]&&!(view==="ofertas"&&(abrirForm||editando))?TITULOS[view]():null;
  el("app").innerHTML=(t?'<div class="titulo">'+h(t[0])+'<small>'+h(t[1])+'</small></div>':'')+f();
  if(f===vOfertas)ligarOfertas();
  if(f===vCampanhas)ligarCampanhas();
  if(f===vMarca)ligarMarca();
  if(f===vAgenda)ligarAgenda();
  if(f===vComissoes)ligarComissoes();
  if(f===vConexoes)ligarConexoes();
  if(f===vAjustes)ligarAjustes();
  if(f===vInicio)ligarInicio();
  if(f===vVitrine)ligarVitrine();
  if(f===vLista)ligarLista();
  var bio=el("bio");
  if(bio&&S){
    var ativas=S.ofertas.filter(function(x){return x.status==="ativa";}).length;
    bio.textContent=(S.config.pausa_total?"pausado · ":"")+ativas+" ofertas no ar"+(S.tarefas.length?" · "+S.tarefas.length+" esperando você":"");
  }
}

/* ---------------- plano para faturar ---------------- */
/* O que mais faz diferença na comissão, em ordem, e se já está feito.
   Cada passo é de graça e tem o botão que resolve. */
function passosLucro(){
  var cl=S.cliques.por_canal||{}, lu=S.config.lucro||{reprise:{},selecao:{}};
  var tg=(S.conexoes.filter(function(c){return c.id==="telegram";})[0]||{}).estado==="conectado";
  var ativas=S.ofertas.filter(function(x){return x.status==="ativa";}).length;
  var csv=S.comissoes.ultimo_csv&&(Date.now()-S.comissoes.ultimo_csv<7*86400000);
  return [
    {id:"tg",ok:tg,t:"Ligar o bot do Telegram",d:"É ele que publica sozinho no canal e avisa você na hora de postar.",b:"Testar",acao:function(){irPara("conexoes");}},
    {id:"ofertas",ok:ativas>=10,t:"Ter 10 ofertas no ar ("+ativas+" agora)",d:"Mais vitrine, mais chance de a pessoa achar o que quer. Varie os preços.",b:"Cadastrar",acao:function(){irPara("ofertas");abrirForm=true;pintar();}},
    {id:"ig",ok:!!cl.instagram,t:"Pôr o link /ig na bio do Instagram",d:"Quem vem do Instagram passa a ser contado. Some quando chegar o 1º clique.",b:"Copiar",acao:function(bt){copiar(S.origem+"/ig",bt);}},
    {id:"tt",ok:!!cl.tiktok,t:"Pôr o link /tt na bio do TikTok",d:"O mesmo para o TikTok.",b:"Copiar",acao:function(bt){copiar(S.origem+"/tt",bt);}},
    {id:"reprise",ok:!!lu.reprise.ativo,t:"Ligar a reprise das campeãs",d:"Todo dia o robô traz de volta a oferta que mais deu clique ou venda e pede sua aprovação no Telegram.",b:"Ligar",acao:function(bt){salvarLucro({reprise:{ativo:true}},bt,"Reprise ligada");}},
    {id:"selecao",ok:!!lu.selecao.ativo,t:"Ligar a seleção do dia no canal",d:"Um post por dia no @ogarimpobr com os mais procurados, cada um com o seu link.",b:"Ver e ligar",acao:function(bt){previaSelecao(bt,true);}},
    {id:"api",ok:!!S.tem_shopee,t:"Pedir a API de afiliados da Shopee",d:"É grátis. Com ela o garimpeiro traz sozinho produtos com comissão alta, vendas e nota.",b:"Como",acao:function(){alert("No painel de afiliados da Shopee, abra Open API e peça o acesso. Quando aprovarem, cole o App ID e o Secret na Cloudflare (Settings > Variables and Secrets) como SHOPEE_APP_ID e SHOPEE_SECRET.");}},
    {id:"csv",ok:!!csv,t:"Importar o relatório de comissões toda semana",d:"Com ele o app descobre o que vende de verdade e a reprise passa a priorizar isso.",b:"Importar",acao:function(){irPara("comissoes");}}
  ];
}
function cartaoPlano(){
  var ps=passosLucro(), feitos=ps.filter(function(p){return p.ok;}).length;
  if(feitos===ps.length)return "";
  var falta=ps.filter(function(p){return !p.ok;});
  return '<div class="card plano"><h2>Plano para faturar <span class="tag gar">'+feitos+' de '+ps.length+'</span></h2>'+
    '<div class="prog"><i style="width:'+Math.round(feitos/ps.length*100)+'%"></i></div>'+
    falta.slice(0,4).map(function(p){
      return '<div class="linha passo-l"><span class="bola"></span><div class="cresce"><div class="tit">'+h(p.t)+'</div><div class="sub">'+h(p.d)+'</div></div>'+
        '<button class="b linha2" data-passo="'+p.id+'">'+h(p.b)+'</button></div>';
    }).join("")+
    (falta.length>4?'<p class="sub" style="margin:8px 0 0">e mais '+(falta.length-4)+' depois destes.</p>':'')+
  '</div>';
}
function ligarPlano(){
  var ps=passosLucro(), bs=document.querySelectorAll("[data-passo]");
  for(var i=0;i<bs.length;i++)bs[i].onclick=function(){
    var id=this.getAttribute("data-passo");
    for(var j=0;j<ps.length;j++)if(ps[j].id===id)ps[j].acao(this);
  };
}
function salvarLucro(mudanca,bt,msg){
  var lu=S.config.lucro||{reprise:{},selecao:{}};
  var novo={reprise:Object.assign({},lu.reprise,mudanca.reprise||{}),selecao:Object.assign({},lu.selecao,mudanca.selecao||{})};
  if(bt){bt.disabled=true;}
  return api("/api/config",{config:{lucro:novo}}).then(function(){toast(msg||"Salvo");return carregar();});
}
function previaSelecao(bt,ligar){
  if(bt){bt.disabled=true;}
  api("/api/lucro/selecao",{previa:true}).then(function(r){
    if(bt)bt.disabled=false;
    if(r.n<3){alert("A seleção precisa de pelo menos 3 ofertas prontas no ar. Hoje tem "+r.n+".");return;}
    if(!ligar){alert(r.texto);return;}
    if(confirm("Todo dia, no horário dos Ajustes, sai no canal um post assim:\\n\\n"+r.texto.slice(0,700)+"\\n\\nLigar?"))salvarLucro({selecao:{ativo:true}},bt,"Seleção do dia ligada");
  });
}

/* ---------------- o que mais rende ---------------- */
function cartaoGanhos(){
  var g=S.comissoes.ganhos||{}, o='<div class="card"><h2>O que mais rende · 30 dias</h2>';
  if(!S.comissoes.pedidos){
    return o+'<p class="vazio">Importe o relatório da loja abaixo: aqui aparecem os produtos que mais deram comissão, quanto vale cada clique e de qual rede veio cada venda.</p></div>';
  }
  o+='<div class="kpis" style="margin-bottom:6px">'+
     '<div class="kpi dest"><small>Comissão no período</small><b>'+money(g.total)+'</b><span class="var">'+(g.cliques||0)+' cliques</span></div>'+
     '<div class="kpi"><small>Cada clique vale</small><b>'+(g.valor_clique?money(g.valor_clique):"—")+'</b><span class="var">'+(g.valor_clique?"média do período":"sem cliques")+'</span></div></div>';
  if(g.valor_clique)o+='<p class="sub">Ou seja: cada 100 cliques a mais rendem cerca de '+money(g.valor_clique*100)+'.</p>';
  if((g.produtos||[]).length){
    var max=g.produtos[0].valor||1;
    o+='<h3>Produtos campeões</h3>'+g.produtos.map(function(p,i){
      return '<div class="rank"><span class="pos">'+(i+1)+'</span><div class="cresce"><div class="tit" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+h(p.nome)+'</div>'+
        '<div class="barrinha"><i style="width:'+Math.max(6,Math.round(p.valor/max*100))+'%"></i></div>'+
        '<div class="sub">'+p.pedidos+' pedido'+(p.pedidos>1?"s":"")+(p.id?"":" · não achei a oferta no app")+'</div></div><span class="n">'+money(p.valor)+'</span></div>';
    }).join("");
  }
  var pc=g.por_canal||{}, ks=Object.keys(pc);
  o+='<h3>De qual rede veio a venda</h3>';
  o+=ks.length?ks.sort(function(a,b){return pc[b]-pc[a];}).map(function(k){
      return '<div class="linha"><div class="cresce"><div class="tit">'+h(nomeCanal(k))+'</div></div><div class="tit">'+money(pc[k])+'</div></div>';
    }).join("")
    :'<p class="sub">O relatório não trouxe a rede da venda. Para tentar: em Ajustes › Robô do lucro, ative “marcar o canal no link da Shopee” e confira a coluna Sub_id no próximo relatório.</p>';
  return o+'</div>';
}

/* ---------------- ajustes do robô do lucro ---------------- */
function cartaoRoboLucro(){
  var lu=S.config.lucro||{reprise:{},selecao:{}}, r=lu.reprise, s=lu.selecao;
  var sub=((S.config.campanha_por_loja||{}).shopee||{});
  var o='<div class="card"><h2>Robô do lucro</h2><p class="sub">Trabalha sozinho para vender mais, sem gastar nada.</p>';
  o+='<h3>Reprise das campeãs</h3>';
  o+='<div class="chk"><input type="checkbox" id="l_rep"'+(r.ativo?" checked":"")+'><span>Todo dia, trazer de volta a oferta que mais deu clique ou comissão</span></div>';
  o+='<div class="dupla"><div><label>Repetir depois de (dias)</label><input type="number" min="2" max="60" id="l_dias" value="'+h(r.dias||7)+'"></div>'+
     '<div><label>Quantas por dia</label><input type="number" min="1" max="5" id="l_qtd" value="'+h(r.por_dia||1)+'"></div></div>';
  o+='<label>Hora</label><input type="time" id="l_hora" value="'+h(r.hora||"10:00")+'">';
  o+='<p class="sub">No modo “aprovar”, ela chega no seu Telegram com o botão Aprovar. No piloto automático, entra direto na fila.</p>';
  o+='<button class="b sec" id="l_rodar">Procurar campeãs agora</button>';
  o+='<h3>Seleção do dia no canal</h3>';
  o+='<div class="chk"><input type="checkbox" id="l_sel"'+(s.ativo?" checked":"")+'><span>Publicar no @ogarimpobr os mais procurados do dia</span></div>';
  o+='<div class="dupla"><div><label>Hora</label><input type="time" id="l_shora" value="'+h(s.hora||"19:00")+'"></div>'+
     '<div><label>Quantas ofertas</label><input type="number" min="3" max="8" id="l_sqtd" value="'+h(s.qtd||5)+'"></div></div>';
  o+='<div class="dupla-b" style="margin-top:12px"><button class="b sec" id="l_previa">Ver prévia</button><button class="b sec" id="l_agora">Publicar agora</button></div>';
  o+='<h3>Saber de qual rede veio a venda</h3>';
  o+='<div class="chk"><input type="checkbox" id="l_sub"'+(sub.ativo?" checked":"")+'><span>Marcar o canal no link da Shopee (Sub_id1 = garimpo-telegram, garimpo-instagram...). Confira no próximo relatório se a coluna Sub_id veio preenchida: se vier, o app passa a dizer de qual rede veio cada venda.</span></div>';
  o+='<button class="b" id="l_salvar">Salvar robô do lucro</button></div>';
  return o;
}
function ligarRoboLucro(){
  if(!el("l_salvar"))return;
  el("l_salvar").onclick=function(){
    var bt=this;bt.disabled=true;bt.textContent="Salvando...";
    var lucro={
      reprise:{ativo:el("l_rep").checked,dias:Number(el("l_dias").value)||7,por_dia:Number(el("l_qtd").value)||1,hora:el("l_hora").value||"10:00"},
      selecao:{ativo:el("l_sel").checked,hora:el("l_shora").value||"19:00",qtd:Number(el("l_sqtd").value)||5}
    };
    var cpl=Object.assign({},S.config.campanha_por_loja||{});
    cpl.shopee={ativo:el("l_sub").checked,param:"sub_id1"};
    api("/api/config",{config:{lucro:lucro,campanha_por_loja:cpl}}).then(function(){toast("Robô do lucro salvo");return carregar();});
  };
  el("l_rodar").onclick=function(){
    var bt=this;bt.disabled=true;bt.textContent="Procurando...";
    api("/api/lucro/reprise",{}).then(function(r){
      toast(r.feitas?(r.feitas+" campeã"+(r.feitas>1?"s":"")+" de volta. Veja em Campanhas."):"Nenhuma campeã pronta para voltar agora: precisa ter clique ou venda e não ter saído nos últimos dias.");
      return carregar();
    });
  };
  el("l_previa").onclick=function(){previaSelecao(this,false);};
  el("l_agora").onclick=function(){
    if(!confirm("Publicar agora a seleção do dia no canal @ogarimpobr?"))return;
    var bt=this;bt.disabled=true;
    api("/api/lucro/selecao",{}).then(function(r){
      toast(r.ok?"Seleção publicada no canal":"Não saiu: "+(r.erro||"sem resposta"),!r.ok);return carregar();
    });
  };
}

/* ---------------- Lista Garimpo (rede de divulgação) ---------------- */
var REDE=null, CATS_REDE={achadinhos:"🛍️ Achadinhos",cristao:"🙏 Cristão",entretenimento:"🎬 Entretenimento",noticias:"📰 Notícias",educacao:"📚 Educação",outros:"✨ Outros"};
function carregarRede(){
  return api("/api/rede").then(function(r){REDE=r;if(view==="lista")pintar();});
}
function vLista(){
  if(!REDE){carregarRede();return '<div class="carregando"><div class="skel" style="height:120px"></div><div class="skel" style="height:220px"></div></div>';}
  var R=REDE, cfg=R.config, ativos=R.chats.filter(function(c){return c.ativo&&!c.bloqueado;});
  var alcance=ativos.reduce(function(s,c){return s+(c.membros||0);},0);
  var o='<div class="kpis">'+
    '<div class="kpi dest"><small>Canais e grupos na lista</small><b>'+ativos.length+'</b><span class="var">'+(R.chats.length-ativos.length)+' fora</span></div>'+
    '<div class="kpi"><small>Pessoas alcançadas</small><b>'+milharTxt(alcance)+'</b><span class="var">'+milharTxt(R.listas||0)+' listas publicadas</span></div></div>';
  o+='<div class="card"><h2>Convide donos de canal</h2>'+
     '<p class="sub">Quanto mais canais entrarem, mais gente vê o @ogarimpobr, que vai sempre em primeiro em todas as listas. Mande este link em grupos de divulgação e para donos de canal.</p>'+
     (R.convite?'<pre>'+h(R.convite)+'</pre><div class="dupla-b" style="margin-top:10px"><button class="b" id="r_cpconv">Copiar link</button><button class="b sec" id="r_cptexto">Copiar convite</button></div>'
               :'<div class="aviso">Ainda não sei o nome do bot. Confira em Conexões se o Telegram está ligado.</div>')+
     '</div>';
  o+='<div class="card"><h2>Como a lista sai</h2>'+
     '<div class="chk"><input type="checkbox" id="r_ativo"'+(cfg.ativo?" checked":"")+'><span>Publicar a lista nos canais participantes</span></div>'+
     '<div class="dupla"><div><label>Horários (separados por vírgula)</label><input id="r_hs" value="'+h((cfg.horarios||[]).join(", "))+'"></div>'+
     '<div><label>Apagar depois de (horas, 0 = nunca)</label><input type="number" min="0" max="48" id="r_apagar" value="'+h(cfg.apagar_horas)+'"></div></div>'+
     '<div class="dupla"><div><label>Canais por lista</label><input type="number" min="3" max="20" id="r_qtd" value="'+h(cfg.por_lista)+'"></div>'+
     '<div><label>Mínimo de membros para aparecer</label><input type="number" min="0" id="r_min" value="'+h(cfg.minimo_membros||0)+'"></div></div>'+
     '<div class="chk"><input type="checkbox" id="r_meu"'+(cfg.no_meu_canal?" checked":"")+'><span>Publicar a lista também no @ogarimpobr (é a troca que os parceiros esperam; deixa o canal mais confiável para entrarem)</span></div>'+
     '<button class="b" id="r_salvar">Salvar</button>'+
     '<button class="b sec" id="r_agora">Publicar a lista agora em todos</button>'+
     '<p class="sub" style="margin-top:8px">'+(R.fila?R.fila+" canal(is) ainda na fila desta rodada. ":"")+'A lista sai aos poucos, alguns canais a cada 10 minutos, para caber no plano grátis.</p></div>';
  o+='<div class="card"><h2>Participantes <span class="tag">'+R.chats.length+'</span></h2>';
  if(!R.chats.length)o+='<p class="vazio">Ninguém ainda. Quando um dono de canal tocar no seu link e me adicionar como administrador, ele aparece aqui e você recebe um aviso no Telegram.</p>';
  o+=R.chats.map(function(c){
    var st=c.bloqueado?'<span class="tag no">bloqueado por você</span>':(c.ativo?'<span class="tag ok">na lista</span>':'<span class="tag al">fora: '+h(c.problema||"pausado")+'</span>');
    return '<div class="item"><div class="topo"><span class="rede-ic telegram">'+REDE_IC.telegram+'</span><div class="cresce">'+
      '<div class="tit">'+h(c.titulo)+'</div>'+
      '<div class="sub">'+(c.tipo==="channel"?"canal":"grupo")+' · '+milharTxt(c.membros||0)+' membros · '+h(CATS_REDE[c.categoria]||"sem categoria")+'</div>'+
      '<div class="sub">'+(c.envios||0)+' listas publicadas'+(c.ultima_em?' · última '+h(quandoTexto(c.ultima_em)):'')+(c.dono_nome?' · dono: '+h(c.dono_nome):'')+'</div>'+
      '<div class="mini">'+st+'</div></div></div>'+
      '<div class="acoes">'+(c.link?'<button class="b linha2 sec" data-rabrir="'+h(c.link)+'">Abrir</button>':'')+
      '<button class="b linha2 '+(c.bloqueado?'':'perigo')+'" data-rbloq="'+h(c.id)+'|'+(c.bloqueado?"0":"1")+'">'+(c.bloqueado?"Desbloquear":"Bloquear")+'</button></div></div>';
  }).join("");
  return o+'</div>';
}
function milharTxt(n){
  n=Number(n)||0;
  if(n>=1000)return (Math.round(n/100)/10).toString().replace(".",",")+" mil";
  return String(n);
}
function ligarLista(){
  if(!REDE)return;
  var convite="🚀 Divulgue seu canal ou grupo do Telegram de graça na Lista Garimpo! É só me adicionar como administrador: "+REDE.convite;
  if(el("r_cpconv"))el("r_cpconv").onclick=function(){copiar(REDE.convite,this);};
  if(el("r_cptexto"))el("r_cptexto").onclick=function(){copiar(convite,this);};
  el("r_salvar").onclick=function(){
    var bt=this;bt.disabled=true;bt.textContent="Salvando...";
    var cfg={ativo:el("r_ativo").checked,
      horarios:el("r_hs").value.split(",").map(function(x){return x.trim();}).filter(function(x){return x.length===5&&x.charAt(2)===":";}),
      apagar_horas:Number(el("r_apagar").value)||0,por_lista:Number(el("r_qtd").value)||12,
      minimo_membros:Number(el("r_min").value)||0,no_meu_canal:el("r_meu").checked};
    api("/api/rede/config",{config:cfg}).then(function(){toast("Lista salva");REDE=null;return carregarRede();});
  };
  el("r_agora").onclick=function(){
    if(!confirm("Publicar a lista agora em todos os participantes? Ela sai aos poucos, alguns canais a cada passada."))return;
    var bt=this;bt.disabled=true;bt.textContent="Publicando...";
    api("/api/rede/enviar",{}).then(function(r){toast(r.enviados+" já publicada(s)"+(r.fila?", "+r.fila+" na fila":""));REDE=null;return carregarRede();});
  };
  var abs=document.querySelectorAll("[data-rabrir]");
  for(var i=0;i<abs.length;i++)abs[i].onclick=function(){window.open(this.getAttribute("data-rabrir"),"_blank");};
  var bls=document.querySelectorAll("[data-rbloq]");
  for(var j=0;j<bls.length;j++)bls[j].onclick=function(){
    var p=this.getAttribute("data-rbloq").split("|");
    if(p[1]==="1"&&!confirm("Bloquear este canal? Ele sai da lista e não consegue voltar sozinho."))return;
    api("/api/rede/chat",{id:p[0],bloqueado:p[1]==="1"}).then(function(){REDE=null;return carregarRede();});
  };
}

/* ---------------- início ---------------- */
function saudacao(){
  var hr=Number((S.agora||"").slice(11,13));
  return hr<12?"Bom dia":(hr<18?"Boa tarde":"Boa noite");
}
function somaDias(d,ini,fim){var s=0;for(var i=ini;i<fim&&i<d.length;i++)s+=d[i].n;return s;}
function variacao(atual,antes){
  if(!antes&&!atual)return '<span class="var">sem dados</span>';
  if(!antes)return '<span class="var up">novo</span>';
  var p=Math.round((atual-antes)/antes*100);
  return '<span class="var '+(p>0?"up":(p<0?"dn":""))+'">'+(p>0?"+":"")+p+'% vs 7 dias antes</span>';
}
function vInicio(){
  var d=S.cliques.por_dia||[], n=d.length;
  var sem=somaDias(d,Math.max(0,n-7),n), antes=somaDias(d,Math.max(0,n-14),Math.max(0,n-7));
  var c=S.comissoes.mes, ganho=(c.estimada||0)+(c.aprovada||0)+(c.paga||0);
  var ativas=S.ofertas.filter(function(x){return x.status==="ativa";});
  var hoje=n?d[n-1].n:0;
  var o='<div class="titulo">'+saudacao()+'!<small>'+(S.tarefas.length?S.tarefas.length+" coisa"+(S.tarefas.length>1?"s":"")+" esperando você":"nada esperando você agora")+'</small></div>';
  if(S.config.pausa_total)o+='<div class="card pausado"><h2>Tudo pausado</h2><p class="sub">Nenhuma publicação sai até você tocar em Retomar, lá em cima.</p></div>';
  o+='<div class="kpis">'+
    '<button class="kpi dest" data-ir="comissoes"><small>Cliques em 7 dias</small><b>'+sem+'</b>'+variacao(sem,antes)+'</button>'+
    '<button class="kpi" data-ir="comissoes"><small>Comissões · 30 dias</small><b>'+(S.comissoes.pedidos?money(ganho):"—")+'</b>'+
      '<span class="var">'+(S.comissoes.pedidos?((S.comissoes.ganhos||{}).valor_clique?money(S.comissoes.ganhos.valor_clique)+" por clique":money(c.paga||0)+" já pagos"):"importe o CSV")+'</span></button>'+
    '<button class="kpi" data-ir="ofertas"><small>Ofertas no ar</small><b>'+ativas.length+'</b><span class="var">'+hoje+' clique'+(hoje===1?"":"s")+' hoje</span></button>'+
    '<button class="kpi" data-ir="agenda"><small>Na fila</small><b>'+S.fila.length+'</b><span class="var">'+(S.fila.length?"próxima "+quandoTexto(S.fila[0].quando):"fila vazia")+'</span></button>'+
  '</div>';

  o+=cartaoPlano();
  o+='<div class="card"><h2>Precisa de mim '+(S.tarefas.length?'<span class="tag no">'+S.tarefas.length+'</span>':'<span class="tag ok">em dia</span>')+'</h2>';
  if(!S.tarefas.length)o+='<p class="vazio">Nada esperando por você agora. Que tal garimpar ofertas novas?</p>';
  else o+=S.tarefas.slice(0,8).map(function(t){
    return '<div class="linha"><div class="cresce"><div class="tit">'+h(t.acao)+'</div><div class="sub">'+h(t.alvo)+'</div></div>'+
      '<button class="b linha2 sec" data-ir="'+h(t.tela)+'">Abrir</button></div>';
  }).join("");
  if(S.tarefas.length>8)o+='<p class="sub">e mais '+(S.tarefas.length-8)+'.</p>';
  o+='</div>';

  o+='<div class="card"><h2>Cliques por dia</h2>'+grafico(d)+'</div>';

  var top=ativas.filter(function(x){return x.cliques>0;}).sort(function(a,b){return b.cliques-a.cliques;}).slice(0,5);
  if(top.length){
    var max=top[0].cliques||1;
    o+='<div class="card"><h2>Campeãs de clique</h2>'+top.map(function(x,i){
      return '<div class="rank"><span class="pos">'+(i+1)+'</span>'+
        (x.imagem?'<img class="minifoto" src="'+h(x.imagem)+'" alt="" loading="lazy">':'<div class="minifoto"></div>')+
        '<div class="cresce"><div class="tit" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+h(x.nome)+'</div>'+
        '<div class="barrinha"><i style="width:'+Math.max(6,Math.round(x.cliques/max*100))+'%"></i></div></div>'+
        '<span class="n">'+x.cliques+'</span></div>';
    }).join("")+'</div>';
  }
  o+='<div class="dupla-b"><button class="b" data-ir="ofertas" data-nova="1">+ Nova oferta</button><button class="b sec" data-ir="campanhas">Campanhas</button></div>';
  return o;
}
function grafico(dias){
  if(!dias.length)return '<p class="vazio">Sem cliques registrados ainda.</p>';
  var max=1,soma=0;
  for(var i=0;i<dias.length;i++){max=Math.max(max,dias[i].n);soma+=dias[i].n;}
  var barras=dias.map(function(d,i){
    var alt=Math.round(d.n/max*100);
    return '<div class="b'+(d.n?"":" vazio")+(i===dias.length-1?" hoje":"")+'" title="'+h(d.dia)+': '+d.n+'"><i style="height:'+(d.n?Math.max(alt,4):4)+'%"></i></div>';
  }).join("");
  var ini=dias[0].dia.slice(8,10)+"/"+dias[0].dia.slice(5,7);
  return '<div class="sub">'+soma+' cliques nos últimos '+dias.length+' dias · média de '+Math.round(soma/dias.length)+' por dia</div>'+
         '<div class="graf">'+barras+'</div>'+
         '<div class="legenda"><span>'+ini+'</span><span>hoje</span></div>';
}
function ligarInicio(){
  ligarPlano();
  var bs=document.querySelectorAll("[data-ir]");
  for(var i=0;i<bs.length;i++)bs[i].onclick=function(){
    var nova=this.getAttribute("data-nova");
    irPara(this.getAttribute("data-ir"));
    if(nova){abrirForm=true;pintar();}
  };
}
function nomeCanal(c){
  for(var i=0;i<CANAIS.length;i++)if(CANAIS[i][0]===c)return CANAIS[i][1];
  return c;
}

/* ---------------- vitrine dentro do app ---------------- */
function vVitrine(){
  return '<div class="card"><h2>Sua vitrine, como o cliente vê</h2>'+
    '<p class="sub">É a mesma página do link da bio. O que você aprova aqui aparece nela na hora.</p>'+
    '<iframe class="quadro" id="quadro" src="/?app=1" title="Vitrine"></iframe>'+
    '<button class="b" id="v_abrir">Abrir em tela cheia</button>'+
    '<button class="b sec" id="v_copiar">Copiar link da bio</button>'+
    '<button class="b sec" id="v_cat">Copiar link de Artigos cristãos</button>'+
    '</div>';
}
function ligarVitrine(){
  if(el("v_abrir"))el("v_abrir").onclick=function(){window.open(S.origem,"_blank");};
  if(el("v_copiar"))el("v_copiar").onclick=function(){copiar(S.origem,this);};
  if(el("v_cat"))el("v_cat").onclick=function(){copiar(S.origem+"/c/artigos-cristaos",this);};
}

/* ---------------- ofertas ---------------- */
/* Ofertas separadas pelo que falta fazer com cada uma:
   falta algo → pronta (ainda não divulgada) → publicada → fora do ar */
var ABAS_OF=[
  ["falta","Falta algo","no","Estas ainda não podem ir ao ar. Toque em Resolver e complete o que falta."],
  ["prontas","Prontas","al","Tudo certo e já na vitrine, mas ainda não divulgadas nas redes."],
  ["publicadas","Publicadas","ok","Já saíram nas redes. Divulgue de novo as que dão clique."],
  ["fora","Fora do ar","","Pausadas ou com a validade vencida. Confira o preço e traga de volta com um toque."]
];
var abaOf=null;
function grupoOferta(x){
  /* rascunho do garimpeiro não está fora do ar: falta completar ou aprovar */
  if(x.status!=="ativa"&&x.status!=="rascunho")return "fora";
  if((x.pendencias||[]).length)return "falta";
  if(x.status==="rascunho")return "prontas";
  if(x.divulgacao&&x.divulgacao.ultima)return "publicadas";
  return "prontas";
}
/* campanha em andamento da oferta: esperando aprovação ou esperando você postar */
function campanhaDaOferta(id){
  var cs=S.campanhas.filter(function(c){return c.oferta_id===id&&c.status!=="descartada";});
  for(var i=0;i<cs.length;i++)if(cs[i].status==="rascunho")return {c:cs[i],tipo:"aprovar"};
  for(var j=0;j<cs.length;j++){var f=pendentesManuais(cs[j]);if(f.length)return {c:cs[j],tipo:"postar",canais:f};}
  return null;
}
function dataCurta(ms){return quandoTexto(ms);}
function infoGarimpo(x){
  var d=x.detalhes||{}, p=[];
  if(d.comissao_pct)p.push(String(d.comissao_pct).replace(".",",")+"% de comissão");
  if(d.vendas)p.push(d.vendas+" vendas");
  if(d.nota)p.push("★ "+String(d.nota).replace(".",","));
  return p.join(" · ");
}
function cartaoOferta(x){
  var g=grupoOferta(x), p=x.pendencias||[], cp=campanhaDaOferta(x.id), gi=infoGarimpo(x);
  var rot={falta:"falta algo",prontas:"pronta",publicadas:"publicada",fora:"fora do ar"}[g];
  var o='<div class="item of-'+g+'" data-g="'+g+'" data-busca="'+h((x.nome+" "+(x.beneficio||"")+" "+lojaNome(x.loja)).toLowerCase())+'">'+
    '<div class="topo">'+
      (x.imagem?'<img class="minifoto" src="'+h(x.imagem)+'" alt="" loading="lazy">':'<div class="minifoto"></div>')+
      '<div class="cresce"><div class="tit nome2">'+h(x.nome)+'</div>'+
      '<div class="sub">'+h(precoCurto(x.preco))+' · '+h(lojaNome(x.loja))+' · '+x.cliques+' clique'+(x.cliques===1?"":"s")+'</div>'+
      '<div class="mini"><span class="tag rotg">'+rot+'</span>'+
        (x.destaque?'<span class="tag al">achado do dia</span>':'')+
        (x.garimpada_em?'<span class="tag gar">garimpeiro</span>':'')+'</div>'+
      (gi?'<div class="sub" style="margin-top:6px">'+h(gi)+'</div>':'')+
      '</div></div>';

  if(g==="falta"){
    o+='<div class="estado falta"><b>Falta para publicar</b><ul>'+p.map(function(t){return '<li>'+h(t)+'</li>';}).join("")+'</ul>'+
       '<button class="b" data-ed="'+h(x.id)+'">Resolver agora</button></div>';
  }else if(g==="prontas"){
    if(cp&&cp.tipo==="aprovar")o+='<div class="estado pronta"><b>Campanha esperando sua aprovação</b>'+
      '<button class="b" data-vercamp="1">Ver e aprovar</button></div>';
    else if(cp&&cp.tipo==="postar")o+='<div class="estado pronta"><b>Falta você postar no '+h(cp.canais.map(nomeCanal).join(" e "))+'</b>'+
      '<button class="b" data-vercamp="1">Postar agora</button></div>';
    else if(x.status==="rascunho")o+='<div class="estado pronta"><b>Rascunho completo</b>Entra na vitrine e nas redes quando você aprovar a campanha.'+
      '<button class="b" data-camp="'+h(x.id)+'">Criar campanha</button></div>';
    else o+='<div class="estado pronta"><b>Pronta e na vitrine</b>Ainda não foi divulgada nas redes.'+
      '<button class="b" data-camp="'+h(x.id)+'">Criar campanha</button></div>';
  }else if(g==="publicadas"){
    var cn=x.divulgacao.canais, ks=Object.keys(cn).sort(function(a,b){return cn[b]-cn[a];});
    o+='<div class="estado pub"><b>Publicada</b>'+ks.map(function(k){return h(nomeCanal(k))+' em '+h(dataCurta(cn[k]));}).join(" · ")+
      (cp?'<div class="sub" style="margin-top:4px">'+(cp.tipo==="aprovar"?"Tem campanha nova esperando aprovação.":"Falta postar no "+h(cp.canais.map(nomeCanal).join(" e "))+".")+'</div>':'')+
      '</div>';
  }else{
    var cf=campanhaDaOferta(x.id);
    o+='<div class="estado fora"><b>Fora do ar</b>'+(x.status==="vencida"?"A validade do preço venceu. Confira na loja se ainda está "+h(precoCurto(x.preco))+".":"Pausada: não aparece na vitrine.")+
      (cf&&cf.tipo==="aprovar"
        ?'<button class="b" data-vercamp="1">Ver e aprovar campanha</button>'
        :'<button class="b" data-reativar="'+h(x.id)+'|1">Voltar ao ar e divulgar</button>')+
      '<button class="b sec" data-reativar="'+h(x.id)+'|0" style="margin-top:8px">Só voltar para a vitrine</button></div>';
  }
  if(x.preco_novo)o+='<div class="aviso">A loja está com '+h(precoCurto(x.preco_novo))+' agora. Sua oferta diz '+h(precoCurto(x.preco))+'.'+
    '<button class="b" data-preco="'+h(x.id)+'" style="margin-top:8px">Aceitar '+h(precoCurto(x.preco_novo))+'</button></div>';
  o+='<div class="acoes">'+
    (g==="falta"?'':'<button class="b linha2 sec" data-ed="'+h(x.id)+'">Editar</button>')+
    (g==="publicadas"?'<button class="b linha2" data-camp="'+h(x.id)+'">Divulgar de novo</button>':'')+
    '<button class="b linha2 sec" data-link="'+h(x.id)+'">Copiar link</button>'+
  '</div></div>';
  return o;
}
function vOfertas(){
  var o="";
  if(abrirForm||editando)return formOferta();
  o+='<div class="dupla-b"><button class="b" id="nova">+ Nova oferta</button>';
  o+='<button class="b sec" id="garimpar">Garimpar na Shopee</button></div>';
  if(garimpoResultado)o+='<div class="'+(garimpoResultado.ruim?'aviso':'achado')+'">'+h(garimpoResultado.texto)+'</div>';
  if(!S.ofertas.length)return o+'<div class="card"><p class="vazio">Nenhuma oferta ainda. Cadastre a primeira com o link que você gerou no painel da loja.</p></div>';
  var conta={falta:0,prontas:0,publicadas:0,fora:0};
  S.ofertas.forEach(function(x){conta[grupoOferta(x)]++;});
  if(!abaOf||!conta[abaOf]){
    abaOf="falta";
    for(var i=0;i<ABAS_OF.length;i++)if(conta[ABAS_OF[i][0]]){abaOf=ABAS_OF[i][0];break;}
  }
  o+='<div class="abas" id="of_abas">'+ABAS_OF.map(function(a){
    return '<button class="'+(abaOf===a[0]?"on ":"")+a[2]+'" data-aba="'+a[0]+'"><b>'+conta[a[0]]+'</b><span>'+a[1]+'</span></button>';
  }).join("")+'</div>';
  o+='<label class="procura">'+IC.busca+'<input type="search" id="of_q" placeholder="Buscar em todas as ofertas" autocomplete="off"></label>';
  var desc=ABAS_OF.filter(function(a){return a[0]===abaOf;})[0];
  o+='<div class="card" id="of_lista"><p class="sub" id="of_desc" style="margin:0 0 4px">'+h(desc[3])+'</p>';
  o+='<p class="vazio" id="of_nada" style="display:none">Nada encontrado com esse nome.</p>';
  /* dentro de cada aba, primeiro as que mais precisam de você */
  var ordem=S.ofertas.slice().sort(function(a,b){
    return (campanhaDaOferta(b.id)?1:0)-(campanhaDaOferta(a.id)?1:0)||(b.cliques||0)-(a.cliques||0)||(b.criado_em||0)-(a.criado_em||0);
  });
  o+=ordem.map(cartaoOferta).join("")+'</div>';
  return o;
}
function filtrarOfertas(){
  var q=el("of_q"),t=q?q.value.toLowerCase().trim():"",n=0;
  var its=document.querySelectorAll(".item[data-g]");
  for(var i=0;i<its.length;i++){
    /* buscando, procura em todas as abas e mostra a etiqueta de cada uma */
    var ok=t?its[i].getAttribute("data-busca").indexOf(t)>=0:its[i].getAttribute("data-g")===abaOf;
    its[i].style.display=ok?"":"none";
    if(ok)n++;
  }
  var l=el("of_lista");if(l)l.className="card"+(t?" buscando":"");
  if(el("of_desc"))el("of_desc").style.display=t?"none":"";
  if(el("of_nada"))el("of_nada").style.display=n?"none":"";
}
function precoCurto(p){
  var t=precoTexto(p);
  return t||String(p||"sem preço");
}
function lojaNome(l){
  return {shopee:"Shopee",mercadolivre:"Mercado Livre",tiktokshop:"TikTok Shop",outra:"Outra loja"}[l]||l||"—";
}
function formOferta(){
  var x=editando||rascunho||{detalhes:{},loja:"shopee",status:"ativa"};
  var cats=S.categorias.map(function(c){return '<option value="'+h(c.slug)+'"'+(x.categoria===c.slug?" selected":"")+'>'+h(c.nome)+'</option>';}).join("");
  var campos=(S.campos_categoria[x.categoria]||[]).map(function(d){
    var v=(x.detalhes||{})[d.k]||"";
    return '<label>'+h(d.r)+'</label><input data-det="'+h(d.k)+'" value="'+h(v)+'">';
  }).join("");
  var o='<div class="card"><h2>'+(editando?"Editar oferta":"Nova oferta")+'</h2>';
  o+='<label>Caminho rápido: colar da loja</label>';
  o+='<textarea id="f_colar" placeholder="Na Shopee toque em Compartilhe para Ganhar, copie tudo e cole aqui. Eu separo nome, preço e link.">'+h(x.colado||"")+'</textarea>';
  o+='<button class="b sec" id="f_separar">Separar nome, preço e link</button>';
  o+='<div class="sub" id="f_status2"></div>';
  o+='<label>Nome fácil de localizar na vitrine (o mesmo que você vai falar no vídeo)</label><input id="f_nome" value="'+h(x.nome||"")+'" placeholder="Organizador de Pia">';
  o+='<label>Loja</label><select id="f_loja">'+["shopee","mercadolivre","tiktokshop","outra"].map(function(l){return '<option value="'+l+'"'+(x.loja===l?" selected":"")+'>'+lojaNome(l)+'</option>';}).join("")+'</select>';
  o+='<label>Link de afiliado (cole exatamente como saiu do painel oficial)</label><input id="f_link" value="'+h(x.link||"")+'" placeholder="https://...">';
  o+='<div class="chk"><input type="checkbox" id="f_conf"'+(x.link_confirmado?" checked":"")+'><span>Confirmo que gerei este link na minha conta de afiliado, no painel oficial da loja.</span></div>';
  o+='<button class="b sec" id="f_puxar">Puxar nome, preço e foto do link</button>';
  o+='<div class="sub" id="f_status"></div>';
  o+='<div class="dupla"><div><label>Preço conferido</label><input id="f_preco" value="'+h(x.preco||"")+'" placeholder="39,90"></div>'+
     '<div><label>Categoria</label><select id="f_cat"><option value="">—</option>'+cats+'</select></div></div>';
  o+='<div class="dupla"><div><label>Preço de referência (só se der para verificar)</label><input id="f_ref" value="'+h(x.preco_ref||"")+'" placeholder="59,90"></div>'+
     '<div><label>Onde você viu esse preço</label><input id="f_reffonte" value="'+h(x.preco_ref_fonte||"")+'" placeholder="página do produto, 29/11"></div></div>';
  o+='<div class="aviso">Sem preço de referência e sem a fonte, nenhuma peça anuncia desconto — só o preço conferido.</div>';
  o+='<div class="dupla"><div><label>Cupom (se houver)</label><input id="f_cupom" value="'+h(x.cupom||"")+'" placeholder="GARIMPO10"></div>'+
     '<div><label>&nbsp;</label><div class="chk"><input type="checkbox" id="f_dest"'+(x.destaque?" checked":"")+'><span>Achado do dia</span></div></div></div>';
  o+='<label>Foto (endereço da imagem)</label><input id="f_img" value="'+h(x.imagem||"")+'" placeholder="https://...jpg">';
  o+='<div class="sub">Mais fácil: salve a foto do produto na galeria, salve a oferta aqui e mande a foto para o @OGarimpoBrBot no Telegram. Ela entra sozinha nesta oferta.</div>';
  o+='<label>Problema do dia a dia que ele resolve</label><input id="f_prob" value="'+h(x.problema||"")+'" placeholder="A pia vive cheia de esponja e detergente espalhados">';
  o+='<label>Benefício que a pessoa consegue observar</label><input id="f_ben" value="'+h(x.beneficio||"")+'" placeholder="Seca a esponja e libera a bancada">';
  if(campos)o+='<h3>Detalhes desta categoria (use só o que está no anúncio)</h3>'+campos;
  o+='<div class="dupla"><div><label>Conferido em</label><input type="datetime-local" id="f_quando" value="'+h(x.consultado_em_input||S.agora)+'"></div>'+
     '<div><label>Validade do preço (opcional)</label><input type="datetime-local" id="f_val" value="'+h(x.validade_input||"")+'"></div></div>';
  o+='<button class="b" id="f_salvar">Salvar oferta</button>';
  o+='<button class="b sec" id="f_cancelar">Cancelar</button>';
  if(editando)o+='<button class="b perigo" id="f_apagar">Apagar oferta</button>';
  o+='</div>';
  return o;
}
function ligarImportacao(){
  var campo=el("f_link"), colar=el("f_colar"), status=el("f_status");
  var botao=el("f_puxar"), anterior=campo.value.trim(), automaticos={}, timer, versao=0;
  function preencher(id,valor){
    var entrada=el(id);
    if(valor && !entrada.value){entrada.value=valor;automaticos[id]=entrada.value;}
  }
  function mudou(){
    var link=campo.value.trim();
    if(link===anterior)return;
    anterior=link;
    Object.keys(automaticos).forEach(function(id){
      if(el(id).value===automaticos[id])el(id).value="";
    });
    automaticos={};
    el("f_conf").checked=false;
    el("f_loja").value=lojaDoLink(link);
    detalhesPuxados={};
    status.textContent="";
  }
  function agendar(imediato){
    clearTimeout(timer);
    var vez=++versao, link=campo.value.trim();
    mudou();
    botao.disabled=false;
    if(!link)return;
    try{if(["https:","http:"].indexOf(new URL(link).protocol)<0)throw Error();}
    catch(e){status.textContent="Cole um link completo da loja.";return;}
    function atual(){return vez===versao && el("f_link")===campo && campo.value.trim()===link;}
    function buscar(){
      if(!atual())return;
      botao.disabled=true;status.textContent="Buscando os dados do produto…";
      api("/api/importar",{link:link}).then(function(r){
        if(!atual())return;
        preencher("f_nome",r.nome);preencher("f_preco",r.preco);preencher("f_img",r.imagem);
        if(r.loja)el("f_loja").value=r.loja;
        var quantos=0;
        if(r.detalhes){detalhesPuxados=r.detalhes;quantos=aplicarDetalhes();}
        status.textContent=[
          r.ok?"Confira os dados antes de salvar.":"",
          r.via?"Veio da "+r.via+".":"",
          quantos?("Também trouxe "+quantos+" caracteristica(s) do anúncio."):"",
          r.aviso||r.erro,
          r.comissao?"Comissão informada: "+r.comissao:""
        ].filter(Boolean).join(" ");
        botao.disabled=false;
      }).catch(function(){
        if(atual()){botao.disabled=false;status.textContent="A busca falhou. Toque no botão para tentar novamente.";}
      });
    }
    if(imediato)buscar();else timer=setTimeout(buscar,450);
  }
  function compartilhar(){
    var r=separarTexto(colar.value);
    if(r.link){campo.value=r.link;agendar(false);}
    preencher("f_nome",r.nome);preencher("f_preco",r.preco);
    el("f_status2").textContent=(r.link||r.nome||r.preco)?"Texto aproveitado. Confira a oferta.":"";
  }
  campo.oninput=function(){agendar(false);};
  colar.oninput=compartilhar;
  el("f_separar").onclick=compartilhar;
  botao.onclick=function(){agendar(true);};
}
function ligarOfertas(){
  if(el("of_q"))el("of_q").oninput=filtrarOfertas;
  var fs=document.querySelectorAll("#of_abas [data-aba]");
  for(var f2=0;f2<fs.length;f2++)fs[f2].onclick=function(){
    abaOf=this.getAttribute("data-aba");
    if(el("of_q"))el("of_q").value="";
    pintar();
  };
  var rts=document.querySelectorAll("[data-reativar]");
  for(var f4=0;f4<rts.length;f4++)rts[f4].onclick=function(){
    var pr=this.getAttribute("data-reativar").split("|"), comCamp=pr[1]==="1";
    var of=S.ofertas.filter(function(x){return x.id===pr[0];})[0];
    if(!of)return;
    if(!confirm("Conferiu na loja? O preço continua "+precoCurto(of.preco)+"?\\n\\nSe mudou, toque em Cancelar e use Editar para corrigir antes."))return;
    var bt=this;bt.disabled=true;bt.textContent="Voltando ao ar...";
    api("/api/oferta/reativar",{id:pr[0],campanha:comCamp}).then(function(r){
      if(r.pendencias&&r.pendencias.length){
        abaOf="falta";toast("De volta, mas antes de publicar falta: "+r.pendencias.join("; "),true);return carregar();
      }
      if(comCamp){toast("De volta ao ar. Agora é só aprovar a campanha.");view="campanhas";}
      else toast("De volta à vitrine");
      return carregar().then(function(){window.scrollTo(0,0);});
    });
  };
  var vcs=document.querySelectorAll("[data-vercamp]");
  for(var f3=0;f3<vcs.length;f3++)vcs[f3].onclick=function(){irPara("campanhas");};
  filtrarOfertas();
  var gb=el("garimpar");
  if(gb)gb.onclick=function(){
    this.disabled=true;this.textContent="Garimpando na Shopee...";
    garimpoResultado=null;
    api("/api/garimpar",{}).then(function(r){
      garimpoResultado=textoGarimpo(r);
      return carregar();
    });
  };

  if(el("nova"))el("nova").onclick=function(){abrirForm=true;editando=null;rascunho=null;detalhesPuxados={};pintar();};
  if(el("f_cancelar"))el("f_cancelar").onclick=function(){abrirForm=false;editando=null;rascunho=null;pintar();};
  if(el("f_cat"))el("f_cat").onchange=function(){
    var atual=coletarOferta();
    atual.categoria=this.value;
    atual.consultado_em_input=el("f_quando").value;
    atual.validade_input=el("f_val").value;
    atual.colado=el("f_colar")?el("f_colar").value:"";
    if(editando){ for(var k in atual) editando[k]=atual[k]; }
    else rascunho=atual;
    abrirForm=true;pintar();
  };
  if(el("f_link")) ligarImportacao();
  aplicarDetalhes();
  if(el("f_salvar"))el("f_salvar").onclick=function(){
    var o=coletarOferta();
    if(!o.nome){alert("Dê um nome para a oferta.");return;}
    this.disabled=true;this.textContent="Salvando...";
    api("/api/oferta",{oferta:o}).then(function(r){
      if(r.aviso)alert(r.aviso);
      abrirForm=false;editando=null;rascunho=null;return carregar();
    });
  };
  if(el("f_apagar"))el("f_apagar").onclick=function(){
    if(!confirm("Apagar esta oferta e as campanhas dela?"))return;
    api("/api/oferta/apagar",{id:editando.id}).then(function(){abrirForm=false;editando=null;rascunho=null;return carregar();});
  };
  var eds=document.querySelectorAll("[data-ed]");
  for(var i=0;i<eds.length;i++)eds[i].onclick=function(){
    var id=this.getAttribute("data-ed");
    rascunho=null;
    editando=S.ofertas.filter(function(x){return x.id===id;})[0];
    if(editando){
      editando.consultado_em_input=paraInput(editando.consultado_em);
      editando.validade_input=editando.validade?paraInput(editando.validade):"";
    }
    abrirForm=true;pintar();window.scrollTo(0,0);
  };
  var pcs=document.querySelectorAll("[data-preco]");
  for(var p3=0;p3<pcs.length;p3++)pcs[p3].onclick=function(){
    var b=this;b.disabled=true;b.textContent="Atualizando...";
    api("/api/oferta/aceitar-preco",{id:this.getAttribute("data-preco")}).then(carregar);
  };
  var lks=document.querySelectorAll("[data-link]");
  for(var k2=0;k2<lks.length;k2++)lks[k2].onclick=function(){
    var id=this.getAttribute("data-link");
    var of=S.ofertas.filter(function(x){return x.id===id;})[0];
    var lk=linkAfiliado(of,"link");
    if(!lk){toast("Esta oferta ainda não tem link de afiliado. Toque em Editar e cole o link.",true);return;}
    copiar(lk,this);
  };
  var cps=document.querySelectorAll("[data-camp]");
  for(var j=0;j<cps.length;j++)cps[j].onclick=function(){
    var id=this.getAttribute("data-camp");
    var of=S.ofertas.filter(function(x){return x.id===id;})[0];
    api("/api/campanha/criar",{oferta_id:id,canais:canaisDaOferta(of)}).then(function(){
      view="campanhas";return carregar();
    });
  };
}
/* canais ligados nos Ajustes que aceitam a categoria desta oferta;
   na tela de Campanhas você marca e desmarca canal por canal */
function canaisDaOferta(of){
  var lista=[];
  for(var i=0;i<CANAIS.length;i++){
    var k=CANAIS[i][0], c=S.config.canais[k]||{};
    if(!c.ativo)continue;
    var cats=c.categorias||[];
    if(cats.length&&of&&of.categoria&&cats.indexOf(of.categoria)<0)continue;
    lista.push(k);
  }
  return lista.length?lista:["telegram","vitrine"];
}
/* o texto que a loja compartilha vem bagunçado: link, preço e nome
   misturados. Aqui a gente separa sem inventar nada. */
function separarTexto(t){
  var r={link:"",preco:"",nome:""};
  var m=t.match(/https?:\\/\\/[^\\s"'<>]+/);
  if(m)r.link=m[0]===t.trim()?m[0]:m[0].replace(/[.,;)\\]]+$/,"");
  var p=t.match(/R\\$\\s*([0-9][0-9.]*,[0-9]{2})/i)||t.match(/R\\$\\s*([0-9]+[.,]?[0-9]*)/i);
  if(p)r.preco=p[1];
  var linhas=t.split(/[\\n\\r]+/),cand="";
  for(var i=0;i<linhas.length;i++){
    var l=linhas[i].replace(/https?:\\/\\/[^\\s]+/g,"").replace(/R\\$\\s*[0-9][0-9.,]*/gi,"").trim();
    l=l.replace(/^[-\\u2013\\u2022*\\s]+/,"").trim();
    if(l.length<6)continue;
    if(l.length>cand.length)cand=l;
  }
  cand=cand.split("|")[0].trim();
  var corte=cand.toUpperCase().lastIndexOf("R$");
  if(corte>8)cand=cand.slice(0,corte);
  /* sem expressão regular aqui de propósito: o texto do app passa por
     uma montagem que come as barras invertidas */
  var sobras=" -,;:.|";
  while(cand.length&&sobras.indexOf(cand.charAt(cand.length-1))>=0)cand=cand.slice(0,-1);
  while(cand.length&&(cand.charCodeAt(cand.length-1)===8211||cand.charCodeAt(cand.length-1)===8212))cand=cand.slice(0,-1);
  cand=cand.trim();
  while(cand.length&&sobras.indexOf(cand.charAt(cand.length-1))>=0)cand=cand.slice(0,-1);
  if(cand.length>70){
    var corte=cand.slice(0,70);
    var esp=corte.lastIndexOf(" ");
    cand=corte.slice(0,esp>30?esp:70).trim();
  }
  r.nome=cand;
  return r;
}
function lojaDoLink(u){
  var h2="";
  try{h2=new URL(u).hostname.toLowerCase();}catch(e){return "outra";}
  if(h2.indexOf("shopee")>=0||h2.indexOf("shp.ee")>=0)return "shopee";
  if(h2==="meli.la")return "mercadolivre";
  if(h2.indexOf("mercadoli")>=0)return "mercadolivre";
  if(h2.indexOf("tiktok")>=0)return "tiktokshop";
  return "outra";
}
function paraInput(ms){
  var d=new Date(ms-0+(-4)*3600000);
  return d.toISOString().slice(0,16);
}
function coletarOferta(){
  var det={};
  var ds=document.querySelectorAll("[data-det]");
  for(var i=0;i<ds.length;i++)det[ds[i].getAttribute("data-det")]=ds[i].value.trim();
  return {
    id:editando?editando.id:"",
    nome:el("f_nome").value.trim(), loja:el("f_loja").value,
    link:el("f_link").value.trim(), link_confirmado:el("f_conf").checked,
    preco:el("f_preco").value.trim(), categoria:el("f_cat").value,
    preco_ref:el("f_ref").value.trim(), preco_ref_fonte:el("f_reffonte").value.trim(),
    imagem:el("f_img").value.trim(), problema:el("f_prob").value.trim(),
    cupom:el("f_cupom")?el("f_cupom").value.trim():"",
    destaque:el("f_dest")?el("f_dest").checked:false,
    beneficio:el("f_ben").value.trim(), detalhes:det,
    consultado_em:el("f_quando").value, validade:el("f_val").value,
    status:editando?editando.status:"ativa"
  };
}

/* ---------------- campanhas ---------------- */
function vMarca(){
  var o='<div class="selo">'+
    '<img src="/icone-512.png" alt="">'+
    '<div class="nome">Garimpo</div>'+
    '<div class="lema">achadinhos garimpados todo dia</div></div>';
  o+='<div class="secao">Onde me achar</div>';
  o+=REDES.map(function(r){
    return '<a class="rede" href="'+h(r[2])+'" target="_blank" rel="noopener" style="--cor:'+h(r[3])+'">'+
      '<span class="barra"></span>'+
      '<span class="cresce"><b>'+h(r[0])+'</b><span class="sub">'+h(r[1])+' · '+h(r[4])+'</span></span>'+
      '<span class="seta">›</span></a>';
  }).join("");
  o+='<a class="rede" href="/" target="_blank" rel="noopener" style="--cor:#ee4d2d">'+
     '<span class="barra"></span><span class="cresce"><b>Vitrine</b>'+
     '<span class="sub">todas as ofertas no ar</span></span><span class="seta">›</span></a>';
  if(S.tarefas&&S.tarefas.length){
    o+='<button class="b" id="iratarefas" style="margin-top:14px">Ver as '+S.tarefas.length+' que esperam você</button>';
  }
  o+='<div class="card" style="margin-top:14px"><h2>Link da bio de cada rede</h2>'+
     '<p class="vazio">Use um link diferente em cada bio. Os cliques de quem chegou por ele aparecem separados em Comissões › Cliques.</p>'+
     BIOS.map(function(b){
       return '<div class="linha"><span class="rede-ic '+b[0]+'">'+REDE_IC[b[0]]+'</span><div class="cresce"><div class="tit">'+h(b[1])+'</div>'+
         '<div class="sub">'+h(S.origem+b[2])+'</div></div><button class="b linha2 sec" data-bio="'+h(b[2])+'">Copiar</button></div>';
     }).join("")+'</div>';
  o+='<div class="card"><h2>Levar as redes junto</h2>'+
     '<p class="vazio">Copie este bloco e cole na bio do Instagram, do TikTok ou na descrição do canal.</p>'+
     '<pre id="blocobio">'+h(textoBio())+'</pre>'+
     '<button class="b sec" id="cpbio">Copiar o bloco</button></div>';
  return o;
}
var BIOS=[["instagram","Bio do Instagram","/ig"],["tiktok","Bio do TikTok","/tt"],["telegram","Descrição do Telegram","/?de=telegram"]];
function textoBio(){
  var l=REDES.map(function(r){return r[0]+": "+r[1]+" — "+r[2];});
  l.push("Vitrine: "+location.origin+"/");
  return "Garimpo — achadinhos garimpados todo dia\\n\\n"+l.join("\\n");
}
function ligarMarca(){
  var b=el("cpbio");
  if(b)b.onclick=function(){copiar(textoBio(),this);};
  var bs=document.querySelectorAll("[data-bio]");
  for(var i=0;i<bs.length;i++)bs[i].onclick=function(){copiar(S.origem+this.getAttribute("data-bio"),this);};
  var t=el("iratarefas");
  if(t)t.onclick=function(){view="inicio";pintar();window.scrollTo(0,0);};
}
/* O link de afiliado que você gerou na loja: abre direto a oferta, sem
   passar pelo Garimpo. Se o Sub_id estiver ligado nos Ajustes, leva o
   nome do canal, para o relatório da loja dizer de onde veio a venda. */
function linkAfiliado(o,canal){
  if(!o||!o.link)return "";
  var r=(S.config.campanha_por_loja||{})[o.loja];
  if(!r||!r.ativo||!r.param)return o.link;
  try{
    var u=new URL(o.link);
    if(u.searchParams.has(r.param))return o.link;
    u.searchParams.set(r.param,"garimpo-"+canal);
    return u.toString();
  }catch(e){return o.link;}
}
function linkDoCanal(c,canal){
  /* sempre o link atual da oferta: se você trocar o link, a campanha acompanha */
  var atual=linkAfiliado(ofertaDaCamp(c),canal);
  if(atual)return atual;
  var p=c.pecas[canal];
  if(p&&p.link)return p.link;
  /* campanhas antigas: o link estava escrito no meio da legenda.
     Sem expressão regular de propósito: a montagem da página come as
     barras invertidas e já quebrou aqui uma vez */
  var t=legendaDoCanal(c,canal)||"";
  var i=t.indexOf("/ir/");
  if(i<0)return S.origem+"/ir/"+c.oferta_id+"?c="+canal;
  var ini=t.lastIndexOf("http",i);
  if(ini<0)return "";
  var resto=t.slice(ini), fim=resto.length;
  for(var k=0;k<resto.length;k++){
    var cc=resto.charCodeAt(k);
    if(cc===32||cc===10||cc===13||cc===9){fim=k;break;}
  }
  return resto.slice(0,fim);
}
/* campanhas antigas levam o link do Garimpo (/ir/...) no texto: na hora
   de copiar, ele é trocado pelo link de afiliado direto */
function trocarLinkGarimpo(t,c,canal){
  t=String(t||"");
  var marca=S.origem+"/ir/", i=t.indexOf(marca);
  if(i<0)return t;
  var lk=linkAfiliado(ofertaDaCamp(c),canal);
  if(!lk)return t;
  var fim=i;
  while(fim<t.length){var cc=t.charCodeAt(fim);if(cc===32||cc===10||cc===13||cc===9)break;fim++;}
  return t.slice(0,i)+lk+t.slice(fim);
}
function legendaDoCanal(c,canal){
  if(canal==="whatsapp")return trocarLinkGarimpo(c.pecas.whatsapp.texto,c,"whatsapp");
  if(canal==="tiktok")return c.pecas.tiktok.legenda;
  return c.pecas.instagram.legenda;
}
function fotoDaCampanha(c){
  var o=ofertaDaCamp(c);
  return o&&o.imagem?o.imagem:"";
}
/* Um toque por rede. O WhatsApp abre direto com o texto. No Instagram e
   no TikTok o app monta a arte, abre a folha de compartilhar com ela e já
   deixa na área de transferência o que você vai precisar colar:
   no Stories, o link (para a figurinha); no Feed e no TikTok, a legenda. */
function postarNoCanal(id,canal,bt,formato){
  var c=acharCamp(id);
  if(!c)return;
  formato=formato||"story";
  var paraFigurinha=canal==="instagram"&&formato==="story";
  var texto=paraFigurinha?linkDoCanal(c,canal):legendaDoCanal(c,canal);

  /* A área de transferência só aceita escrita enquanto o toque ainda
     "vale". Por isso a cópia é a PRIMEIRA coisa, antes de qualquer espera. */
  var copiou=false;
  try{
    if(navigator.clipboard&&navigator.clipboard.writeText){
      navigator.clipboard.writeText(texto).catch(function(){});
      copiou=true;
    }
  }catch(e){}

  if(canal==="whatsapp"){
    window.open("https://wa.me/?text="+encodeURIComponent(texto),"_blank");
    return;
  }
  var o=ofertaDaCamp(c);
  if(!o){toast("Oferta não encontrada.",true);return;}
  dicaPostagem={canal:canal,id:id,copiou:copiou,formato:formato,figurinha:paraFigurinha};
  var orig=bt.textContent;
  bt.disabled=true;bt.textContent="Montando a arte...";
  gerarArte(o,formato,paraFigurinha?"link":"bio").then(function(bl){
    var arq=new File([bl],nomeArquivo(o,formato),{type:"image/png"});
    bt.disabled=false;bt.textContent=orig;
    if(!(navigator.share&&navigator.canShare&&navigator.canShare({files:[arq]}))){
      salvarArquivo(bl,arq.name);dicaPostagem.baixou=true;pintar();return;
    }
    return navigator.share({files:[arq]}).then(function(){pintar();},function(err){
      if(err&&err.name==="AbortError"){dicaPostagem=null;pintar();return;}
      /* o celular achou que passou tempo demais desde o toque: um toque novo resolve */
      dicaPostagem.pendente=arq;pintar();
    });
  }).catch(function(){
    bt.disabled=false;bt.textContent=orig;
    dicaPostagem.semfoto=true;pintar();
  });
}
function blocoDica(){
  if(!dicaPostagem)return "";
  var d=dicaPostagem,n=nomeCanal(d.canal),ref=h(d.id)+'|'+h(d.canal);
  var t;
  if(d.pendente){
    t='<div class="achado"><b>A arte está pronta.</b><br>Toque abaixo para abrir o '+h(n)+' com ela.'+
      '<button class="b" id="dicashare" style="margin-top:10px">Compartilhar a arte</button>';
  }else if(d.semfoto){
    t='<div class="aviso"><b>Não consegui montar a arte.</b><br>Use “Baixar Story” e escolha a imagem da galeria dentro do '+h(n)+'.<br><br>';
  }else if(d.baixou){
    t='<div class="achado"><b>A arte foi salva no aparelho.</b><br>Abra o '+h(n)+' e escolha a imagem na galeria.<br><br>';
  }else{
    t='<div class="achado"><b>Arte enviada para o '+h(n)+'.</b><br>';
  }
  if(!d.pendente){
    if(d.figurinha)t+=(d.copiou?'O link já está copiado: no Stories, toque em figurinhas › Link e cole.':'Copie o link abaixo e cole na figurinha de Link do Stories.');
    else t+=(d.copiou?'A legenda já está copiada: toque no campo de legenda do '+h(n)+' e segure para colar.':'Copie a legenda abaixo e cole no campo de legenda do '+h(n)+'.');
  }
  t+='<div class="acoes">'+
     (d.figurinha?'':'<button class="b linha2 sec" data-dica="'+ref+'">Copiar legenda</button>')+
     '<button class="b linha2 sec" data-dicalink="'+ref+'">Copiar link</button></div>'+
     '<div class="acoes"><button class="b linha2" data-ok="'+ref+'">Já postei</button>'+
     '<button class="b linha2 sec" id="fechardica">Fechar</button></div></div>';
  return t;
}
function textoGarimpo(r){
  if(!r||r.erro&&!r.cadastradas)
    return {ruim:true,texto:"A Shopee não respondeu o que eu esperava: "+((r&&r.erro)||"sem resposta")};
  if(!r.cadastradas){
    var t="Olhei "+(r.vistas||0)+" produtos e nenhum passou nos seus critérios";
    if(r.recusadas)t+=" ("+r.recusadas+" ficaram de fora por comissão, vendas ou nota)";
    return {ruim:true,texto:t+". Afrouxe os critérios em Ajustes e tente de novo."};
  }
  var t="Garimpei "+r.cadastradas+" oferta"+(r.cadastradas>1?"s":"")+" de "+(r.vistas||0)+" produtos olhados. ";
  t+="Elas entraram como rascunho: falta você escrever o benefício de cada uma e aprovar.";
  if(r.erros&&r.erros.length)t+=" Uma das buscas falhou: "+r.erros[0];
  return {ruim:false,texto:t};
}
function vCampanhas(){
  var dica=blocoDica();
  var vivas=S.campanhas.filter(function(c){return c.status!=="descartada";});
  if(!vivas.length)return dica+'<div class="card"><h2>Campanhas</h2><p class="vazio">Nenhuma campanha ainda. Em Ofertas, toque em “Campanha” para o robô de criação montar as peças.</p></div>';
  var grupos=[
    ["Esperando sua aprovação", vivas.filter(function(c){return c.status==="rascunho";})],
    ["Falta você postar", vivas.filter(function(c){return c.status!=="rascunho"&&pendentesManuais(c).length;})],
    ["Prontas", vivas.filter(function(c){return c.status!=="rascunho"&&!pendentesManuais(c).length;})]
  ];
  return dica+grupos.filter(function(g){return g[1].length;}).map(function(g){
    return '<div class="secao">'+h(g[0])+' <span>'+g[1].length+'</span></div>'+g[1].map(cartaoCampanha).join("");
  }).join("");
}
function pendentesManuais(c){
  var res=c.resultados||{};
  return c.canais.filter(function(x){return MANUAIS[x]&&!(res[x]&&res[x].status==="publicado");});
}
function cartaoCampanha(c){
    var of=S.ofertas.filter(function(x){return x.id===c.oferta_id;})[0]||{};
    var st={rascunho:"al",aprovada:"ok",publicada:"ok",descartada:"no"}[c.status]||"";
    var res=c.resultados||{};
    var pubs=c.canais.filter(function(x){return res[x]&&res[x].status==="publicado";});
    var falhou=c.canais.filter(function(x){return res[x]&&res[x].status==="falhou";});
    var faltam=c.canais.filter(function(x){return MANUAIS[x]&&!(res[x]&&res[x].status==="publicado");});

    var o='<div class="card camp">';
    o+='<div class="cab">'+
      (of.imagem?'<img class="minifoto" src="'+h(of.imagem)+'" alt="">':'<div class="minifoto"></div>')+
      '<div class="cresce"><div class="tit">'+h(c.nome)+'</div>'+
      '<div class="sub">'+h(precoCurto(of.preco))+' · '+h(lojaNome(of.loja))+' · '+c.canais.length+' canais</div>'+
      (c.reprise?'<div class="mini"><span class="tag gar">🔁 reprise'+(c.motivo?': '+h(c.motivo):'')+'</span></div>':'')+'</div>'+
      '<span class="tag '+st+'">'+h(c.status)+'</span></div>';

    o+='<div class="passo">';
    if(c.status==="descartada"){
      o+='<p class="frase">Campanha descartada.</p>';
    }else if(c.status==="rascunho"){
      if((c.pendencias||[]).length){
        o+='<p class="frase">Antes de publicar, falta: '+h(c.pendencias.join("; "))+'</p>';
      }else{
        o+='<p class="frase">Pronta. Ao aprovar, o Garimpo publica sozinho no Telegram e na vitrine.</p>';
      }
      o+='<label>Publicar em (hora de '+h(S.fuso)+')</label><input type="datetime-local" data-qd="'+c.id+'" value="'+h(S.agora)+'">';
      o+='<button class="b" data-ap="'+c.id+'">Aprovar campanha</button>';
    }else{
      if(pubs.length)o+='<p class="frase">No ar em '+h(pubs.map(nomeCanal).join(", "))+'.</p>';
      if(falhou.length)o+='<div class="aviso">Não saiu em '+h(falhou.map(nomeCanal).join(", "))+'. Abra as peças abaixo para tentar de novo.</div>';
      if(faltam.length){
        o+='<p class="frase">Falta você postar em '+h(faltam.map(nomeCanal).join(" e "))+'. A arte e a legenda já estão prontas: um toque abre a rede com tudo.</p>';
        o+=faltam.map(function(x){
          var r2=res[x]||{}, bts, sub;
          if(x==="instagram"){
            sub="Stories leva o link na figurinha · Feed leva a legenda";
            bts='<button class="b linha2" data-abrir="'+c.id+'|instagram|story">Stories</button>'+
                '<button class="b linha2" data-abrir="'+c.id+'|instagram|feed">Feed</button>';
          }else if(x==="tiktok"){
            sub="foto vertical com a legenda copiada · roteiro de vídeo abaixo";
            bts='<button class="b linha2" data-abrir="'+c.id+'|tiktok|story">Postar foto</button>';
          }else{
            sub="abre o WhatsApp com o texto pronto";
            bts='<button class="b linha2" data-abrir="'+c.id+'|'+x+'">Postar</button>';
          }
          return '<div class="canalpend"><div class="cab2"><span class="rede-ic '+x+'">'+(REDE_IC[x]||"")+'</span>'+
            '<div class="cresce"><b>'+nomeCanal(x)+'</b>'+(r2.avisado?' <span class="tag al">avisei no Telegram</span>':'')+
            '<div class="sub2">'+sub+'</div></div></div>'+
            '<div class="acoes">'+bts+
            '<button class="b linha2 sec" data-link2="'+c.id+'|'+x+'">Link</button>'+
            '<button class="b linha2 sec" data-ok="'+c.id+'|'+x+'">Já postei</button></div></div>';
        }).join("");
      }else if(!falhou.length){
        o+='<p class="frase">Nada pendente aqui.</p>';
      }
    }
    o+='</div>';

    o+='<details class="tudo"><summary>Peças, canais e mais opções</summary>';

    o+='<h3>Canais</h3><div>';
    o+=CANAIS.map(function(ca){
      var marcado=c.canais.indexOf(ca[0])>=0;
      var r=res[ca[0]];
      var info="";
      if(r&&r.status==="publicado")info=' <span class="tag ok">publicado</span>';
      else if(r&&r.status==="aguardando_voce")info=' <span class="tag al">esperando você</span>';
      else if(r&&r.status==="falhou")info=' <span class="tag no">falhou: '+h(r.erro||"")+'</span>';
      return '<div class="chk"><input type="checkbox" data-can="'+c.id+'|'+ca[0]+'"'+(marcado?" checked":"")+'><span>'+ca[1]+info+'</span></div>';
    }).join("");
    o+='</div>';

    o+='<h3>Telegram</h3><pre>'+h(c.pecas.telegram.texto)+'</pre><button class="b linha2 sec" data-cp="tg|'+c.id+'" style="margin-top:6px">Copiar texto</button>';
    o+='<h3>Artes prontas</h3><div class="acoes"><button class="b linha2 sec" data-story="'+c.id+'|story">Baixar Story</button>'+
       '<button class="b linha2 sec" data-story="'+c.id+'|feed">Baixar Feed</button></div>';

    o+='<details><summary>Roteiro do TikTok e as cenas para filmar</summary>';
    o+='<pre>'+h(c.pecas.tiktok.legendas.join("\\n")+"\\n\\n"+c.pecas.tiktok.cenas.join("\\n")+"\\n\\n"+c.pecas.tiktok.chamada+"\\n"+c.pecas.tiktok.hashtags)+'</pre>';
    o+='<button class="b linha2 sec" data-cp="tt|'+c.id+'" style="margin-top:6px">Copiar roteiro</button></details>';

    o+='<details><summary>Instagram: Reels, Stories e carrossel</summary>';
    o+='<pre>'+h("REELS\\n"+c.pecas.instagram.reels.roteiro.join("\\n")+"\\n\\nCENAS\\n"+c.pecas.instagram.reels.cenas.join("\\n")+"\\n\\nSTORIES\\n"+c.pecas.instagram.stories.join("\\n")+"\\n\\nCARROSSEL\\n"+c.pecas.instagram.carrossel.join("\\n")+"\\n\\nLEGENDA\\n"+c.pecas.instagram.legenda)+'</pre>';
    o+='<button class="b linha2 sec" data-cp="ig|'+c.id+'" style="margin-top:6px">Copiar legenda</button></details>';

    o+='<details><summary>WhatsApp e vitrine</summary>'+
       '<h3>Para status, canal ou grupo</h3><pre>'+h(c.pecas.whatsapp.texto)+'</pre>'+
       '<button class="b linha2 sec" data-cp="wa|'+c.id+'" style="margin-top:6px">Copiar</button>'+
       '<h3>Para lista de transmissão</h3>'+
       '<p class="sub">Esta leva a saída "responda SAIR", que quem recebe por lista precisa ter.</p>'+
       '<pre>'+h(c.pecas.whatsapp.lista||c.pecas.whatsapp.texto)+'</pre>'+
       '<button class="b linha2 sec" data-cp="wal|'+c.id+'" style="margin-top:6px">Copiar</button>'+
       '<h3>Vitrine</h3><pre>'+h(c.pecas.vitrine.texto)+'</pre></details>';

    if(c.status==="rascunho"||c.status==="aprovada"){
      o+='<h3>Mais opções</h3>';
      o+='<button class="b sec" data-tgap="'+c.id+'">Pedir aprovação no meu Telegram</button>';
      o+='<button class="b sec" data-refazer="'+c.id+'">Refazer peças com os dados atuais</button>';
      o+='<button class="b perigo" data-ds="'+c.id+'">Descartar campanha</button>';
    }
    o+='</details></div>';
    return o;
}
function ligarCampanhas(){
  var dcs=document.querySelectorAll("[data-dica]");
  for(var y=0;y<dcs.length;y++)dcs[y].onclick=function(){
    var pr=this.getAttribute("data-dica").split("|");
    var cc=acharCamp(pr[0]);
    if(cc)copiar(legendaDoCanal(cc,pr[1]),this);
  };
  var dls=document.querySelectorAll("[data-dicalink],[data-link2]");
  for(var w=0;w<dls.length;w++)dls[w].onclick=function(){
    var pr=(this.getAttribute("data-dicalink")||this.getAttribute("data-link2")).split("|");
    var cc=acharCamp(pr[0]);
    if(cc)copiar(linkDoCanal(cc,pr[1]),this);
  };
  if(el("fechardica"))el("fechardica").onclick=function(){dicaPostagem=null;pintar();};
  var abs=document.querySelectorAll("[data-abrir]");
  for(var z=0;z<abs.length;z++)abs[z].onclick=function(){
    var pr=this.getAttribute("data-abrir").split("|");
    postarNoCanal(pr[0],pr[1],this,pr[2]);
  };
  var cps=document.querySelectorAll("[data-cp]");
  for(var i=0;i<cps.length;i++)cps[i].onclick=function(){
    var p=this.getAttribute("data-cp").split("|"), c=acharCamp(p[1]), t="";
    if(p[0]==="tg")t=c.pecas.telegram.texto;
    if(p[0]==="tt")t=c.pecas.tiktok.legendas.join("\\n")+"\\n\\n"+c.pecas.tiktok.cenas.join("\\n")+"\\n\\n"+c.pecas.tiktok.chamada+"\\n"+c.pecas.tiktok.hashtags;
    if(p[0]==="ig")t=c.pecas.instagram.legenda;
    if(p[0]==="wa")t=trocarLinkGarimpo(c.pecas.whatsapp.texto,c,"whatsapp");
    if(p[0]==="wal")t=c.pecas.whatsapp.lista||c.pecas.whatsapp.texto;
    copiar(t,this);
  };
  var aps=document.querySelectorAll("[data-ap]");
  for(var j=0;j<aps.length;j++)aps[j].onclick=function(){
    var id=this.getAttribute("data-ap");
    var q=document.querySelector('[data-qd="'+id+'"]');
    this.disabled=true;this.textContent="Aprovando...";
    api("/api/campanha/acao",{id:id,acao:"aprovar",quando:q?q.value:""}).then(function(r){
      if(r.ok===false){alert("Antes de aprovar, resolva: "+(r.pendencias||[]).join("; "));}
      return carregar();
    });
  };
  var ds=document.querySelectorAll("[data-ds]");
  for(var k=0;k<ds.length;k++)ds[k].onclick=function(){
    if(!confirm("Descartar esta campanha?"))return;
    api("/api/campanha/acao",{id:this.getAttribute("data-ds"),acao:"descartar"}).then(carregar);
  };
  var tgs=document.querySelectorAll("[data-tgap]");
  for(var m=0;m<tgs.length;m++)tgs[m].onclick=function(){
    this.textContent="Enviado ao Telegram";
    api("/api/campanha/acao",{id:this.getAttribute("data-tgap"),acao:"pedir_aprovacao_telegram"});
  };
  var sts=document.querySelectorAll("[data-story]");
  for(var q3=0;q3<sts.length;q3++)sts[q3].onclick=function(){
    var pr=this.getAttribute("data-story").split("|");
    baixarArte(acharCamp(pr[0]),pr[1]||"story",this);
  };
  var rfz=document.querySelectorAll("[data-refazer]");
  for(var q4=0;q4<rfz.length;q4++)rfz[q4].onclick=function(){
    this.disabled=true;this.textContent="Refazendo...";
    api("/api/campanha/acao",{id:this.getAttribute("data-refazer"),acao:"refazer_pecas"}).then(function(r){
      toast(r.ok?"Peças refeitas":"Não deu: "+(r.erro||""),!r.ok);return carregar();
    });
  };
  if(el("dicashare"))el("dicashare").onclick=function(){
    var arq=dicaPostagem&&dicaPostagem.pendente;
    if(!arq)return;
    navigator.share({files:[arq]}).then(function(){dicaPostagem.pendente=null;pintar();},function(err){
      if(err&&err.name==="AbortError")return;
      salvarArquivo(arq,arq.name);dicaPostagem.pendente=null;dicaPostagem.baixou=true;pintar();
    });
  };
  var oks=document.querySelectorAll("[data-ok]");
  for(var n=0;n<oks.length;n++)oks[n].onclick=function(){
    var p=this.getAttribute("data-ok").split("|");
    if(dicaPostagem&&dicaPostagem.id===p[0])dicaPostagem=null;
    this.disabled=true;
    api("/api/campanha/acao",{id:p[0],acao:"concluir_manual",canal:p[1]}).then(function(){toast("Marcado como postado no "+nomeCanal(p[1]));return carregar();});
  };
  var cans=document.querySelectorAll("[data-can]");
  for(var q2=0;q2<cans.length;q2++)cans[q2].onchange=function(){
    var p=this.getAttribute("data-can").split("|"), c=acharCamp(p[0]);
    var lista=c.canais.slice(), i2=lista.indexOf(p[1]);
    if(this.checked&&i2<0)lista.push(p[1]);
    if(!this.checked&&i2>=0)lista.splice(i2,1);
    api("/api/campanha/salvar",{id:c.id,canais:lista}).then(carregar);
  };
}
/* as características só aparecem depois que a categoria é escolhida,
   então o que a loja mandou fica guardado e é aplicado quando os
   campos existirem */
function aplicarDetalhes(){
  var ds=document.querySelectorAll("[data-det]"), n=0;
  for(var i=0;i<ds.length;i++){
    var k=ds[i].getAttribute("data-det");
    if(detalhesPuxados[k]&&!ds[i].value){ds[i].value=detalhesPuxados[k];n++;}
  }
  return n;
}
/* Arte pronta para postar: Stories e TikTok em 1080x1920, Feed em 1080x1350.
   Fundo claro de anúncio, a foto inteira num cartão, preço grande e a
   chamada certa para cada rede. Tudo que importa fica fora das bordas que
   o Instagram cobre com o nome do perfil e a caixa de resposta. */
function fotoProxy(u){
  if(!u)return "";
  if(u.indexOf(S.origem)===0||u.charAt(0)==="/")return u;
  return S.origem+"/foto?u="+encodeURIComponent(u);
}
function quebrarTexto(g,texto,largura,limite){
  var palavras=String(texto||"").split(" "),linhas=[],atual="";
  for(var i=0;i<palavras.length;i++){
    var tenta=atual?atual+" "+palavras[i]:palavras[i];
    if(g.measureText(tenta).width>largura&&atual){linhas.push(atual);atual=palavras[i];}
    else atual=tenta;
    if(linhas.length>=limite)break;
  }
  if(atual&&linhas.length<limite)linhas.push(atual);
  return linhas;
}
function carregarFontes(){
  try{
    if(!document.fonts||!document.fonts.load)return Promise.resolve();
    var espera=Promise.all([
      document.fonts.load("800 50px Outfit"),document.fonts.load("700 50px Outfit"),
      document.fonts.load("400 40px Inter"),document.fonts.load("600 40px Inter")
    ]).catch(function(){});
    /* sem internet boa a fonte pode não vir: depois de 2,5 s desenha com a do sistema */
    return Promise.race([espera,new Promise(function(ok){setTimeout(ok,2500);})]);
  }catch(e){return Promise.resolve();}
}
function fotoGrande(u){
  if(u&&u.indexOf("mlstatic.com")>=0&&u.indexOf("D_NQ_NP_2X_")<0)return u.replace("D_NQ_NP_","D_NQ_NP_2X_");
  return u;
}
function pilula(g,x,y,w,h,r){
  g.beginPath();
  g.moveTo(x+r,y);g.lineTo(x+w-r,y);g.quadraticCurveTo(x+w,y,x+w,y+r);
  g.lineTo(x+w,y+h-r);g.quadraticCurveTo(x+w,y+h,x+w-r,y+h);
  g.lineTo(x+r,y+h);g.quadraticCurveTo(x,y+h,x,y+h-r);
  g.lineTo(x,y+r);g.quadraticCurveTo(x,y,x+r,y);
  g.closePath();
}
/* nome comprido não pode vazar: a fonte encolhe até caber nas linhas */
function ajustarNome(g,nome,largura,maxLinhas,tamIni,tamMin,familia,peso){
  var tam=tamIni,linhas;
  while(true){
    g.font=peso+" "+tam+"px "+familia;
    linhas=quebrarTexto(g,nome,largura,99);
    var maior=0;
    for(var i=0;i<linhas.length;i++)maior=Math.max(maior,g.measureText(linhas[i]).width);
    if((linhas.length<=maxLinhas&&maior<=largura)||tam<=tamMin)break;
    tam-=3;
  }
  if(linhas.length>maxLinhas){
    linhas=linhas.slice(0,maxLinhas);
    var u=linhas[maxLinhas-1],corte=u.lastIndexOf(" ");
    linhas[maxLinhas-1]=(corte>8?u.slice(0,corte):u)+"...";
  }
  return {tam:tam,linhas:linhas};
}
function carregarImg(u,alt){
  return new Promise(function(ok){
    if(!u){ok(null);return;}
    var img=new Image(),tentou=false;
    img.crossOrigin="anonymous";
    img.onload=function(){ok(img);};
    img.onerror=function(){if(alt&&!tentou){tentou=true;img.src=alt;return;}ok(null);};
    img.src=u;
  });
}
function nomeCurto(n){
  n=String(n||"").trim();
  if(n.length<=38)return n;
  var c=n.slice(0,38),e=c.lastIndexOf(" ");
  return c.slice(0,e>18?e:38);
}
function numPreco(p){return Number(String(p||"").replace(/[^0-9,.]/g,"").split(".").join("").replace(",","."))||0;}
/* destino: "link" = Stories do Instagram (figurinha de link); "bio" = feed, TikTok e download */
function gerarArte(o,formato,destino){
  return carregarFontes().then(function(){
    return Promise.all([
      o.imagem?carregarImg(fotoProxy(fotoGrande(o.imagem)),fotoProxy(o.imagem)):Promise.resolve(null),
      carregarImg("/icone-192.png")
    ]);
  }).then(function(r){return desenharArte(o,formato,destino,r[0],r[1]);});
}
function desenharArte(o,formato,destino,foto,icone){
  var story=formato!=="feed";
  var L=1080,A=story?1920:1350,M=story?80:64;
  var Y=story?{topo:250,cy:340,ch:820,gap:96,cta:1572,ctaH:118,aviso:1752}
             :{topo:92,cy:152,ch:680,gap:82,cta:1146,ctaH:92,aviso:1326};
  var cv=document.createElement("canvas");cv.width=L;cv.height=A;
  var g=cv.getContext("2d");
  g.imageSmoothingEnabled=true;g.imageSmoothingQuality="high";
  var OUT="Outfit, Inter, system-ui, sans-serif", INT="Inter, system-ui, sans-serif";
  var TINTA="#17140f",SUAVE="#7a736a",MARCA="#ee4d2d",MARCA2="#ff7b47",ESCURO="#c43a1c",VERDE="#137a46";
  var larg=L-M*2;

  /* fundo claro com um brilho quente nos cantos */
  g.fillStyle="#faf7f3";g.fillRect(0,0,L,A);
  var r1=g.createRadialGradient(L,0,0,L,0,A*.55);r1.addColorStop(0,"rgba(255,123,71,.20)");r1.addColorStop(1,"rgba(255,123,71,0)");
  g.fillStyle=r1;g.fillRect(0,0,L,A);
  var r2=g.createRadialGradient(0,A,0,0,A,A*.5);r2.addColorStop(0,"rgba(214,160,60,.14)");r2.addColorStop(1,"rgba(214,160,60,0)");
  g.fillStyle=r2;g.fillRect(0,0,L,A);

  /* topo: marca e selo */
  var tamIc=story?68:58;
  if(icone){g.save();pilula(g,M,Y.topo-tamIc+12,tamIc,tamIc,tamIc*.28);g.clip();g.drawImage(icone,M,Y.topo-tamIc+12,tamIc,tamIc);g.restore();}
  g.textAlign="left";g.textBaseline="alphabetic";
  g.fillStyle=TINTA;g.font="800 "+(story?54:46)+"px "+OUT;
  g.fillText("Garimpo",M+(icone?tamIc+18:0),Y.topo);
  var cat=(S.categorias.filter(function(k){return k.slug===o.categoria;})[0]||{}).nome;
  var selo=o.destaque?"ACHADO DO DIA":(cat?cat.toUpperCase():"ACHADINHO");
  g.font="700 "+(story?26:22)+"px "+INT;
  var ws=g.measureText(selo).width+48,hs=story?56:48;
  g.fillStyle=o.destaque?"#fdf0d4":"#ffffff";
  pilula(g,L-M-ws,Y.topo-hs+12,ws,hs,hs/2);g.fill();
  if(!o.destaque){g.strokeStyle="#ece6de";g.lineWidth=2;g.stroke();}
  g.fillStyle=o.destaque?"#9a6a0c":SUAVE;g.textAlign="center";
  g.fillText(selo,L-M-ws/2,Y.topo-hs/2+12+(story?9:8));

  /* cartão com a foto inteira */
  g.save();
  g.shadowColor="rgba(70,40,15,.16)";g.shadowBlur=70;g.shadowOffsetY=28;
  g.fillStyle="#ffffff";pilula(g,M,Y.cy,larg,Y.ch,48);g.fill();
  g.restore();
  g.save();pilula(g,M,Y.cy,larg,Y.ch,48);g.clip();
  if(foto){
    var pad=story?56:44,bw=larg-pad*2,bh=Y.ch-pad*2;
    var e=Math.min(bw/foto.width,bh/foto.height),lw=foto.width*e,lh=foto.height*e;
    g.drawImage(foto,M+pad+(bw-lw)/2,Y.cy+pad+(bh-lh)/2,lw,lh);
  }else{
    g.fillStyle="#f3efe9";g.fillRect(M,Y.cy,larg,Y.ch);
    g.fillStyle="#b6aea4";g.font="500 40px "+INT;g.textAlign="center";
    g.fillText("sem foto",L/2,Y.cy+Y.ch/2);
  }
  g.restore();

  /* loja e cupom dentro do cartão, embaixo */
  var loja={shopee:"Shopee",mercadolivre:"Mercado Livre",tiktokshop:"TikTok Shop"}[o.loja]||"";
  var py=Y.cy+Y.ch-(story?32:26), ph=story?54:46;
  g.textAlign="center";
  if(loja){
    g.font="600 "+(story?25:22)+"px "+INT;
    var wl=g.measureText(loja).width+40;
    g.fillStyle="rgba(243,239,233,.96)";pilula(g,M+28,py-ph,wl,ph,ph/2);g.fill();
    g.fillStyle=SUAVE;g.fillText(loja,M+28+wl/2,py-ph/2+(story?9:8));
  }
  if(o.cupom){
    var tc="CUPOM "+String(o.cupom).toUpperCase();
    g.font="800 "+(story?26:23)+"px "+INT;
    var wc=g.measureText(tc).width+44;
    g.fillStyle="#fff0ea";pilula(g,L-M-28-wc,py-ph,wc,ph,ph/2);g.fill();
    g.setLineDash([9,7]);g.strokeStyle=MARCA;g.lineWidth=2.5;g.stroke();g.setLineDash([]);
    g.fillStyle=ESCURO;g.fillText(tc,L-M-28-wc/2,py-ph/2+(story?9:8));
  }

  /* selo de desconto no canto do cartão */
  var a=numPreco(o.preco_ref),b=numPreco(o.preco);
  var desc=(o.preco_ref&&o.preco_ref_fonte&&a&&b&&a>b)?Math.round((1-b/a)*100):0;
  if(desc>0){
    var rr=story?96:82,cx=L-M-rr+18,cy=Y.cy+rr-18;
    g.save();g.shadowColor="rgba(19,122,70,.35)";g.shadowBlur=30;g.shadowOffsetY=10;
    g.fillStyle=VERDE;g.beginPath();g.arc(cx,cy,rr,0,Math.PI*2);g.fill();g.restore();
    g.fillStyle="#fff";g.textAlign="center";
    g.font="800 "+(story?58:50)+"px "+OUT;g.fillText("-"+desc+"%",cx,cy+(story?12:10));
    g.font="700 "+(story?24:21)+"px "+INT;g.fillText("OFF",cx,cy+(story?46:40));
  }

  /* nome */
  g.textAlign="left";g.fillStyle=TINTA;
  var n=ajustarNome(g,o.nome||"",larg,2,story?60:50,story?42:36,OUT,"700");
  g.font="700 "+n.tam+"px "+OUT;
  var y=Y.cy+Y.ch+Y.gap, passo=Math.round(n.tam*1.15);
  for(var i=0;i<n.linhas.length;i++){g.fillText(n.linhas[i],M,y);if(i<n.linhas.length-1)y+=passo;}

  /* preço: R$ pequeno, número grande, centavos pequenos */
  var pt=precoTexto(o.preco), sp=pt.indexOf(" "), vg=pt.lastIndexOf(",");
  var cif=sp>0?pt.slice(0,sp):"", inteiro=sp>0?pt.slice(sp+1,vg>sp?vg:pt.length):pt, cent=vg>sp?pt.slice(vg):"";
  var big=story?150:118, peq=Math.round(big*.36);
  var yp=y+Math.round(big*(story?1.05:.98));
  var x=M;
  g.fillStyle=ESCURO;
  if(cif){g.font="700 "+peq+"px "+OUT;g.fillText(cif,x,yp-big*.52);x+=g.measureText(cif).width+10;}
  g.font="800 "+big+"px "+OUT;g.fillText(inteiro,x,yp);x+=g.measureText(inteiro).width+4;
  if(cent){g.font="700 "+peq+"px "+OUT;g.fillText(cent,x,yp-big*.52);x+=g.measureText(cent).width;}
  if(desc>0){
    var de=precoTexto(o.preco_ref);
    g.font="500 "+(story?36:30)+"px "+INT;g.fillStyle=SUAVE;
    var wde=g.measureText(de).width, xd=x+28, yd=yp-big*.2;
    if(xd+wde>L-M){xd=M;yd=yp-big-14;}
    g.fillText(de,xd,yd);
    g.strokeStyle=SUAVE;g.lineWidth=3;g.beginPath();g.moveTo(xd,yd-11);g.lineTo(xd+wde,yd-11);g.stroke();
  }

  /* chamada */
  var grad=g.createLinearGradient(0,Y.cta,0,Y.cta+Y.ctaH);grad.addColorStop(0,MARCA2);grad.addColorStop(1,MARCA);
  g.save();g.shadowColor="rgba(196,58,28,.35)";g.shadowBlur=40;g.shadowOffsetY=16;
  g.fillStyle=grad;pilula(g,M,Y.cta,larg,Y.ctaH,Y.ctaH/2);g.fill();g.restore();
  var chamada=destino==="link"?"TOQUE NO LINK AQUI EMBAIXO":"LINK NA BIO";
  g.fillStyle="#fff";g.textAlign="center";g.font="700 "+(story?44:38)+"px "+OUT;
  g.fillText(chamada,L/2,Y.cta+Y.ctaH/2+(story?15:13));
  g.fillStyle=SUAVE;g.font="500 "+(story?28:24)+"px "+INT;
  g.fillText(destino==="link"?"ou procure por “"+nomeCurto(o.nome)+"” na vitrine":"procure por “"+nomeCurto(o.nome)+"” na vitrine",L/2,Y.cta+Y.ctaH+(story?56:42));
  g.fillStyle="#a39b91";g.font="400 "+(story?22:19)+"px "+INT;
  g.fillText("#publi",L/2,story?Y.aviso+56:Y.aviso);

  return new Promise(function(ok,falha){
    cv.toBlob(function(bl){bl?ok(bl):falha(new Error("arte"));},"image/png");
  });
}
function nomeArquivo(o,formato){
  var base=String(o.nome||"oferta").toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g,"-").slice(0,40);
  return "garimpo-"+formato+"-"+base+".png";
}
function salvarArquivo(blob,nome){
  var a=document.createElement("a");
  a.href=URL.createObjectURL(blob);a.download=nome;
  document.body.appendChild(a);a.click();document.body.removeChild(a);
  setTimeout(function(){URL.revokeObjectURL(a.href);},8000);
}
function ofertaDaCamp(c){return S.ofertas.filter(function(x){return x.id===c.oferta_id;})[0];}
function baixarArte(camp,formato,bt){
  var o=ofertaDaCamp(camp);
  if(!o){toast("Oferta não encontrada.",true);return;}
  var orig=bt.textContent;
  bt.disabled=true;bt.textContent="Montando...";
  gerarArte(o,formato,"bio").then(function(bl){
    salvarArquivo(bl,nomeArquivo(o,formato));
    toast(formato==="feed"?"Post do Feed salvo (1080x1350)":"Story salvo (1080x1920)");
  }).catch(function(){toast("Não consegui montar a arte.",true);})
  .then(function(){bt.disabled=false;bt.textContent=orig;});
}
function precoTexto(p){
  var v=Number(String(p||"").replace(/[^0-9,.-]/g,"").replace(/\\.(?=\\d{3}\\b)/g,"").replace(",","."));
  if(!isFinite(v)||!v)return String(p||"");
  var partes=v.toFixed(2).split(".");
  return "R$ "+partes[0].replace(/\\B(?=(\\d{3})+(?!\\d))/g,".")+","+partes[1];
}
function acharCamp(id){
  return S.campanhas.filter(function(x){return x.id===id;})[0];
}
function copiar(t,bt){
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(t).then(function(){
      var v=bt.textContent;bt.textContent="Copiado!";setTimeout(function(){bt.textContent=v;},1500);
    }).catch(function(){alert("Selecione o texto e copie na mão.");});
  }else alert("Selecione o texto e copie na mão.");
}

/* ---------------- calendário / fila ---------------- */
function vAgenda(){
  var o='<div class="card"><h2>Fila de publicação</h2>';
  if(!S.fila.length)o+='<p class="vazio">Nada na fila. Aprove uma campanha para ela entrar aqui.</p>';
  o+=S.fila.map(function(f){
    var c=acharCamp(f.campanha_id);
    var tag=f.status==="revisar"?'<span class="tag no">pausado para revisão</span>'
      :(f.adiado_por==="limite"?'<span class="tag no">adiado pelo limite do dia</span>':'<span class="tag al">na fila</span>');
    return '<div class="item"><div class="topo"><div class="cresce"><div class="tit">'+h(quandoTexto(f.quando))+' · '+nomeCanal(f.canal)+'</div>'+
      '<div class="sub">'+h(c?c.nome:"campanha apagada")+(f.erro?" — "+h(f.erro):"")+'</div><div class="mini">'+tag+'</div></div>'+
      '</div>'+
      '<div class="acoes"><button class="b linha2" data-ja="'+h(f.id)+'">Publicar agora</button>'+
      '<button class="b linha2 sec perigo" data-rm="'+h(f.id)+'">Tirar da fila</button></div></div>';
  }).join("");
  o+='<button class="b" id="processar">Publicar o que já venceu agora</button>';
  o+='<div class="aviso">A fila anda sozinha a cada 5 minutos pelo Cron Trigger da Cloudflare, mesmo com o app fechado. Uma publicação por vez: se duas rodadas caírem juntas, uma espera a próxima passada, para nada sair repetido no canal.</div></div>';

  o+='<div class="card"><h2>Registro</h2>';
  o+=(S.log.length?S.log.map(function(l){
    return '<div class="linha"><div class="cresce"><div class="tit">'+h(quandoTexto(l.em))+' · '+h(l.tipo)+'</div><div class="sub">'+h(l.texto)+'</div></div></div>';
  }).join(""):'<p class="vazio">Sem registros ainda.</p>');
  o+='</div>';
  return o;
}
function quandoTexto(ms){
  var d=new Date(ms-0+(-4)*3600000).toISOString();
  return d.slice(8,10)+"/"+d.slice(5,7)+" "+d.slice(11,16);
}
function ligarAgenda(){
  if(el("processar"))el("processar").onclick=function(){
    this.disabled=true;this.textContent="Publicando...";
    api("/api/fila/processar").then(function(r){
      alert(r.feito?("Publicado: "+r.feito):("Nada publicado agora"+(r.motivo?" ("+r.motivo+")":"")));
      return carregar();
    });
  };
  var js=document.querySelectorAll("[data-ja]");
  for(var n=0;n<js.length;n++)js[n].onclick=function(){
    this.disabled=true;this.textContent="Publicando...";
    api("/api/fila/antecipar",{id:this.getAttribute("data-ja")}).then(carregar);
  };
  var rs=document.querySelectorAll("[data-rm]");
  for(var i=0;i<rs.length;i++)rs[i].onclick=function(){
    api("/api/fila/remover",{id:this.getAttribute("data-rm")}).then(carregar);
  };
}

/* ---------------- comissões ---------------- */
function vComissoes(){
  var t=S.comissoes.total, cl=S.cliques.por_canal, cc=S.cliques.por_categoria;
  var o=cartaoGanhos();
  o+='<div class="card"><h2>Resumo</h2>';
  if(!S.comissoes.pedidos)o+='<p class="vazio">Nenhum relatório importado. As lojas só liberam comissão pelo painel oficial — baixe o CSV lá e cole abaixo.</p>';
  else{
    o+='<div class="linha"><div class="cresce"><div class="tit">Estimada</div><div class="sub">ainda não aprovada pela loja</div></div><div class="tit">'+money(t.estimada)+'</div></div>';
    o+='<div class="linha"><div class="cresce"><div class="tit">Aprovada</div><div class="sub">confirmada, a receber</div></div><div class="tit">'+money(t.aprovada)+'</div></div>';
    o+='<div class="linha"><div class="cresce"><div class="tit">Paga</div><div class="sub">já caiu</div></div><div class="tit">'+money(t.paga)+'</div></div>';
    if(t.cancelada)o+='<div class="linha"><div class="cresce"><div class="tit">Cancelada</div></div><div class="tit">'+money(t.cancelada)+'</div></div>';
    o+='<div class="sub" style="margin-top:8px">'+S.comissoes.pedidos+' pedidos importados · pedidos repetidos são ignorados automaticamente</div>';
  }
  o+='</div>';

  o+='<div class="card"><h2>Importar relatório (CSV)</h2>';
  o+='<label>Loja</label><select id="c_loja"><option value="shopee">Shopee</option><option value="mercadolivre">Mercado Livre</option><option value="tiktokshop">TikTok Shop</option></select>';
  o+='<label>Cole aqui o conteúdo do CSV, com o cabeçalho original</label><textarea id="c_csv" placeholder="pedido;status;comissao;data"></textarea>';
  o+='<button class="b" id="c_imp">Importar</button>';
  o+='<div class="aviso">Preciso achar a coluna do número do pedido para não contar a mesma venda duas vezes. Não mude o cabeçalho do arquivo.</div></div>';

  o+='<div class="card"><h2>Cliques</h2>';
  o+='<h3>Por canal</h3>'+(Object.keys(cl).length?Object.keys(cl).map(function(k){
      return '<div class="linha"><div class="cresce"><div class="tit">'+nomeCanal(k)+'</div></div><div class="tit">'+cl[k]+'</div></div>';}).join(""):'<p class="vazio">dado indisponível</p>');
  o+='<h3>Por categoria</h3>'+(Object.keys(cc).length?Object.keys(cc).map(function(k){
      var n=S.categorias.filter(function(x){return x.slug===k;})[0];
      return '<div class="linha"><div class="cresce"><div class="tit">'+h(n?n.nome:k)+'</div></div><div class="tit">'+cc[k]+'</div></div>';}).join(""):'<p class="vazio">dado indisponível</p>');
  o+='<div class="aviso">As lojas não dizem qual postagem gerou cada venda. O que dá para saber com certeza é o clique por canal, contado pelo nosso próprio redirecionador.</div></div>';
  return o;
}
function ligarComissoes(){
  if(el("c_imp"))el("c_imp").onclick=function(){
    var txt=el("c_csv").value.trim();
    if(!txt){alert("Cole o conteúdo do CSV.");return;}
    this.disabled=true;this.textContent="Importando...";
    api("/api/csv",{loja:el("c_loja").value,texto:txt}).then(function(r){
      alert(r.aviso?r.aviso:("Lidos: "+r.lidos+"\\nNovos: "+r.novos+"\\nRepetidos ignorados: "+r.repetidos));
      return carregar();
    });
  };
}

/* ---------------- conexões ---------------- */
var LEG={ok:["funciona","ok"],manual:["você conclui","al"],credencial:["exige credencial/aprovação","no"],
         csv:["só por CSV","al"],parcial:["parcial","al"],testar:["precisa testar","al"],
         indisponivel:["indisponível","no"],na:["não se aplica",""]};
var FUNCS=[["consulta","Consulta de produtos"],["links","Geração de links"],["materiais","Materiais"],
           ["publicar","Publicação"],["agendar","Agendamento"],["metricas","Métricas"]];
function vConexoes(){
  var o='<div class="card"><p class="sub" style="margin:0">Cada conta só aparece como conectada depois de validada. Abaixo, o que de fato está liberado hoje.</p></div>';
  o+=S.conexoes.map(function(c){
    var x='<div class="card"><h2>'+h(c.nome)+' <span class="tag '+(c.estado==="conectado"?"ok":"al")+'">'+h(c.estado)+'</span></h2>';
    x+='<div class="sub">'+h(c.via)+'</div>';
    x+=FUNCS.map(function(f){
      var v=c.funcoes[f[0]]||"na", l=LEG[v]||[v,""];
      if(v==="na")return "";
      return '<div class="linha"><div class="cresce"><div class="tit">'+f[1]+'</div></div><span class="tag '+l[1]+'">'+l[0]+'</span></div>';
    }).join("");
    x+='<div class="aviso">'+h(c.obs)+'</div>';
    if(c.id==="telegram")x+='<button class="b sec" id="testar">Testar conexão agora</button>';
    x+='</div>';
    return x;
  }).join("");
  o+='<div class="card"><h2>Vitrine e link da bio</h2>';
  o+='<div class="sub">Endereço da vitrine:</div><pre>'+h(S.origem)+'</pre>';
  o+=S.categorias.map(function(c){return '<div class="sub">'+h(c.nome)+': '+h(S.origem)+'/c/'+h(c.slug)+'</div>';}).join("");
  o+='<button class="b sec" id="cp_bio">Copiar link de Artigos cristãos</button></div>';
  return o;
}
function ligarConexoes(){
  if(el("testar"))el("testar").onclick=function(){
    var b=this;b.disabled=true;b.textContent="Testando...";
    api("/api/testar-telegram",{}).then(function(r){
      alert(r.ok?("Mensagem de teste enviada no seu Telegram.\\nCanal: "+r.canal):("Não deu: "+(r.erro||"sem resposta")));
      return carregar();
    });
  };
  if(el("cp_bio"))el("cp_bio").onclick=function(){copiar(S.origem+"/c/artigos-cristaos",this);};
}

/* ---------------- ajustes ---------------- */
function vAjustes(){
  var cfg=S.config;
  var o=cartaoRoboLucro();
  o+='<div class="card"><h2>Como as publicações saem</h2>';
  o+='<label>Modo</label><select id="a_modo"><option value="aprovar"'+(cfg.modo==="aprovar"?" selected":"")+'>Aprovar antes de publicar</option>'+
     '<option value="auto"'+(cfg.modo==="auto"?" selected":"")+'>Piloto automático (onde eu liberar abaixo)</option></select>';
  o+='<div class="chk"><input type="checkbox" id="a_resumo"'+(cfg.resumo_diario.ativo?" checked":"")+'><span>Mandar o resumo diário no meu Telegram privado</span></div>';
  o+='<label>Hora do resumo</label><input type="time" id="a_hora" value="'+h(cfg.resumo_diario.hora||"20:00")+'">';
  o+='</div>';

  o+='<div class="card"><h2>Canal por canal</h2>';
  o+=CANAIS.map(function(ca){
    var c=cfg.canais[ca[0]]||{};
    var x='<h3>'+ca[1]+(MANUAIS[ca[0]]?" (você conclui no app)":"")+'</h3>';
    x+='<div class="chk"><input type="checkbox" data-cf="'+ca[0]+'|ativo"'+(c.ativo?" checked":"")+'><span>Canal ligado</span></div>';
    x+='<div class="chk"><input type="checkbox" data-cf="'+ca[0]+'|autopiloto"'+(c.autopiloto?" checked":"")+'><span>Piloto automático neste canal</span></div>';
    x+='<div class="dupla"><div><label>Máximo por dia</label><input type="number" min="0" max="50" data-cf="'+ca[0]+'|limite_dia" value="'+h(c.limite_dia||0)+'"></div>'+
       '<div><label>Horários (separados por vírgula)</label><input data-cf="'+ca[0]+'|horarios" value="'+h((c.horarios||[]).join(", "))+'"></div></div>';
    x+='<label>Categorias liberadas aqui (vazio = todas)</label>';
    x+=S.categorias.map(function(k){
      var on=(c.categorias||[]).indexOf(k.slug)>=0;
      return '<div class="chk"><input type="checkbox" data-cat="'+ca[0]+'|'+k.slug+'"'+(on?" checked":"")+'><span>'+h(k.nome)+'</span></div>';
    }).join("");
    return x;
  }).join("");
  o+='<button class="b" id="a_salvar">Salvar ajustes</button></div>';

  var gz=cfg.garimpo||{};
  o+='<div class="card"><h2>Robô garimpeiro</h2>';
  o+='<p class="sub">Vasculha a Shopee uma vez por dia e cadastra as melhores como rascunho. Nada vai ao ar sozinho: o benefício é seu para escrever e a aprovação é sua para dar.</p>';
  o+='<div class="chk"><input type="checkbox" id="g_ativo"'+(gz.ativo!==false?" checked":"")+'><span>Garimpar sozinho todo dia</span></div>';
  o+='<div class="dupla"><div><label>Hora da garimpada</label><input type="time" id="g_hora" value="'+h(gz.hora||"08:00")+'"></div>'+
     '<div><label>Quantas por rodada</label><input type="number" min="1" max="20" id="g_qtd" value="'+h(gz.por_rodada||6)+'"></div></div>';
  o+='<h3>Só traz se tiver</h3>';
  o+='<div class="dupla"><div><label>Comissão mínima (%)</label><input type="number" min="0" max="50" step="0.5" id="g_com" value="'+h(gz.min_comissao!==undefined?gz.min_comissao:4)+'"></div>'+
     '<div><label>Vendas mínimas</label><input type="number" min="0" id="g_vend" value="'+h(gz.min_vendas!==undefined?gz.min_vendas:30)+'"></div></div>';
  o+='<div class="dupla"><div><label>Nota mínima</label><input type="number" min="0" max="5" step="0.1" id="g_nota" value="'+h(gz.min_nota!==undefined?gz.min_nota:4.3)+'"></div>'+
     '<div><label>Preço máximo (0 = sem teto)</label><input type="number" min="0" id="g_pmax" value="'+h(gz.preco_max||0)+'"></div></div>';
  o+='<h3>O que procurar</h3>';
  o+='<p class="sub">Um por linha, no formato: termo de busca | categoria</p>';
  o+='<textarea id="g_buscas" rows="7">'+h((gz.buscas||[]).map(function(b){return b.termo+" | "+(b.categoria||"");}).join("\\n"))+'</textarea>';
  o+='<p class="sub">Categorias que você tem: '+h(S.categorias.map(function(k){return k.slug;}).join(", "))+'</p>';
  o+='<button class="b" id="g_salvar">Salvar o garimpeiro</button></div>';

  o+='<div class="card"><h2>Categorias da vitrine</h2>';
  o+=S.categorias.map(function(c){
    return '<div class="linha"><div class="cresce"><div class="tit">'+h(c.nome)+'</div><div class="sub">/c/'+h(c.slug)+'</div></div>'+
      '<button class="b linha2 sec" data-ct="'+h(c.slug)+'|'+(c.ativa?"0":"1")+'">'+(c.ativa?"Pausar":"Ativar")+'</button></div>';
  }).join("");
  o+='<label>Nova categoria</label><input id="a_novacat" placeholder="Ferramentas">';
  o+='<button class="b sec" id="a_addcat">Acrescentar categoria</button></div>';

  o+='<div class="card"><h2>Mídia paga</h2>';
  o+='<p class="sub">Começa desligada. Para ligar, preencha tudo: eu não gasto nada sem a sua aprovação.</p>';
  var m=cfg.midia_paga||{};
  o+='<div class="dupla"><div><label>Canal</label><input id="m_canal" value="'+h(m.canal||"")+'"></div><div><label>Público</label><input id="m_publico" value="'+h(m.publico||"")+'"></div></div>';
  o+='<label>Criativo</label><input id="m_criativo" value="'+h(m.criativo||"")+'">';
  o+='<div class="dupla"><div><label>Orçamento máximo (R$)</label><input type="number" id="m_orc" value="'+h(m.orcamento||0)+'"></div>'+
     '<div><label>Data de encerramento</label><input type="date" id="m_fim" value="'+h(m.encerra||"")+'"></div></div>';
  o+='<div class="chk"><input type="checkbox" id="m_ativa"'+(m.ativa?" checked":"")+'><span>Aprovo esta campanha paga com os dados acima</span></div>';
  o+='<button class="b sec" id="m_salvar">Salvar mídia paga</button></div>';

  o+='<div class="card"><h2>Técnico</h2>';
  o+='<div class="sub">Se o bot parar de responder, reconecte o webhook:</div><pre>'+h(S.origem)+'/setup?key=SUA_CHAVE</pre>';
  o+='<div class="sub">Cron Trigger recomendado na Cloudflare: a cada 5 minutos.</div></div>';
  return o;
}
function ligarAjustes(){
  ligarRoboLucro();
  if(el("g_salvar"))el("g_salvar").onclick=function(){
    var linhas=(el("g_buscas").value||"").split(/[\\r\\n]+/);
    var buscas=[];
    for(var i=0;i<linhas.length;i++){
      var t=linhas[i].trim();
      if(!t)continue;
      var pr=t.split("|");
      var termo=(pr[0]||"").trim();
      if(!termo)continue;
      buscas.push({termo:termo,categoria:(pr[1]||"").trim()});
    }
    var g={
      ativo:el("g_ativo").checked,
      hora:el("g_hora").value||"08:00",
      por_rodada:Number(el("g_qtd").value)||6,
      min_comissao:Number(el("g_com").value)||0,
      min_vendas:Number(el("g_vend").value)||0,
      min_nota:Number(el("g_nota").value)||0,
      preco_max:Number(el("g_pmax").value)||0,
      buscas:buscas
    };
    this.disabled=true;this.textContent="Salvando...";
    api("/api/config",{config:{garimpo:g}}).then(carregar);
  };
  if(el("a_salvar"))el("a_salvar").onclick=function(){
    var canais={};
    var cs=document.querySelectorAll("[data-cf]");
    for(var i=0;i<cs.length;i++){
      var p=cs[i].getAttribute("data-cf").split("|");
      canais[p[0]]=canais[p[0]]||{};
      if(p[1]==="ativo"||p[1]==="autopiloto")canais[p[0]][p[1]]=cs[i].checked;
      else if(p[1]==="limite_dia")canais[p[0]][p[1]]=Number(cs[i].value)||0;
      else if(p[1]==="horarios")canais[p[0]][p[1]]=cs[i].value.split(",").map(function(s){return s.trim();}).filter(Boolean);
    }
    var ks=document.querySelectorAll("[data-cat]");
    for(var j=0;j<ks.length;j++){
      var q=ks[j].getAttribute("data-cat").split("|");
      canais[q[0]]=canais[q[0]]||{};
      canais[q[0]].categorias=canais[q[0]].categorias||[];
      if(ks[j].checked)canais[q[0]].categorias.push(q[1]);
    }
    for(var k2 in canais)if(!canais[k2].categorias)canais[k2].categorias=[];
    this.disabled=true;this.textContent="Salvando...";
    api("/api/config",{config:{modo:el("a_modo").value,canais:canais,
      resumo_diario:{ativo:el("a_resumo").checked,hora:el("a_hora").value}}}).then(carregar);
  };
  if(el("a_addcat"))el("a_addcat").onclick=function(){
    var n=el("a_novacat").value.trim();
    if(!n)return;
    api("/api/categoria",{categoria:{nome:n,ativa:true}}).then(carregar);
  };
  var cts=document.querySelectorAll("[data-ct]");
  for(var i2=0;i2<cts.length;i2++)cts[i2].onclick=function(){
    var p=this.getAttribute("data-ct").split("|");
    api("/api/categoria",{categoria:{slug:p[0],ativa:p[1]==="1"}}).then(carregar);
  };
  if(el("m_salvar"))el("m_salvar").onclick=function(){
    var ativa=el("m_ativa").checked;
    var d={canal:el("m_canal").value.trim(),publico:el("m_publico").value.trim(),
           criativo:el("m_criativo").value.trim(),orcamento:Number(el("m_orc").value)||0,
           encerra:el("m_fim").value};
    if(ativa&&(!d.canal||!d.publico||!d.criativo||!d.orcamento||!d.encerra)){
      alert("Para ligar a mídia paga, preencha canal, público, criativo, orçamento e data de encerramento.");return;
    }
    d.ativa=ativa; d.aprovado_em=ativa?Date.now():0;
    api("/api/config",{config:{midia_paga:d}}).then(carregar);
  };
}

carregar();
el("veu").onclick=fecharFolha;
/* o botão do aviso no Telegram abre /app#campanhas: com o app já aberto, só o # muda */
addEventListener("hashchange",function(){
  var v=location.hash.slice(1);
  if(S&&TITULOS[v]||v==="inicio"||v==="marca")irPara(v);
});
addEventListener("scroll",function(){el("cabeca").classList.toggle("rolou",scrollY>4);},{passive:true});
/* voltou para o app depois de postar na rede: traz o estado novo,
   mas nunca no meio de um formulário sendo preenchido */
document.addEventListener("visibilitychange",function(){
  if(document.visibilityState==="visible"&&S&&!abrirForm&&!editando&&view!=="ajustes")carregar();
});
if("serviceWorker" in navigator){try{navigator.serviceWorker.register("/sw.js");}catch(e){}}
</script>
</body></html>`;
}
