/* =======================================================================
   GARIMPO  —  v2
   Vitrine + bot do Telegram + central de vendas de afiliada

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
        return html(await renderOferta(env, decodeURIComponent(p.slice(3))));
      }

      /* vitrine por categoria (link da bio): /c/artigos-cristaos */
      if (p.startsWith("/c/")) {
        return html(await renderVitrine(env, decodeURIComponent(p.slice(3)), url.searchParams.get("ordem") || ""));
      }

      return html(await renderVitrine(env, "", url.searchParams.get("ordem") || ""));
    } catch (e) {
      return new Response("Erro: " + (e && e.message ? e.message : e), { status: 500 });
    }
  },

  /* roda com o app fechado, se o Cron Trigger estiver ligado */
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      await processarFila(env);
      await rotinaSupervisor(env);
    })().catch(() => {}));
  },
};

const html = (corpo, status = 200) =>
  new Response(corpo, { status, headers: { "content-type": "text/html; charset=utf-8" } });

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
    description: "Central de vendas de afiliada: ofertas, campanhas, vitrine e comissões.",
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
  const r = await tg(env, "setWebhook", { url: url.origin + "/tg", allowed_updates: ["message", "callback_query"] });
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
  if (!r.link) { r.aviso = "Sem link de afiliada."; return r; }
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
  if (!o.link) f.push("link de afiliada");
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
   que é divulgação de afiliada e usando só o que está confirmado.
   ======================================================================= */

const AVISO_AFILIADA = "Divulgação de afiliada: eu recebo uma comissão pelas compras feitas por este link, sem custo a mais para você.";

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
function pecaPadrao(o, origem, canal) {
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
  l.push(linkPublicavel(origem, o, canal));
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
  falas.push({ t: "15-18s", fala: `Procure por "${nomeBusca}" no link da bio. É link de afiliada, eu recebo comissão e você não paga nada a mais.`, cena: "Você olhando para a câmera, produto na mão." });
  return {
    gancho: falas[0].fala,
    legendas: falas.map((f) => `${f.t} — ${f.fala}`),
    cenas: falas.map((f, i) => `Cena ${i + 1} (${f.t}): ${f.cena}`),
    chamada: `Procure por "${nomeBusca}" no link da bio`,
    hashtags: hashtags(o),
  };
}

function hashtags(o) {
  const base = { "artigos-cristaos": ["#fé", "#versiculododia", "#presentecristao"],
                 "casa-cozinha": ["#achadinhos", "#casaeorganizacao", "#cozinha"],
                 "moda-acessorios": ["#look", "#achadinhosdemoda", "#acessorios"],
                 "papelaria-educacao": ["#papelaria", "#planner", "#materialescolar"] };
  return ["#garimpo", ...(base[o.categoria] || ["#achadinhos"])].join(" ");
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
    AVISO_AFILIADA,
    "",
    r.hashtags,
  ].filter(Boolean).join("\n");
  return {
    reels: { roteiro: r.legendas, cenas: r.cenas, legenda },
    stories: [
      `Quadro 1: ${o.problema || o.nome}`,
      `Quadro 2: produto em uso — ${o.beneficio || "mostre funcionando"}`,
      `Quadro 3: preço ${precoBonito(o.preco)} + "arrasta" ou figurinha de link`,
      `Quadro 4: "procure por ${o.nome} no link da bio" + aviso de afiliada`,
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
      whatsapp: { texto: pecaPadrao(oferta, origem, "whatsapp"), lista: pecaWhatsapp(oferta) },
      vitrine: { texto: pecaVitrine(oferta) },
      tiktok: { ...roteiroTikTok(oferta), legenda: pecaPadrao(oferta, origem, "tiktok") + "\n\n" + roteiroTikTok(oferta).hashtags },
      instagram: { ...pecaInstagram(oferta), legenda: pecaPadrao(oferta, origem, "instagram") },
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
  const url = linkPublicavel(origem, oferta, canal);

  if (canal === "vitrine") {
    oferta.status = "ativa";
    oferta.na_vitrine = true;
    registrar(e, "publicado", `${oferta.nome} publicado na vitrine`);
    return { status: "publicado", em: agora() };
  }

  if (canal === "telegram") {
    const legenda = campanha.pecas.telegram.texto;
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

  /* Instagram, TikTok e WhatsApp: a peça fica pronta e a postagem é sua */
  registrar(e, "manual", `${oferta.nome}: peça de ${canal} pronta, aguardando você concluir`);
  return { status: "aguardando_voce", em: agora(), link: url };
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
  const iProduto = acharColuna(cabecalho, ["produto", "item", "nome"]);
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
      status: statusComissao(iStatus >= 0 ? l[iStatus] : ""),
      importado_em: agora(),
    });
  }
  registrar(e, "csv", `CSV de ${loja || "loja"}: ${novos} novos, ${repetidos} repetidos ignorados.`);
  return { lidos: linhas.length, novos, repetidos, aviso: "" };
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

function cliquesDaOferta(e, id) {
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
      t.push({ acao: "Inserir link de afiliada", alvo: o.nome, tela: "produtos", id: o.id });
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

  /* resumo diário no seu Telegram privado */
  const cfg = e.config.resumo_diario;
  if (cfg.ativo && horaLocal() >= (cfg.hora || "20:00") && e.config.ultimo_resumo !== dataLocalISO()) {
    e.config.ultimo_resumo = dataLocalISO();
    mudou = true;
    await enviarResumo(env, e);
  }
  if (mudou) await gravar(env, e);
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

  if (up.callback_query) {
    await handleBotao(env, up.callback_query, admin);
    return new Response("ok");
  }
  const msg = up.message;
  if (!msg || !msg.chat) return new Response("ok");
  const chatId = String(msg.chat.id);
  const texto = String(msg.text || "").trim();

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
  if (chatId !== admin) return responder("Só a dona da conta aprova campanhas.");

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
      reply_markup: { inline_keyboard: [[{ text: "Abrir na loja", url: linkPublicavel(origem, melhor, "atendimento") }]] },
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
      ofertas: e.ofertas.map((o) => ({ ...o, pendencias: ofertaPendencias(o, e), cliques: cliquesDaOferta(e, o.id) })),
      campanhas: e.campanhas.slice(0, 60),
      fila: e.fila.filter((f) => f.status === "espera" || f.status === "revisar").sort((a, b) => a.quando - b.quando),
      tarefas: precisaDeMim(e),
      comissoes: { total: resumoComissoes(e, 0), mes: resumoComissoes(e, 30), pedidos: e.pedidos.length },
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

async function mandarPreviaTelegram(env, e, c, o) {
  const { admin } = seg(env);
  const pend = o ? ofertaPendencias(o, e) : ["oferta apagada"];
  const texto = [
    "*Aprovar esta campanha?*", "",
    c.pecas.telegram.texto, "",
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
      id: "instagram", nome: "Instagram", via: "Publicação no app",
      estado: "peça pronta",
      funcoes: { consulta: "na", links: "ok", materiais: "ok", publicar: "manual", agendar: "manual", metricas: "indisponivel" },
      obs: "A publicação automática exige conta profissional e aprovação da Meta. O Garimpo entrega Reels, Stories e carrossel com legenda e o botão “Concluir publicação”.",
    },
    {
      id: "tiktok", nome: "TikTok (perfil)", via: "Publicação no app",
      estado: "peça pronta",
      funcoes: { consulta: "na", links: "ok", materiais: "ok", publicar: "manual", agendar: "manual", metricas: "indisponivel" },
      obs: "Roteiro com demonstração nos primeiros segundos, lista de cenas para filmar e legendas prontas.",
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

async function renderVitrine(env, catSlug, ordem) {
  const e = await ler(env);
  const cats = e.categorias.filter((c) => c.ativa);
  const atual = cats.find((c) => c.slug === catSlug);
  const origem = e.config.origem || "https://garimpo.diegoperes777.workers.dev";

  let visiveis = e.ofertas.filter((o) => {
    if (o.status !== "ativa") return false;
    if (o.validade && o.validade < agora() - 86400000) return false;
    if (!o.link) return false;
    if (catSlug && o.categoria !== catSlug) return false;
    return true;
  });

  if (ordem === "desconto") {
    visiveis.sort((a, b) => descontoPct(b) - descontoPct(a) || b.criado_em - a.criado_em);
  } else if (ordem === "preco") {
    visiveis.sort((a, b) => (precoNumero(a.preco) || 1e9) - (precoNumero(b.preco) || 1e9));
  } else {
    visiveis.sort((a, b) => (b.destaque ? 1 : 0) - (a.destaque ? 1 : 0) || b.criado_em - a.criado_em);
  }

  const destaque = !catSlug && !ordem ? visiveis.find((o) => o.destaque) : null;
  const lista = destaque ? visiveis.filter((o) => o !== destaque) : visiveis;

  const chips = [
    `<a class="chip ${catSlug ? "" : "on"}" href="/">Todas</a>`,
    ...cats.map((c) => `<a class="chip ${catSlug === c.slug ? "on" : ""}" href="/c/${esc(c.slug)}">${esc(c.nome)}</a>`),
  ].join("");

  const base = catSlug ? "/c/" + encodeURIComponent(catSlug) : "/";
  const ordens = [["", "Mais recentes"], ["desconto", "Maior desconto"], ["preco", "Menor preço"]]
    .map(([v, r]) => `<a class="ord ${ordem === v || (!ordem && !v) ? "on" : ""}" href="${base}${v ? "?ordem=" + v : ""}">${r}</a>`)
    .join("");

  function expira(o) {
    if (!o.validade) return "";
    const faltam = o.validade - agora();
    if (faltam <= 0) return `<span class="tag vence">último dia</span>`;
    const horas = Math.round(faltam / 3600000);
    if (horas <= 48) return `<span class="tag vence">acaba em ${horas}h</span>`;
    return "";
  }

  function cartao(o, grande) {
    const img = linkSeguro(o.imagem);
    const det = detalhesTexto(o, grande ? 4 : 2).join(" · ");
    const temDesc = temDescontoVerificavel(o);
    const preco = temDesc
      ? `<p class="preco"><s>${esc(precoBonito(o.preco_ref))}</s> <b>${esc(precoBonito(o.preco))}</b> <span class="off">−${descontoPct(o)}%</span></p>`
      : `<p class="preco"><b>${esc(precoBonito(o.preco))}</b></p>`;
    return `<article class="card ${grande ? "grande" : ""}" data-busca="${esc((o.nome + " " + (o.beneficio || "") + " " + det).toLowerCase())}">
      ${grande ? `<div class="faixa">⭐ Achado do dia</div>` : ""}
      <div class="topo">
        ${img ? `<img src="${esc(img)}" alt="${esc(o.nome)}" loading="lazy">` : `<div class="semfoto">sem foto</div>`}
        <div class="corpo">
          <h2>${esc(o.nome)}</h2>
          ${o.beneficio ? `<p class="porque"><b>Por que eu indico:</b> ${esc(o.beneficio)}</p>` : ""}
          ${det ? `<p class="det">${esc(det)}</p>` : ""}
          ${preco}
          <p class="loja">${esc(LOJAS[o.loja] ? LOJAS[o.loja].nome : "Loja")} · conferido em ${esc(carimbo(o.consultado_em))} ${expira(o)}</p>
        </div>
      </div>
      ${o.cupom ? `<button class="cupom" data-cupom="${esc(o.cupom)}">Cupom ${esc(o.cupom)} · tocar para copiar</button>` : ""}
      <div class="acoes">
        <a class="btn" href="/ir/${esc(o.id)}?c=vitrine" rel="nofollow sponsored" target="_blank">Ver na loja</a>
        <a class="detalhes" href="/o/${esc(o.id)}">Detalhes</a>
        <button class="compartilhar" data-nome="${esc(o.nome)}" data-url="${esc(origem)}/ir/${esc(o.id)}?c=indicacao">Compartilhar</button>
      </div>
    </article>`;
  }

  const capa = linkSeguro((destaque && destaque.imagem) || (visiveis[0] && visiveis[0].imagem) || "");
  const titulo = "Garimpo · Achadinhos" + (atual ? " · " + atual.nome : "");
  const descricao = visiveis.length
    ? `${visiveis.length} achadinho${visiveis.length > 1 ? "s" : ""} garimpado${visiveis.length > 1 ? "s" : ""} por mim${atual ? " em " + atual.nome : ""} — preço conferido e link direto para a loja.`
    : "Achadinhos garimpados por mim, com preço conferido e link direto para a loja.";

  return `<!DOCTYPE html>
<html lang="pt-BR"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(titulo)}</title>
<meta name="description" content="${esc(descricao)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Garimpo">
<meta property="og:title" content="${esc(titulo)}">
<meta property="og:description" content="${esc(descricao)}">
${capa ? `<meta property="og:image" content="${esc(capa)}">` : ""}
<meta name="twitter:card" content="${capa ? "summary_large_image" : "summary"}">
<link rel="icon" href="/icone-192.png" sizes="192x192">
<link rel="apple-touch-icon" href="/icone-192.png">
<meta name="theme-color" content="#ee4d2d">
<style>
*{box-sizing:border-box}
body{margin:0;background:#f6f6f6;color:#1d1d1f;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{background:#fff;padding:20px 16px 10px;position:sticky;top:0;z-index:5;box-shadow:0 1px 0 #eee}
.perfil{display:flex;align-items:center;gap:12px;margin-bottom:12px}
.perfil img{width:56px;height:56px;border-radius:16px}
h1{margin:0;font-size:21px;letter-spacing:-.3px}
h1 span{color:#ee4d2d}
.bio{margin:2px 0 0;color:#6b6b70;font-size:13px}
input[type=search]{width:100%;padding:12px 14px;border:1px solid #e3e3e5;border-radius:12px;font-size:16px;background:#fafafa}
.chips,.ordena{display:flex;gap:8px;overflow-x:auto;padding:10px 0 2px;scrollbar-width:none}
.chips::-webkit-scrollbar,.ordena::-webkit-scrollbar{display:none}
.chip,.ord{flex:0 0 auto;padding:8px 14px;border-radius:999px;background:#f1f1f3;color:#1d1d1f;text-decoration:none;font-size:14px;white-space:nowrap}
.chip.on{background:#ee4d2d;color:#fff}
.ord{font-size:13px;padding:6px 12px;color:#6b6b70}
.ord.on{background:#1d1d1f;color:#fff}
main{padding:14px 16px 40px;display:grid;gap:14px}
.card{background:#fff;border-radius:16px;padding:12px;overflow:hidden}
.card.grande{border:2px solid #ee4d2d;padding-top:0}
.faixa{background:#ee4d2d;color:#fff;font-size:12px;font-weight:700;padding:7px 12px;margin:0 -12px 12px;text-align:center;letter-spacing:.4px}
.topo{display:flex;gap:12px;align-items:flex-start}
.card img,.semfoto{width:108px;height:108px;border-radius:12px;object-fit:cover;flex:0 0 auto;background:#f1f1f3}
.card.grande img,.card.grande .semfoto{width:132px;height:132px}
.semfoto{display:flex;align-items:center;justify-content:center;color:#9a9aa0;font-size:12px}
.corpo{min-width:0;flex:1}
h2{margin:0 0 5px;font-size:16px;line-height:1.25}
.porque{margin:0 0 5px;font-size:13px;color:#3a3a3e;line-height:1.4}
.porque b{color:#1d1d1f}
.det{margin:0 0 6px;font-size:12px;color:#6b6b70}
.preco{margin:0 0 4px;font-size:15px}
.preco b{color:#ee4d2d;font-size:18px}
.preco s{color:#9a9aa0;font-size:13px;margin-right:4px}
.off{background:#e8f6ec;color:#1b7a3d;border-radius:6px;padding:1px 6px;font-size:12px;font-weight:700}
.loja{margin:0;font-size:11px;color:#9a9aa0}
.tag.vence{background:#fff1ee;color:#c3341a;border-radius:5px;padding:1px 6px;font-weight:600}
.cupom{display:block;width:100%;margin:10px 0 0;padding:10px;border:1px dashed #ee4d2d;background:#fff8f6;color:#c3341a;border-radius:10px;font-size:13px;font-weight:700;font-family:inherit}
.acoes{display:flex;gap:8px;margin-top:10px}
.btn{flex:1;display:block;background:#ee4d2d;color:#fff;text-decoration:none;padding:11px 16px;border-radius:10px;font-size:15px;font-weight:600;text-align:center}
.compartilhar,.detalhes{flex:0 0 auto;background:#f1f1f3;color:#1d1d1f;border:0;border-radius:10px;padding:11px 14px;font-size:14px;font-family:inherit;font-weight:600;text-decoration:none;display:inline-block}
.vazio{background:#fff;border-radius:16px;padding:26px 18px;text-align:center;color:#6b6b70}
footer{padding:0 16px 34px;color:#9a9aa0;font-size:11px;line-height:1.5;text-align:center}
</style></head><body>
<header>
  <div class="perfil">
    <img src="/icone-192.png" alt="Garimpo">
    <div>
      <h1>Garimpo <span>·</span> Achadinhos</h1>
      <p class="bio">${atual ? esc(atual.nome) + " · " : ""}${visiveis.length} ofertas conferidas uma a uma</p>
    </div>
  </div>
  <input type="search" id="q" placeholder="Procure pelo nome do produto" autocomplete="off">
  <div class="chips">${chips}</div>
  <div class="ordena">${ordens}</div>
</header>
<main id="lista">
  ${destaque ? cartao(destaque, true) : ""}
  ${lista.map((o) => cartao(o, false)).join("") || (destaque ? "" : `<div class="vazio">Nenhuma oferta aqui agora. Volte mais tarde!</div>`)}
</main>
<footer>
  Links de afiliada: eu recebo uma comissão pelas compras feitas por aqui, sem custo a mais para você.<br>
  Preço, frete e disponibilidade são conferidos na página do produto, na própria loja.
</footer>
<script>
var q=document.getElementById("q"),lista=document.getElementById("lista");
q.addEventListener("input",function(){
  var t=q.value.toLowerCase().trim(),n=0,cards=lista.querySelectorAll(".card");
  for(var i=0;i<cards.length;i++){
    var ok=!t||cards[i].getAttribute("data-busca").indexOf(t)>=0;
    cards[i].style.display=ok?"":"none";
    if(ok)n++;
  }
  var v=document.getElementById("nada");
  if(!n&&!v){var d=document.createElement("div");d.id="nada";d.className="vazio";d.textContent="Nada encontrado com esse nome.";lista.appendChild(d);}
  if(n&&v)v.remove();
});
lista.addEventListener("click",function(ev){
  var c=ev.target.closest("[data-cupom]");
  if(c){
    var cod=c.getAttribute("data-cupom");
    if(navigator.clipboard&&navigator.clipboard.writeText){
      navigator.clipboard.writeText(cod).then(function(){
        var antes=c.textContent;c.textContent="Cupom "+cod+" copiado!";
        setTimeout(function(){c.textContent=antes;},2000);
      }).catch(function(){});
    }
    return;
  }
  var s=ev.target.closest("[data-url]");
  if(s){
    var dados={title:s.getAttribute("data-nome"),text:s.getAttribute("data-nome"),url:s.getAttribute("data-url")};
    if(navigator.share){navigator.share(dados).catch(function(){});}
    else if(navigator.clipboard&&navigator.clipboard.writeText){
      navigator.clipboard.writeText(dados.url).then(function(){
        var antes=s.textContent;s.textContent="Copiado!";
        setTimeout(function(){s.textContent=antes;},2000);
      }).catch(function(){});
    }
  }
});
</script>
</body></html>`;
}

async function renderOferta(env, id) {
  const e = await ler(env);
  const o = e.ofertas.find((x) => x.id === id);
  const origem = e.config.origem || "https://garimpo.diegoperes777.workers.dev";
  if (!o || o.status !== "ativa" || !o.link) {
    return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Oferta encerrada · Garimpo</title>
<style>body{margin:0;background:#f6f6f6;font-family:system-ui,sans-serif;color:#1d1d1f;display:flex;align-items:center;justify-content:center;height:100vh;text-align:center;padding:24px}
a{color:#ee4d2d}</style></head><body><div><h1 style="font-size:20px">Essa oferta saiu do ar</h1>
<p style="color:#6b6b70;font-size:14px">O preço mudou ou o produto acabou.</p>
<p><a href="/">Ver os achadinhos de agora</a></p></div></body></html>`;
  }
  const img = linkSeguro(o.imagem);
  const det = detalhesTexto(o, 8);
  const temDesc = temDescontoVerificavel(o);
  const cat = e.categorias.find((c) => c.slug === o.categoria);
  const desc = (o.beneficio || o.problema || "") + " · " + precoBonito(o.preco) + " na " + (LOJAS[o.loja] ? LOJAS[o.loja].nome : "loja");

  return `<!DOCTYPE html>
<html lang="pt-BR"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(o.nome)} · Garimpo</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:type" content="product">
<meta property="og:site_name" content="Garimpo">
<meta property="og:title" content="${esc(o.nome)}">
<meta property="og:description" content="${esc(desc)}">
${img ? `<meta property="og:image" content="${esc(img)}">` : ""}
<meta name="twitter:card" content="${img ? "summary_large_image" : "summary"}">
<link rel="icon" href="/icone-192.png" sizes="192x192">
<meta name="theme-color" content="#ee4d2d">
<style>
*{box-sizing:border-box}
body{margin:0;background:#fff;color:#1d1d1f;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{padding:14px 16px;display:flex;align-items:center;gap:10px;border-bottom:1px solid #f1f1f3}
header img{width:34px;height:34px;border-radius:10px}
header a{color:#1d1d1f;text-decoration:none;font-weight:700;font-size:16px}
header span{color:#ee4d2d}
.foto{width:100%;aspect-ratio:1/1;object-fit:contain;background:#fafafa;display:block}
.semfoto{width:100%;aspect-ratio:1/1;background:#f1f1f3;display:flex;align-items:center;justify-content:center;color:#9a9aa0}
main{padding:18px 16px 120px}
h1{margin:0 0 10px;font-size:20px;line-height:1.3}
.porque{background:#fff8f6;border-left:3px solid #ee4d2d;padding:12px 14px;border-radius:0 10px 10px 0;margin:0 0 16px;font-size:14px;line-height:1.5}
.porque b{display:block;margin-bottom:3px;font-size:12px;text-transform:uppercase;letter-spacing:.5px;color:#ee4d2d}
.preco{margin:0 0 4px;font-size:16px}
.preco s{color:#9a9aa0;margin-right:6px}
.preco b{color:#ee4d2d;font-size:30px}
.off{background:#e8f6ec;color:#1b7a3d;border-radius:6px;padding:2px 8px;font-size:13px;font-weight:700;margin-left:6px}
.loja{color:#6b6b70;font-size:12px;margin:0 0 18px}
table{width:100%;border-collapse:collapse;margin:0 0 18px;font-size:14px}
td{padding:9px 0;border-bottom:1px solid #f4f4f6;vertical-align:top}
td:first-child{color:#6b6b70;width:42%}
.cupom{display:block;width:100%;padding:12px;border:1px dashed #ee4d2d;background:#fff8f6;color:#c3341a;border-radius:10px;font-size:14px;font-weight:700;font-family:inherit;margin:0 0 18px}
.barra{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #f1f1f3;padding:12px 16px calc(12px + env(safe-area-inset-bottom));display:flex;gap:8px}
.btn{flex:1;background:#ee4d2d;color:#fff;text-decoration:none;padding:15px;border-radius:12px;font-size:16px;font-weight:700;text-align:center}
.sec{flex:0 0 auto;background:#f1f1f3;border:0;border-radius:12px;padding:15px 18px;font-family:inherit;font-size:15px;font-weight:600}
footer{padding:0 16px 24px;color:#9a9aa0;font-size:11px;line-height:1.5}
</style></head><body>
<header>
  <img src="/icone-192.png" alt="">
  <a href="${cat ? "/c/" + esc(cat.slug) : "/"}">Garimpo <span>·</span> ${esc(cat ? cat.nome : "Achadinhos")}</a>
</header>
${img ? `<img class="foto" src="${esc(img)}" alt="${esc(o.nome)}">` : `<div class="semfoto">sem foto</div>`}
<main>
  <h1>${esc(o.nome)}</h1>
  ${o.beneficio ? `<p class="porque"><b>Por que eu indico</b>${esc(o.beneficio)}</p>` : ""}
  ${temDesc
    ? `<p class="preco"><s>${esc(precoBonito(o.preco_ref))}</s><b>${esc(precoBonito(o.preco))}</b><span class="off">−${descontoPct(o)}%</span></p>`
    : `<p class="preco"><b>${esc(precoBonito(o.preco))}</b></p>`}
  <p class="loja">na ${esc(LOJAS[o.loja] ? LOJAS[o.loja].nome : "loja")} · preço conferido em ${esc(carimbo(o.consultado_em))}</p>
  ${o.cupom ? `<button class="cupom" id="cupom" data-cupom="${esc(o.cupom)}">Cupom ${esc(o.cupom)} · tocar para copiar</button>` : ""}
  ${det.length ? `<table>${det.map((d) => {
      const i = d.indexOf(":");
      return `<tr><td>${esc(d.slice(0, i))}</td><td>${esc(d.slice(i + 1).trim())}</td></tr>`;
    }).join("")}</table>` : ""}
  ${o.problema ? `<p style="font-size:14px;color:#3a3a3e;line-height:1.5">${esc(o.problema)}</p>` : ""}
</main>
<footer>
  Link de afiliada: eu recebo uma comissão pelas compras feitas por aqui, sem custo a mais para você.
  Preço, frete e disponibilidade são conferidos na página do produto, na própria loja.
</footer>
<div class="barra">
  <a class="btn" href="/ir/${esc(o.id)}?c=pagina" rel="nofollow sponsored" target="_blank">Ver na loja</a>
  <button class="sec" id="compartilhar">Compartilhar</button>
</div>
<script>
var c=document.getElementById("cupom");
if(c)c.addEventListener("click",function(){
  var cod=c.getAttribute("data-cupom");
  if(navigator.clipboard&&navigator.clipboard.writeText)
    navigator.clipboard.writeText(cod).then(function(){
      var a=c.textContent;c.textContent="Cupom "+cod+" copiado!";
      setTimeout(function(){c.textContent=a;},2000);
    }).catch(function(){});
});
document.getElementById("compartilhar").addEventListener("click",function(){
  var d={title:document.title,text:${JSON.stringify(o.nome)},url:location.href};
  if(navigator.share)navigator.share(d).catch(function(){});
  else if(navigator.clipboard&&navigator.clipboard.writeText){
    var b=this;
    navigator.clipboard.writeText(location.href).then(function(){
      var a=b.textContent;b.textContent="Copiado!";
      setTimeout(function(){b.textContent=a;},2000);
    }).catch(function(){});
  }
});
</script>
</body></html>`;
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
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Outfit:wght@600;800&display=swap">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#ee4d2d">
<meta name="mobile-web-app-capable" content="yes">
<link rel="icon" href="/icone-192.png" sizes="192x192">
<link rel="apple-touch-icon" href="/icone-192.png">
<style>
*{box-sizing:border-box}
body{margin:0;background:#f6f6f6;color:#1d1d1f;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:15px;padding-bottom:24px}
header{background:#fff;padding:18px 16px 0;position:sticky;top:0;z-index:9;box-shadow:0 1px 0 #eee}
.perfil{display:flex;align-items:center;gap:12px}
.perfil img{width:52px;height:52px;border-radius:15px;flex:0 0 auto}
h1{margin:0;font-size:21px;letter-spacing:-.3px}
h1 span{color:#ee4d2d}
.bio{margin:2px 0 0;color:#6b6b70;font-size:13px}
.quadro{width:100%;height:calc(100vh - 260px);min-height:420px;border:0;border-radius:16px;background:#fff;display:block}
.minifoto{width:64px;height:64px;border-radius:12px;object-fit:cover;background:#f1f1f3;flex:0 0 auto}
.item{padding:14px 0;border-top:1px solid #f1f1f3}
.item:first-of-type{border-top:0;padding-top:4px}
.item .topo{display:flex;gap:12px;align-items:flex-start}
.item .tit{font-size:15px;line-height:1.3}
.acoes{display:flex;gap:8px;margin-top:12px}
.acoes .b{flex:1;margin:0;width:auto;padding:10px 6px;font-size:13px}
.camp .cab{display:flex;gap:12px;align-items:flex-start}
.camp .cab .tag{flex:0 0 auto;margin-top:2px}
.camp .cab .tit{font-size:15px;line-height:1.3}
.passo{margin-top:12px;background:#fafafa;border:1px solid #f1f1f3;border-radius:12px;padding:12px}
.passo .frase{margin:0 0 10px;font-size:13px;line-height:1.5;color:#2b2b2f}
.passo label{margin-top:0}
.passo .b{margin-bottom:0}
.passo .b+.b,.passo .acoes{margin-top:8px}
.passo .aviso{margin-top:0;margin-bottom:10px}
.canalpend{display:flex;gap:10px;align-items:center;margin-top:10px;font-size:13px}
.canalpend .b{flex:0 0 auto;margin:0;width:auto;padding:8px 12px;font-size:13px}
.canalpend b{font-size:14px}
.sub2{color:#6b6b70}
details.tudo{margin-top:12px;border-top:1px solid #f1f1f3;padding-top:10px}
details.tudo>summary{font-weight:600}
.secao{font-size:12px;color:#6b6b70;text-transform:uppercase;letter-spacing:.5px;font-weight:600;margin:6px 2px -4px;display:flex;align-items:center;gap:6px}
.secao span{background:#e8e8ec;color:#4a4a50;border-radius:999px;padding:1px 7px;font-size:11px;letter-spacing:0}
.secao:first-child{margin-top:0}
.selo{background:linear-gradient(145deg,#ff6a45,#ee4d2d 45%,#c93b1d);border-radius:20px;padding:30px 20px 26px;text-align:center;color:#fff;box-shadow:0 10px 24px rgba(201,59,29,.28)}
.selo img{width:68px;height:68px;border-radius:18px;background:#fff;padding:6px;box-sizing:border-box}
.selo .nome{font-family:'Outfit','Poppins','Segoe UI',system-ui,sans-serif;font-weight:800;font-size:46px;line-height:1;letter-spacing:-.035em;margin-top:14px}
.selo .lema{font-size:13px;letter-spacing:.14em;text-transform:uppercase;opacity:.9;margin-top:10px}
.rede{display:flex;align-items:center;gap:12px;background:#fff;border-radius:14px;padding:14px 14px 14px 0;margin-top:8px;text-decoration:none;color:inherit;overflow:hidden}
.rede .barra{width:6px;align-self:stretch;background:var(--cor);border-radius:0 6px 6px 0;flex:0 0 auto}
.rede b{display:block;font-size:15px}
.rede .sub{margin-top:2px}
.rede .seta{color:#c6c6cc;font-size:22px;line-height:1;flex:0 0 auto}
textarea{width:100%;box-sizing:border-box;border:1px solid #e4e4e8;border-radius:10px;padding:10px;font:inherit;font-size:14px;margin-top:4px;resize:vertical}
.achado{background:#eafaef;color:#1c6b34;border-radius:10px;padding:10px 12px;font-size:13px;line-height:1.45;margin-top:10px}
.tag.gar{background:#fdecd9;color:#8a4b00}
.marcanome{font-family:'Outfit','Poppins','Segoe UI',system-ui,sans-serif;font-weight:800;letter-spacing:-.02em}
.tabs{display:flex;gap:6px;overflow-x:auto;padding:12px 0 0;scrollbar-width:none}
.tabs::-webkit-scrollbar{display:none}
.tab{flex:0 0 auto;padding:9px 13px;border:0;background:#f1f1f3;color:#1d1d1f;border-radius:999px;font-size:14px}
.tab.on{background:#1d1d1f;color:#fff}
main{padding:14px 16px 40px;display:grid;gap:12px}
.card{background:#fff;border-radius:16px;padding:14px}
.card h2{margin:0 0 10px;font-size:15px;display:flex;align-items:center;gap:8px}
.card h3{margin:14px 0 6px;font-size:13px;color:#6b6b70;text-transform:uppercase;letter-spacing:.4px}
.linha{display:flex;gap:10px;align-items:flex-start;padding:10px 0;border-top:1px solid #f1f1f3}
.linha:first-of-type{border-top:0}
.cresce{flex:1;min-width:0}
.tit{font-weight:600;font-size:14px}
.sub{color:#6b6b70;font-size:12px;margin-top:2px;line-height:1.4}
label{display:block;font-size:12px;color:#6b6b70;margin:10px 0 4px}
input,select,textarea{width:100%;padding:11px 12px;border:1px solid #e3e3e5;border-radius:10px;font-size:16px;font-family:inherit;background:#fafafa}
textarea{min-height:90px}
.dupla{display:grid;grid-template-columns:1fr 1fr;gap:10px}
button{font-family:inherit}
.b{background:#ee4d2d;color:#fff;border:0;border-radius:10px;padding:12px 16px;font-size:15px;font-weight:600;width:100%;margin-top:12px}
.b.sec{background:#f1f1f3;color:#1d1d1f}
.b.linha2{width:auto;padding:8px 12px;font-size:13px;margin:0}
.b.perigo{background:#fff1ee;color:#c3341a}
.mini{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.tag{font-size:11px;padding:3px 8px;border-radius:999px;background:#f1f1f3;color:#6b6b70}
.tag.ok{background:#e8f6ec;color:#1b7a3d}
.tag.al{background:#fff6e5;color:#9a6400}
.tag.no{background:#fff1ee;color:#c3341a}
.chk{display:flex;gap:9px;align-items:flex-start;margin:10px 0}
.chk input{width:22px;height:22px;flex:0 0 auto;margin-top:1px}
.chk span{font-size:13px;line-height:1.4}
.vazio{color:#6b6b70;font-size:13px;padding:6px 0}
.aviso{background:#fff6e5;color:#7a5200;border-radius:10px;padding:10px 12px;font-size:13px;line-height:1.45;margin-top:10px}
.pausado{background:#fff1ee;color:#c3341a}
pre{white-space:pre-wrap;word-break:break-word;background:#fafafa;border:1px solid #f1f1f3;border-radius:10px;padding:10px;font-size:13px;font-family:inherit;margin:6px 0 0}
details{margin-top:8px}
summary{font-size:13px;color:#ee4d2d;cursor:pointer}
.carregando{text-align:center;color:#6b6b70;padding:40px 0}
.graf{display:flex;gap:4px;align-items:flex-end;height:96px;margin:12px 0 4px}
.graf .b{flex:1;display:flex;align-items:flex-end;height:100%}
.graf i{display:block;width:100%;background:#ee4d2d;border-radius:4px;min-height:3px}
.graf .b.vazio i{background:#ececed}
.legenda{display:flex;justify-content:space-between;color:#9a9aa0;font-size:11px}
</style></head><body>
<header>
  <div class="perfil">
    <img src="/icone-192.png" alt="Garimpo">
    <div class="cresce">
      <h1 class="marcanome">Garimpo</h1>
      <p class="bio" id="bio">carregando…</p>
    </div>
    <button id="btpausa" class="b linha2 sec">...</button>
  </div>
  <div class="tabs" id="tabs"></div>
</header>
<main id="app"><div class="carregando">Carregando...</div></main>
<script>
var VIEWS=[["marca","Marca"],["inicio","Início"],["vitrine","Vitrine"],["ofertas","Ofertas"],["campanhas","Campanhas"],["agenda","Calendário"],["comissoes","Comissões"],["conexoes","Conexões"],["ajustes","Ajustes"]];
var REDES=[
  ["Telegram","@ogarimpobr","https://t.me/ogarimpobr","#229ED9","canal dos achadinhos"],
  ["Instagram","@versiculosamem33","https://www.instagram.com/versiculosamem33","#C13584","Versículos Amém"],
  ["TikTok","@versiculosamem","https://www.tiktok.com/@versiculosamem","#010101","Versículos Amém"]
];
var CANAIS=[["telegram","Telegram"],["vitrine","Vitrine"],["instagram","Instagram"],["tiktok","TikTok"],["whatsapp","WhatsApp"]];
var MANUAIS={instagram:1,tiktok:1,whatsapp:1};
var garimpoResultado=null, dicaPostagem=null;
var view="marca", S=null, editando=null, rascunho=null, abrirForm=false, detalhesPuxados={};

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
function pintarTabs(){
  var t=VIEWS.map(function(v){
    var n=0;
    if(v[0]==="inicio"&&S)n=S.tarefas.length;
    return '<button class="tab'+(view===v[0]?" on":"")+'" data-v="'+v[0]+'">'+v[1]+(n?" ("+n+")":"")+'</button>';
  }).join("");
  el("tabs").innerHTML=t;
  var bs=el("tabs").querySelectorAll(".tab");
  for(var i=0;i<bs.length;i++)bs[i].onclick=function(){view=this.getAttribute("data-v");abrirForm=false;editando=null;pintar();window.scrollTo(0,0);};
}
function pintarPausa(){
  var p=S&&S.config.pausa_total;
  var b=el("btpausa");
  b.textContent=p?"Retomar":"Pausar tudo";
  b.className="b linha2 "+(p?"perigo":"sec");
  b.onclick=function(){
    api("/api/pausa",{valor:!p}).then(carregar);
  };
}
function pintar(){
  pintarTabs(); pintarPausa();
  var f={inicio:vInicio,vitrine:vVitrine,ofertas:vOfertas,campanhas:vCampanhas,agenda:vAgenda,comissoes:vComissoes,marca:vMarca,conexoes:vConexoes,ajustes:vAjustes}[view];
  el("app").innerHTML=f();
  if(f===vOfertas)ligarOfertas();
  if(f===vCampanhas)ligarCampanhas();
  if(f===vMarca)ligarMarca();
  if(f===vAgenda)ligarAgenda();
  if(f===vComissoes)ligarComissoes();
  if(f===vConexoes)ligarConexoes();
  if(f===vAjustes)ligarAjustes();
  if(f===vInicio)ligarInicio();
  if(f===vVitrine)ligarVitrine();
  var bio=el("bio");
  if(bio&&S){
    var ativas=S.ofertas.filter(function(x){return x.status==="ativa";}).length;
    bio.textContent=ativas+" ofertas na vitrine"+(S.tarefas.length?" · "+S.tarefas.length+" esperando você":"");
  }
}

/* ---------------- início ---------------- */
function vInicio(){
  var o="";
  if(S.config.pausa_total)o+='<div class="card pausado"><h2>Tudo pausado</h2><p class="sub">Nenhuma publicação sai até você retomar, ali em cima.</p></div>';
  o+='<div class="card"><h2>Precisa de mim '+(S.tarefas.length?'<span class="tag no">'+S.tarefas.length+'</span>':'<span class="tag ok">0</span>')+'</h2>';
  if(!S.tarefas.length)o+='<p class="vazio">Nada esperando por você agora.</p>';
  else o+=S.tarefas.slice(0,12).map(function(t){
    return '<div class="linha"><div class="cresce"><div class="tit">'+h(t.acao)+'</div><div class="sub">'+h(t.alvo)+'</div></div>'+
      '<button class="b linha2 sec" data-ir="'+h(t.tela)+'">Abrir</button></div>';
  }).join("");
  o+='</div>';

  var hoje=S.ofertas.filter(function(x){return x.status==="ativa";});
  o+='<div class="card"><h2>Ofertas de hoje</h2>';
  o+='<div class="sub">'+hoje.length+' ativas na vitrine · '+S.ofertas.filter(function(x){return (x.pendencias||[]).length;}).length+' com pendência</div>';
  o+=hoje.slice(0,5).map(function(x){
    return '<div class="linha"><div class="cresce"><div class="tit">'+h(x.nome)+'</div><div class="sub">'+h(x.preco)+' · '+x.cliques+' cliques</div></div></div>';
  }).join("");
  o+='<button class="b" data-ir="ofertas">Cadastrar nova oferta</button></div>';

  var c=S.comissoes.mes, cl=S.cliques.por_canal, tot=0;
  for(var kk in cl)tot+=cl[kk];
  o+='<div class="card"><h2>Resultados</h2>';
  o+=grafico(S.cliques.por_dia||[]);
  o+='<div class="linha"><div class="cresce"><div class="tit">Cliques nos links</div><div class="sub">'+
     (tot?Object.keys(cl).map(function(k){return nomeCanal(k)+": "+cl[k];}).join(" · "):"dado indisponível")+'</div></div></div>';
  o+='<div class="linha"><div class="cresce"><div class="tit">Comissões (30 dias)</div><div class="sub">'+
     (S.comissoes.pedidos?("estimada "+money(c.estimada)+" · aprovada "+money(c.aprovada)+" · paga "+money(c.paga)):
      "dado indisponível — importe o CSV da loja em Comissões")+'</div></div></div>';
  o+='<button class="b sec" data-ir="comissoes">Ver comissões</button></div>';
  return o;
}
function grafico(dias){
  if(!dias.length)return "";
  var max=1,soma=0;
  for(var i=0;i<dias.length;i++){max=Math.max(max,dias[i].n);soma+=dias[i].n;}
  var barras=dias.map(function(d){
    var alt=Math.round(d.n/max*100);
    return '<div class="b'+(d.n?"":" vazio")+'" title="'+h(d.dia)+': '+d.n+'"><i style="height:'+(d.n?Math.max(alt,4):4)+'%"></i></div>';
  }).join("");
  var ini=dias[0].dia.slice(8,10)+"/"+dias[0].dia.slice(5,7);
  var fim=dias[dias.length-1].dia.slice(8,10)+"/"+dias[dias.length-1].dia.slice(5,7);
  return '<div class="sub">'+soma+' cliques nos últimos '+dias.length+' dias</div>'+
         '<div class="graf">'+barras+'</div>'+
         '<div class="legenda"><span>'+ini+'</span><span>hoje ('+fim+')</span></div>';
}
function ligarInicio(){
  var bs=document.querySelectorAll("[data-ir]");
  for(var i=0;i<bs.length;i++)bs[i].onclick=function(){view=this.getAttribute("data-ir");pintar();window.scrollTo(0,0);};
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
function vOfertas(){
  var o="";
  if(abrirForm||editando)o+=formOferta();
  else{
    o+='<button class="b" id="nova">+ Nova oferta</button>';
    o+='<button class="b sec" id="garimpar">Garimpar ofertas na Shopee</button>';
    if(garimpoResultado)o+='<div class="'+(garimpoResultado.ruim?'aviso':'achado')+'">'+h(garimpoResultado.texto)+'</div>';
  }
  o+='<div class="card"><h2>Minhas ofertas ('+S.ofertas.length+')</h2>';
  if(!S.ofertas.length)o+='<p class="vazio">Nenhuma oferta ainda. Cadastre a primeira com o link que você gerou no painel da loja.</p>';
  o+=S.ofertas.map(function(x){
    var p=(x.pendencias||[]);
    return '<div class="item">'+
      '<div class="topo">'+
        (x.imagem?'<img class="minifoto" src="'+h(x.imagem)+'" alt="">':'<div class="minifoto"></div>')+
        '<div class="cresce"><div class="tit">'+h(x.nome)+'</div>'+
        '<div class="sub">'+h(precoCurto(x.preco))+' · '+h(lojaNome(x.loja))+' · '+x.cliques+' cliques</div>'+
        (x.garimpo_motivos&&x.garimpo_motivos.length?'<div class="sub">garimpada: '+h(x.garimpo_motivos.join(" · "))+'</div>':'')+
        (p.length?'<div class="mini"><span class="tag no">falta: '+h(p.join(", "))+'</span></div>'
                 :'<div class="mini"><span class="tag ok">pronta</span>'+(x.destaque?'<span class="tag al">achado do dia</span>':'')+'</div>')+
        (x.garimpada_em?'<div class="mini"><span class="tag gar">vinda do garimpeiro</span></div>':'')+
        '</div></div>'+
      (x.preco_novo?'<div class="aviso">A loja está com '+h(precoCurto(x.preco_novo))+' agora. Sua oferta diz '+h(precoCurto(x.preco))+'.'+
        '<button class="b" data-preco="'+h(x.id)+'" style="margin-top:8px">Aceitar '+h(precoCurto(x.preco_novo))+'</button></div>':'')+
      '<div class="acoes">'+
        '<button class="b linha2 sec" data-ed="'+h(x.id)+'">Editar</button>'+
        '<button class="b linha2" data-camp="'+h(x.id)+'">Campanha</button>'+
        '<button class="b linha2 sec" data-link="'+h(x.id)+'">Copiar link</button>'+
      '</div></div>';
  }).join("");
  o+='</div>';
  return o;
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
  o+='<label>Link de afiliada (cole exatamente como saiu do painel oficial)</label><input id="f_link" value="'+h(x.link||"")+'" placeholder="https://...">';
  o+='<div class="chk"><input type="checkbox" id="f_conf"'+(x.link_confirmado?" checked":"")+'><span>Confirmo que gerei este link na minha conta de afiliada, no painel oficial da loja.</span></div>';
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
    copiar(S.origem+"/o/"+this.getAttribute("data-link"),this);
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
  o+='<div class="card" style="margin-top:14px"><h2>Levar as redes junto</h2>'+
     '<p class="vazio">Copie este bloco e cole na bio do Instagram, do TikTok ou na descrição do canal.</p>'+
     '<pre id="blocobio">'+h(textoBio())+'</pre>'+
     '<button class="b sec" id="cpbio">Copiar o bloco</button></div>';
  return o;
}
function textoBio(){
  var l=REDES.map(function(r){return r[0]+": "+r[1]+" — "+r[2];});
  l.push("Vitrine: "+location.origin+"/");
  return "Garimpo — achadinhos garimpados todo dia\\n\\n"+l.join("\\n");
}
function ligarMarca(){
  var b=el("cpbio");
  if(b)b.onclick=function(){copiar(textoBio(),this);};
  var t=el("iratarefas");
  if(t)t.onclick=function(){view="inicio";pintar();window.scrollTo(0,0);};
}
function linkDoCanal(c,canal){
  /* sem expressão regular de propósito: a montagem da página come as
     barras invertidas e já quebrou aqui uma vez */
  var t=legendaDoCanal(c,canal)||"";
  var i=t.indexOf("/ir/");
  if(i<0)return "";
  var ini=t.lastIndexOf("http",i);
  if(ini<0)return "";
  var resto=t.slice(ini), fim=resto.length;
  for(var k=0;k<resto.length;k++){
    var cc=resto.charCodeAt(k);
    if(cc===32||cc===10||cc===13||cc===9){fim=k;break;}
  }
  return resto.slice(0,fim);
}
function legendaDoCanal(c,canal){
  if(canal==="whatsapp")return c.pecas.whatsapp.texto;
  if(canal==="tiktok")return c.pecas.tiktok.legenda;
  return c.pecas.instagram.legenda;
}
function fotoDaCampanha(c){
  var o=S.ofertas.filter(function(x){return x.id===c.oferta_id;})[0];
  return o&&o.imagem?o.imagem:"";
}
/* um toque por rede: o WhatsApp abre direto com o texto; nas outras
   o celular abre a folha de compartilhar já com a foto e a legenda */
function postarNoCanal(id,canal,bt){
  var c=acharCamp(id);
  if(!c)return;
  var texto=legendaDoCanal(c,canal);

  /* A área de transferência só aceita escrita enquanto o toque ainda
     "vale". Depois de esperar o download da foto o navegador recusa em
     silêncio, que foi o que fez a legenda não chegar no Instagram.
     Por isso a cópia é a PRIMEIRA coisa, antes de qualquer espera. */
  var copiou=false;
  try{
    if(navigator.clipboard&&navigator.clipboard.writeText){
      navigator.clipboard.writeText(texto);
      copiou=true;
    }
  }catch(e){}

  if(canal==="whatsapp"){
    window.open("https://wa.me/?text="+encodeURIComponent(texto),"_blank");
    return;
  }

  /* O Instagram e o TikTok jogam fora o texto quando vai foto junto.
     Não dá para contornar: a legenda vai colada por você. O aviso fica
     na tela, não num alerta, para continuar lá quando você voltar. */
  dicaPostagem={canal:canal,id:id,copiou:copiou};
  var foto=fotoDaCampanha(c);
  var orig=bt.textContent;
  bt.disabled=true;bt.textContent="Preparando...";
  function semFoto(){
    dicaPostagem.semfoto=true;
    bt.disabled=false;bt.textContent=orig;
    pintar();
  }
  if(!foto||!navigator.share){semFoto();return;}
  fetch("/foto?u="+encodeURIComponent(foto)).then(function(r){
    if(!r.ok)throw new Error("foto");
    return r.blob();
  }).then(function(b){
    var arq=new File([b],"garimpo.jpg",{type:b.type||"image/jpeg"});
    if(navigator.canShare&&!navigator.canShare({files:[arq]}))throw new Error("sem arquivo");
    return navigator.share({files:[arq],text:texto});
  }).then(function(){
    bt.disabled=false;bt.textContent=orig;
    pintar();
  }).catch(function(err){
    bt.disabled=false;bt.textContent=orig;
    if(err&&err.name==="AbortError"){dicaPostagem=null;pintar();return;}
    semFoto();
  });
}
function blocoDica(){
  if(!dicaPostagem)return "";
  var n=nomeCanal(dicaPostagem.canal);
  var t='<div class="achado"><b>A foto foi. Falta colar a legenda.</b><br>'+
    'O '+h(n)+' descarta o texto quando a foto vai junto — não tem jeito pelo compartilhar.<br><br>';
  if(dicaPostagem.semfoto)
    t='<div class="aviso"><b>Seu aparelho não compartilhou a foto.</b><br>'+
      'Segure na foto do produto, em Ofertas, para salvar na galeria. Depois abra o '+h(n)+'.<br><br>';
  t+=(dicaPostagem.copiou
      ?'A legenda já está copiada: toque no campo de legenda do '+h(n)+' e segure para colar.'
      :'Copie a legenda no botão abaixo e cole no campo de legenda do '+h(n)+'.');
  if(dicaPostagem.canal==="instagram")
    t+='<br><br>Em legenda do Instagram o endereço não fica clicável. Para virar toque, use o link na figurinha do Stories ou no link da bio — o botão abaixo copia só ele.';
  t+='<div class="acoes"><button class="b linha2 sec" data-dica="'+h(dicaPostagem.id)+'|'+h(dicaPostagem.canal)+'">Copiar a legenda</button>'+
     '<button class="b linha2 sec" data-dicalink="'+h(dicaPostagem.id)+'|'+h(dicaPostagem.canal)+'">Copiar só o link</button></div>'+
     '<div class="acoes"><button class="b linha2 sec" id="fechardica">Fechar</button></div></div>';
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
      '<div class="sub">'+h(precoCurto(of.preco))+' · '+h(lojaNome(of.loja))+' · '+c.canais.length+' canais</div></div>'+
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
        o+='<p class="frase">Falta você postar em '+h(faltam.map(nomeCanal).join(" e "))+'. A peça já está pronta:</p>';
        o+='<div class="acoes"><button class="b linha2 sec" data-story="'+c.id+'">Baixar Story</button>'+
           '<button class="b linha2 sec" data-cp="tg|'+c.id+'">Copiar texto</button>'+
           '<button class="b linha2 sec" data-link2="'+c.id+'|'+faltam[0]+'">Copiar link</button></div>';
        o+=faltam.map(function(x){
          return '<div class="canalpend"><div class="cresce"><b>'+nomeCanal(x)+'</b>'+
            '<div class="sub2">foto, descrição e link, igual ao Telegram</div></div>'+
            '<button class="b linha2" data-abrir="'+c.id+'|'+x+'">Postar</button>'+
            '<button class="b linha2 sec" data-link2="'+c.id+'|'+x+'">Link</button>'+
            '<button class="b linha2 sec" data-ok="'+c.id+'|'+x+'">Já postei</button></div>';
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
    o+='<button class="b sec" data-story="'+c.id+'">Baixar Story pronto (1080x1920)</button>';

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
    postarNoCanal(pr[0],pr[1],this);
  };
  var cps=document.querySelectorAll("[data-cp]");
  for(var i=0;i<cps.length;i++)cps[i].onclick=function(){
    var p=this.getAttribute("data-cp").split("|"), c=acharCamp(p[1]), t="";
    if(p[0]==="tg")t=c.pecas.telegram.texto;
    if(p[0]==="tt")t=c.pecas.tiktok.legendas.join("\\n")+"\\n\\n"+c.pecas.tiktok.cenas.join("\\n")+"\\n\\n"+c.pecas.tiktok.chamada+"\\n"+c.pecas.tiktok.hashtags;
    if(p[0]==="ig")t=c.pecas.instagram.legenda;
    if(p[0]==="wa")t=c.pecas.whatsapp.texto;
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
    baixarStory(acharCamp(this.getAttribute("data-story")),this);
  };
  var oks=document.querySelectorAll("[data-ok]");
  for(var n=0;n<oks.length;n++)oks[n].onclick=function(){
    var p=this.getAttribute("data-ok").split("|");
    api("/api/campanha/acao",{id:p[0],acao:"concluir_manual",canal:p[1]}).then(carregar);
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
/* Story pronto: a foto do produto com nome, preço e a chamada da vitrine.
   Sai como imagem para você postar com a sua música e a sua figurinha. */
function fotoProxy(u){
  if(!u)return "";
  if(u.indexOf(S.origem)===0)return u;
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
    if(!document.getElementById("fontesStory")){
      var l=document.createElement("link");
      l.id="fontesStory";l.rel="stylesheet";
      l.href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;800&display=swap";
      document.head.appendChild(l);
    }
    if(!document.fonts||!document.fonts.load)return Promise.resolve();
    return Promise.all([
      document.fonts.load("300 120px Inter"),
      document.fonts.load("400 48px Inter"),
      document.fonts.load("600 42px Inter"),
      document.fonts.load("800 36px Inter")
    ]).catch(function(){});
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
function baixarStory(camp,bt){
  var o=S.ofertas.filter(function(x){return x.id===camp.oferta_id;})[0];
  if(!o){alert("Oferta não encontrada.");return;}
  bt.disabled=true;bt.textContent="Montando...";
  carregarFontes().then(function(){desenharStory(o,bt);});
}
function desenharStory(o,bt){
  var L=1080,A=1920,M=72;
  var cv=document.createElement("canvas");cv.width=L;cv.height=A;
  var g=cv.getContext("2d");
  g.imageSmoothingEnabled=true;g.imageSmoothingQuality="high";
  var INTER='Inter, system-ui, -apple-system, sans-serif';
  var TEXTO="#1a1a1a", SUAVE="#767676", VERDE="#00a650", LARANJA="#ee4d2d", LINHA="#ebebeb";

  function fundo(){ g.fillStyle="#ffffff";g.fillRect(0,0,L,A); }

  function topo(){
    g.textAlign="left";
    g.fillStyle=LARANJA;g.font='800 38px '+INTER;
    g.fillText("GARIMPO",M,112);
    var loja={shopee:"Shopee",mercadolivre:"Mercado Livre",tiktokshop:"TikTok Shop"}[o.loja]||"";
    if(loja){
      g.font='500 26px '+INTER;
      var w=g.measureText(loja).width+40;
      g.fillStyle="#f1f1f3";
      pilula(g,L-M-w,76,w,48,24);g.fill();
      g.fillStyle=SUAVE;g.textAlign="center";
      g.fillText(loja,L-M-w/2,107);
      g.textAlign="left";
    }
  }

  function temDesconto(){
    var a=Number(String(o.preco_ref||"").replace(/[^0-9,.]/g,"").replace(",",".")),
        b=Number(String(o.preco||"").replace(/[^0-9,.]/g,"").replace(",","."));
    return (o.preco_ref&&o.preco_ref_fonte&&a&&b&&a>b)?[a,b]:null;
  }

  function textos(){
    var Y_LINHA=1190, Y_NOME_FIM=1352, Y_DE=1436, Y_PRECO=1566,
        Y_DICA=1642, Y_BOTAO=1686, H_BOTAO=118, Y_AVISO=1880;
    var larg=L-M*2;

    g.strokeStyle=LINHA;g.lineWidth=2;
    g.beginPath();g.moveTo(M,Y_LINHA);g.lineTo(L-M,Y_LINHA);g.stroke();

    g.textAlign="left";g.fillStyle=TEXTO;
    var n=ajustarNome(g,o.nome||"",larg,3,48,32,INTER,"400");
    g.font='400 '+n.tam+'px '+INTER;
    var passo=Math.round(n.tam*1.3);
    for(var i=n.linhas.length-1,y=Y_NOME_FIM;i>=0;i--,y-=passo)g.fillText(n.linhas[i],M,y);

    var d=temDesconto();
    if(d){
      var de="R$ "+d[0].toFixed(2).replace(".",",");
      g.font='400 34px '+INTER;g.fillStyle=SUAVE;
      g.fillText(de,M,Y_DE);
      var wde=g.measureText(de).width;
      g.strokeStyle=SUAVE;g.lineWidth=2;
      g.beginPath();g.moveTo(M,Y_DE-11);g.lineTo(M+wde,Y_DE-11);g.stroke();
    }

    g.fillStyle=TEXTO;g.font='300 122px '+INTER;
    var preco=precoTexto(o.preco);
    g.fillText(preco,M,Y_PRECO);
    var wp=g.measureText(preco).width;
    if(d){
      var pct=Math.round((1-d[1]/d[0])*100);
      if(pct>0){
        g.fillStyle=VERDE;g.font='600 44px '+INTER;
        g.fillText(pct+"% OFF",M+wp+28,Y_PRECO-10);
      }
    }

    g.fillStyle=SUAVE;g.font='400 30px '+INTER;
    g.fillText("procure por este nome na vitrine",M,Y_DICA);

    g.fillStyle=LARANJA;
    pilula(g,M,Y_BOTAO,larg,H_BOTAO,18);g.fill();
    g.fillStyle="#ffffff";g.font='600 42px '+INTER;g.textAlign="center";
    g.fillText("VER NO LINK DA BIO",L/2,Y_BOTAO+H_BOTAO/2+15);

    g.fillStyle="#9a9aa4";g.font='400 24px '+INTER;
    g.fillText("Link de afiliada — eu recebo comissão, você não paga a mais",L/2,Y_AVISO);
  }

  function exportar(){
    cv.toBlob(function(b){
      if(!b){bt.disabled=false;bt.textContent="Não consegui montar";return;}
      var a=document.createElement("a");
      a.href=URL.createObjectURL(b);
      a.download="story-"+(o.nome||"oferta").replace(/[^a-zA-Z0-9]+/g,"-").toLowerCase().slice(0,50)+".png";
      document.body.appendChild(a);a.click();document.body.removeChild(a);
      setTimeout(function(){URL.revokeObjectURL(a.href);},8000);
      bt.disabled=false;bt.textContent="Baixar Story pronto (1080x1920)";
    },"image/png");
  }

  /* foto inteira, sem cortar, como o anúncio mostra */
  function comFoto(img){
    var cx=M,cy=170,cw=L-M*2,ch=960;
    var e=Math.min(cw/img.width,ch/img.height);
    var lw=img.width*e,lh=img.height*e;
    g.drawImage(img,cx+(cw-lw)/2,cy+(ch-lh)/2,lw,lh);
    topo();textos();exportar();
  }
  function semFoto(){
    g.fillStyle="#f6f6f6";g.fillRect(M,170,L-M*2,960);
    g.fillStyle="#b6b6bc";g.font='500 40px '+INTER;g.textAlign="center";
    g.fillText("sem foto",L/2,660);
    topo();textos();exportar();
  }

  fundo();
  if(!o.imagem){semFoto();return;}
  var tentou=false;
  var img=new Image();
  img.crossOrigin="anonymous";
  img.onload=function(){comFoto(img);};
  img.onerror=function(){
    if(!tentou){tentou=true;img.src=fotoProxy(o.imagem);return;}
    semFoto();
  };
  img.src=fotoProxy(fotoGrande(o.imagem));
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
  var o='<div class="card"><h2>Calendário · hora de '+h(S.fuso)+'</h2>';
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
  var o='<div class="card"><h2>Comissões</h2>';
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
  var o='<div class="card"><h2>Central de conexões</h2><p class="sub">Cada conta só aparece como conectada depois de validada. Abaixo, o que de fato está liberado hoje.</p></div>';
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
  var o='<div class="card"><h2>Como as publicações saem</h2>';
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
if("serviceWorker" in navigator){try{navigator.serviceWorker.register("/sw.js");}catch(e){}}
</script>
</body></html>`;
}
