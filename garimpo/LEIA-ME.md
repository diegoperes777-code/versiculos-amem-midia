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

## Comandos do bot

`/add Nome | Preço | Link | Imagem` · `/listar` · `/remover <id>` ·
`/pausar` · `/retomar` · `/fila` · `/resumo`

## Como é publicado

O Worker `garimpo` está ligado a este repositório pelas Compilações da
Cloudflare: diretório raiz `garimpo`, branch `main`, comando de implantação
`npx wrangler deploy`. Cada commit aqui publica sozinho.
