# Garimpo

Código do Worker do Garimpo, que roda em `garimpo.diegoperes777.workers.dev`.

## O que tem aqui

- `worker.js` — o app inteiro: vitrine pública, bot do Telegram e painel `/app`.
- `wrangler.jsonc` — já deixa configurado o banco KV (`DB` → `garimpo-dados`)
  e o robô que roda a cada 5 minutos. A Cloudflare lê este arquivo sozinha.

## As duas senhas

Elas **não** ficam neste repositório, que é público. Ficam na Cloudflare, em
`Settings > Variables and Secrets`, as duas do tipo **Secret**:

| Nome | O que é |
|---|---|
| `BOT_TOKEN` | token do @OGarimpoBrBot (pegue no @BotFather com `/mytoken`) |
| `PAINEL_KEY` | uma senha sua; é ela que abre o painel |
| `SHOPEE_APP_ID` | opcional: App ID da API de Afiliados da Shopee |
| `SHOPEE_SECRET` | opcional: App Secret da mesma API |

As duas últimas só existem depois que a Shopee aprova o acesso à Open API,
no painel de afiliados. Enquanto não existirem, o app funciona igual; assim
que entrarem, colar o link passa a trazer nome, preço, foto e comissão
direto da Shopee, sem mais nada para configurar.

## Endereços

- Vitrine: `/`
- Vitrine de uma categoria (link da bio): `/c/artigos-cristaos`
- Painel no celular: `/app?k=SUA_SENHA`
- Religar o bot depois de mudar algo: `/setup?key=SUA_SENHA`
- Para o Google: `/sitemap.xml` e `/robots.txt` (gerados sozinhos)

## Visual

A vitrine, a página de cada oferta e o painel seguem o mesmo visual:
fontes Outfit e Inter, laranja da marca e **modo escuro automático** quando
o celular está no escuro. A vitrine mostra os produtos em grade, com o
achado do dia em destaque; cada oferta tem dados estruturados (Google
mostra preço) e sugestões de outras ofertas. O painel tem navegação
embaixo (Marca, Início, Ofertas, Campanhas e Mais), indicadores na tela
de Início e busca e filtros em Ofertas.

## Comandos do bot

`/add Nome | Preço | Link | Imagem` · `/listar` · `/remover <id>` ·
`/pausar` · `/retomar` · `/fila` · `/resumo`

## Como é publicado

O Worker `garimpo` está ligado a este repositório pelas Compilações da
Cloudflare: diretório raiz `garimpo`, branch `main`, comando de implantação
`npx wrangler deploy`. Cada commit aqui publica sozinho.
