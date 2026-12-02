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
- Link da bio do Instagram: `/ig` · do TikTok: `/tt` (os cliques de quem
  chega por eles aparecem separados por rede)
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

## Instagram e TikTok

Postar sozinho nessas redes exige app aprovado pela Meta e pelo TikTok.
Até lá, o Garimpo faz o resto:

1. Na hora marcada da campanha, o robô manda no seu Telegram privado a
   foto, a legenda pronta (numa mensagem só dela, para copiar) e o botão
   que abre o app direto em Campanhas.
2. No app, cada rede tem o seu botão: **Stories** e **Feed** no Instagram,
   **Postar foto** no TikTok. Um toque monta a arte (1080x1920 ou
   1080x1350), abre a rede com ela e deixa copiado o que você vai colar:
   o link (para a figurinha do Stories) ou a legenda (Feed e TikTok).
3. As legendas são feitas para cada rede: chamada para o link da bio,
   hashtags da categoria e aviso de afiliado. Campanhas antigas ganham
   as legendas novas em "Refazer peças com os dados atuais".

## Robô do lucro (Ajustes › Robô do lucro)

Tudo de graça, com o que o app já tem:

- **Reprise das campeãs** (ligada): todo dia, no horário escolhido, a oferta
  que mais deu clique ou comissão e não saiu no Telegram nos últimos dias
  volta a ser divulgada. No modo "aprovar" chega no seu Telegram com o
  botão Aprovar; no piloto automático entra direto na fila.
- **Seleção do dia** (desligada até você ligar): um post por dia no canal
  com os mais procurados, cada um com o seu link rastreado.
- **Sub_id da Shopee** (desligado até você ligar): marca o canal no link
  (`garimpo-telegram`, `garimpo-instagram`…) para o relatório dizer de onde
  veio a venda. Confira no próximo relatório se a coluna veio preenchida.
- **Comissões › O que mais rende**: quanto vale cada clique, os produtos
  que mais renderam e de qual rede veio a venda.
- **Início › Plano para faturar**: os passos que mais aumentam a comissão,
  cada um com o botão que resolve.
- Na vitrine: selo "em alta" nas 3 mais clicadas, ordem "Mais procurados"
  e as vendas e a nota da Shopee em cada produto garimpado.

## Lista Garimpo (divulgação entre canais)

O @OGarimpoBrBot também funciona como "lista de divulgação", de graça:

1. O dono de um canal ou grupo manda `/start` para o bot (ou toca no link
   `https://t.me/OGarimpoBrBot?start=lista`) e toca em "Adicionar ao meu
   canal". O Telegram já pede as permissões certas.
2. O bot registra o canal, pergunta a categoria ao dono e avisa você.
3. Nos horários da Lista (padrão 10:00 e 20:00) o bot publica em cada
   participante uma lista com botões para os outros. O @ogarimpobr vai
   sempre em primeiro, e o último botão convida novos canais.
4. A lista anterior é apagada antes da nova (e depois de 6 h, ajustável).
   Quem tira o bot de administrador sai da lista sozinho.

No app: Mais › Lista (participantes, horários, link de convite, bloquear,
publicar agora). Em grupos o bot nunca responde conversas, só publica a
lista. Para caber no plano grátis, a lista sai aos poucos: alguns canais
a cada 10 minutos.
