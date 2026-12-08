# Recursos do ManyChat × o que a API da Meta permite no MM CRM

Levantamento de 08/12/2026. Legenda: ✅ já temos · 🟢 dá para fazer · 🟡 dá com limitação · 🔴 a Meta não permite (nem o ManyChat faz de verdade).

## Gatilhos (o que inicia um fluxo)

| Recurso do ManyChat | Situação | Observação |
|---|---|---|
| Palavra-chave no Direct / WhatsApp | ✅ | Respostas prontas (contém, exata) |
| Comentário com palavra-chave em post/reels | ✅ | Resposta pública + Direct privado; filtro por post |
| Qualquer comentário | ✅ | Opção "Qualquer comentário" |
| **Resposta a story** (pessoa responde um story) | ✅ | Chega no webhook como mensagem com `reply_to.story`; dá para gatilho próprio |
| **Menção em story** (marcou @qualeorolesp) | ✅ | Chega como anexo `story_mention`; dá para agradecer/mandar cupom automaticamente |
| **Link com ref** (`ig.me/m/qualeorolesp?ref=promo`) | ✅ | Webhook `messaging_referrals`; útil em bio, QR code, site e anúncios |
| Clique em anúncio "enviar mensagem" (Instagram/Messenger/WhatsApp) | 🟢 | O `referral` do anúncio já é gravado no WhatsApp; dá para gatilho por anúncio |
| Comentário em live | 🟡 | Campo `live_comments`; só durante a live |
| Mensagem padrão (nenhuma palavra casou) | ✅ | "Resposta padrão", 1x a cada 12 h por conversa |
| Boas-vindas / Ice breakers (perguntas prontas na 1ª conversa) | ✅ | Aba "👋 Boas-vindas" em Respostas prontas: até 4 perguntas no Instagram/Messenger (`messenger_profile`) e no WhatsApp (`conversational_automation`, com fluxo "Boas-vindas" na 1ª conversa) |
| Menu fixo do Direct | ✅ | Aba "👋 Boas-vindas e menu": até 20 itens; com link abre o site, sem link o toque vira mensagem (casa com fluxo) |
| **Novo seguidor** | 🔴 | A API do Instagram não avisa quando alguém segue. Nenhuma ferramenta oficial tem esse gatilho |
| **Curtida em post** | 🔴 | Não existe webhook de curtida |
| Visualização de story | 🔴 | Não existe webhook |

## Ações dentro do fluxo

| Recurso | Situação | Observação |
|---|---|---|
| Várias mensagens com espera | ✅ | Até 30 s entre mensagens |
| Botões de resposta rápida | ✅ | WhatsApp até 3, Direct até 13 |
| Imagem, vídeo, PDF na mensagem | ✅ | Upload para o bucket `flow-media`; WhatsApp envia como mídia/documento (com botões, vira cabeçalho); no Direct, o que a Meta recusar (ex.: PDF no Instagram) vai como link. 1º passo de fluxo de comentário não leva mídia (resposta privada é só texto) |
| Cartões com botão de link (carrossel) | ✅ | Carrossel (modelo genérico) no Direct/Messenger; no WhatsApp cada cartão vai como mensagem com botão de link |
| **Só para seguidores** ("siga para receber o PDF") | 🟡 | Feito: passo com "Só para seguidores" pede para seguir e mostra o botão "Já segui". Usa `is_user_follow_business`, que depende do *Business Asset User Profile Access* (App Review); sem ele, manda para todos |
| Condições (tem etiqueta, já é cliente, é seguidor) | ✅ | Por passo: tem/não tem etiqueta, tem/não tem dado, dado igual a, é/não é contato; se não, pula ou encerra. Seguidor: "Só para seguidores" |
| Coletar dados (pedir e-mail, WhatsApp, CNPJ) e salvar na ficha | ✅ | "Pedir dado" no passo: nome, e-mail, WhatsApp, CNPJ/CPF, cidade, @ ou campo livre; valida, pergunta de novo 1 vez; WhatsApp informado no Direct cria/liga o contato no CRM |
| Pôr/tirar etiqueta, mudar etapa do funil | ✅ | "Mais opções" do passo (no Direct, etapa só vale depois que a conversa vira contato) |
| Avisar a equipe / passar para humano | ✅ | Handoff + etiqueta "humano" |
| Teste A/B (mensagem aleatória) | 🟢 | Já fazemos isso na resposta pública do comentário |
| Enviar para webhook / planilha (Zapier, Google Sheets) | ✅ | Por passo (administrador): POST JSON com nome, WhatsApp, e-mail, @, etiquetas e dados; ajuda com o Apps Script da planilha |

## Crescimento e transmissão

| Recurso | Situação | Observação |
|---|---|---|
| **Link na bio** | ✅ | Tela "Link na bio" (visitas e cliques) |
| QR code / link de entrada no Direct e WhatsApp | ✅ | No editor do fluxo: links `ig.me`/`m.me` com ref e `wa.me` com a palavra-chave, com QR para baixar (PNG); QR também no Link na bio |
| Transmissão no WhatsApp (modelos aprovados) | ✅ | Disparos |
| Transmissão no Instagram/Messenger para todos | 🔴 | Só dentro de 24h da última mensagem da pessoa (regra da Meta) |
| Sequências (mensagem no dia 1, 3, 7) | ✅ | WhatsApp (aba ⏱ Sequências): modelos aprovados ou texto dentro de 24 h; entra por etiqueta, número ou passo do fluxo; para em opt-out e (opcional) quando responde. Instagram: não (só 24 h) |
| Relatório por fluxo (execuções, cliques) | ✅ | 📊 Relatório: disparos, pessoas, mensagens, cliques por botão (com %), dados coletados, webhooks; 7/30/90 dias |

## Ordem sugerida
1. ~~Gatilhos de story (resposta e menção) e link `ig.me?ref=`~~ — feito.
2. ~~Resposta padrão e ice breakers~~ — feito.
3. ~~Etiqueta/etapa/coletar dado como ações do fluxo~~ — feito.
4. ~~Imagem/PDF nas mensagens~~ — feito.
5. ~~"Só para seguidores"~~ — feito; passa a filtrar de verdade depois do App Review.
6. ~~Menu fixo, condições, cartões com link, planilha/webhook~~ — feito.
7. ~~Relatório por fluxo (cliques em botões), QR code dos links, sequências no WhatsApp com modelos~~ — feito.
8. Próximos candidatos: teste A/B de mensagens do fluxo, gatilho por palavra-chave em respostas de story com mídia, exportar relatório em CSV.
