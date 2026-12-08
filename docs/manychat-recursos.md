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
| Boas-vindas / Ice breakers (perguntas prontas na 1ª conversa) | 🟢 | API `messenger_profile` (Instagram e Messenger) |
| Menu fixo do Direct | 🟢 | `persistent_menu` (Messenger e Instagram) |
| **Novo seguidor** | 🔴 | A API do Instagram não avisa quando alguém segue. Nenhuma ferramenta oficial tem esse gatilho |
| **Curtida em post** | 🔴 | Não existe webhook de curtida |
| Visualização de story | 🔴 | Não existe webhook |

## Ações dentro do fluxo

| Recurso | Situação | Observação |
|---|---|---|
| Várias mensagens com espera | ✅ | Até 30 s entre mensagens |
| Botões de resposta rápida | ✅ | WhatsApp até 3, Direct até 13 |
| Imagem, vídeo, PDF na mensagem | 🟢 | Upload para o Storage e envio como anexo (WhatsApp: documento) |
| Cartões com botão de link (carrossel) | 🟢 | Template genérico no Instagram/Messenger |
| **Só para seguidores** ("siga para receber o PDF") | 🟡 | Campo `is_user_follow_business` do perfil; depende do recurso *Business Asset User Profile Access* (App Review) |
| Condições (tem etiqueta, já é cliente, é seguidor) | 🟢 | Ramificação simples por etiqueta/campo |
| Coletar dados (pedir e-mail, WhatsApp, CNPJ) e salvar na ficha | 🟢 | Pergunta → resposta grava no contato |
| Pôr/tirar etiqueta, mudar etapa do funil | 🟢 | Ação no passo |
| Avisar a equipe / passar para humano | ✅ | Handoff + etiqueta "humano" |
| Teste A/B (mensagem aleatória) | 🟢 | Já fazemos isso na resposta pública do comentário |
| Enviar para webhook / planilha (Zapier, Google Sheets) | 🟢 | Ação "enviar dados" |

## Crescimento e transmissão

| Recurso | Situação | Observação |
|---|---|---|
| **Link na bio** | ✅ | Tela "Link na bio" (visitas e cliques) |
| QR code / link de entrada no Direct e WhatsApp | 🟢 | Gera `ig.me` e `wa.me` com ref |
| Transmissão no WhatsApp (modelos aprovados) | ✅ | Disparos |
| Transmissão no Instagram/Messenger para todos | 🔴 | Só dentro de 24h da última mensagem da pessoa (regra da Meta) |
| Sequências (mensagem no dia 1, 3, 7) | 🟡 | WhatsApp com modelos; Instagram só dentro de 24h |
| Relatório por fluxo (execuções, cliques) | 🟡 | Hoje: execuções; dá para somar cliques em botões |

## Ordem sugerida
1. Gatilhos de story (resposta e menção) e link `ig.me?ref=` — fáceis e muito usados por perfis de dicas/eventos.
2. Resposta padrão e ice breakers.
3. Etiqueta/etapa/coletar dado como ações do fluxo.
4. Imagem/PDF nas mensagens.
5. "Só para seguidores", depois do App Review.
