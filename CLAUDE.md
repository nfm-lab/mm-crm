# MM CRM — CRM de WhatsApp com chatbot IA e disparos pagos

CRM próprio da agência **MetaMarketing** (dona do app Meta) para atender clientes como a **Uma Bala** (atacado B2B de moda).
Sem plataformas pagas de terceiros: Meta WhatsApp Cloud API + Supabase (plano gratuito) + Gemini (API gratuita) + GitHub Pages.
Responda e escreva textos de interface sempre em **português do Brasil**.

## Estrutura

```
src/                     painel React + Vite (SPA), base "/mm-crm/"
  main.tsx               login + menu (navegação por #hash): Dashboard, Chat ao vivo (#conversas), Instagram e Facebook (#social),
                         CRM, Contatos, Disparos, Agenda, Treinar bot, Números, Equipe (só admin)
  lib.ts                 cliente Supabase (chave PUBLICÁVEL), callFn(), tipos, listNumbers() (RPC), listStages(),
                         getMe() (papel), listTags(), listContactLists(), loadFbSdk(), downloadCsv()
  Dashboard.tsx          KPIs, conversas por dia, funil, quem respondeu, disparos, redes (RPC crm_dashboard)
  Conversas.tsx          "Chat ao vivo": caixa de entrada do WhatsApp em tempo real + ficha do contato ao lado
  Contatos.tsx           filtros avançados + ações em massa, catálogo de etiquetas, listas de transmissão
  Social.tsx             Direct do Instagram + Messenger, comentários (responder, privado, ocultar), conexão das Páginas
  Agenda.tsx             conexão Google Agenda, disponibilidade, horários livres, agendamentos
  Equipe.tsx             usuários do painel e papel (admin/atendente)
  ContactPanel.tsx       ficha: nome do cliente (customer_name, prioridade em displayName e {{nome}}), etapa, @ do Instagram da loja (coluna company), CNPJ, cidade/UF, e-mail, outro WhatsApp (alt_phone),
                         etiquetas, opt-in, bot, notas. Valor do negócio saiu das telas (coluna deal_value continua no banco)
  Crm.tsx                funil (kanban arrastável) / lista, KPIs, filtros, importação de CSV
  Disparos.tsx           campanhas (lista, relatório ao vivo, pausar/retomar/cancelar), nova campanha, modelos
  TemplateEditor.tsx     criador de modelos (cabeçalho texto/imagem/vídeo/documento/localização, amostras, botões, prévia, validações)
  templates.tsx          tipos/ajudas de modelos: parâmetros de envio (TemplateParamsFields), prévia (TemplateBubble), waFormat()
  EmojiPicker.tsx        seletor de emoji (chat do WhatsApp, Direct, comentários, modelos) + insertAtCursor/wrapSelection
  Numeros.tsx            Embedded Signup (coexistência ou número novo) + gestão dos números
  TreinarBot.tsx         configurações do bot, base de conhecimento (FAQ/links/arquivos/texto, com edição), playground
  Fluxos.tsx             "Respostas prontas" (#fluxos): fluxos por palavra-chave/gatilho para WhatsApp, Direct/Messenger e comentários
  FlowReport.tsx         📊 relatório de um fluxo (RPC flow_report); Sequencias.tsx = aba ⏱ Sequências; QrCode.tsx = QR (pacote qrcode)
  Bio.tsx / BioPublic.tsx  "Link na bio" (#bio): editor + página pública sem login em /mm-crm/?l=<slug> (public/404.html leva /mm-crm/<slug> para lá)
  Empresas.tsx           empresas da agência (só is_owner): criar, renomear, abrir; seletor de empresa no menu
supabase/functions/      Edge Functions (Deno)
  _shared/wa.ts          db, CORS, crmUser(), tokenFor(), graph(), recordOutbound()
  whatsapp-webhook       recebe tudo da Meta (verify_jwt = false!), valida assinatura HMAC, grava, aciona o bot
  send-message           envio manual pelo painel
  bot-reply              resposta do bot (Gemini) com base de conhecimento; [HANDOFF] passa para humano
  kb-ingest              transforma FAQ/link/arquivo/texto em trechos (kb_chunks)
  wa-admin               connect_number, register_number, refresh_number, coexistence_sync, set_active, sync_templates, create_template
  campaign-run           preview/start/pause/resume/cancel + chamada do agendador (header x-cron-key); público aceita list_ids
  social                 connect (admin, Páginas/Messenger), connect_instagram (admin, login unificado), sync_comments, send_dm, reply_comment, private_reply, hide_comment, mark_read
  sequence-run           Sequências do WhatsApp: agendador (x-cron-key, pg_cron mm-crm-sequences a cada 5 min) + run_now do painel
  calendar               OAuth do Google (verify_jwt = false; GET = retorno do Google), slots, events, book, cancel
  _shared/social.ts      eventos object=instagram|page do webhook (Direct, Messenger, comentários)
  _shared/flows.ts       motor das Respostas prontas (findFlow, runWhatsappFlow, runDmFlow, runCommentFlow, continuePending)
  _shared/calendar.ts    token Google, freeSlots(), bookSlot() — base para o bot agendar
supabase/migrations/     histórico do banco (já aplicado no projeto remoto, nesta ordem)
.github/workflows/pages.yml   build + deploy no GitHub Pages a cada push na main
```

## Ambientes e IDs (não são segredos)

- Painel: https://nfm-lab.github.io/mm-crm/ — repo `nfm-lab/mm-crm` (público).
- Supabase: projeto `uma-bala-crm-whatsapp`, ref `utkdcbtjmkedpucjnbuz`, região sa-east-1, plano gratuito.
  URL `https://utkdcbtjmkedpucjnbuz.supabase.co`. Webhook: `.../functions/v1/whatsapp-webhook`.
- App Meta **WPUB**: App ID `1476178584703008`, dono BM **MetaMarketing** (`385832925513028`, verificada, Tech Provider).
  Embedded Signup config_id `1055425900923382`, Graph API `v27.0`. Domínio `https://nfm-lab.github.io/` liberado no JS SDK.
  Campos do webhook: messages, smb_message_echoes, history, smb_app_state_sync, account_update.
- Número de teste conectado: "SAC Uma Bala" (número virtual +1 555), phone_number_id `1582555324934590`,
  WABA `1454186872987244` (BM BM2_kissastore_Ads, compartilhada com a MetaMarketing). Modo cloud_api, CONNECTED, TIER_250.
- Usuário do painel: tabela `crm_users` (hoje só nataliamfiorini@gmail.com). Acesso via RLS + `is_crm_user()`.

## Segredos (ficam SÓ nas Edge Function Secrets do Supabase; nunca no repo)

`WA_ACCESS_TOKEN` (token do system user crm-whatsapp da MetaMarketing), `WA_APP_SECRET`, `WA_VERIFY_TOKEN`, `GEMINI_API_KEY`,
`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (OAuth do Google Agenda; redirect `.../functions/v1/calendar`).
Tokens de Página (Instagram/Messenger) ficam em `social_accounts.access_token` (painel lê só a RPC `list_social_accounts()`);
o token do Google fica em `calendar_connections` (painel lê só `calendar_status()`).
Tokens por número (Embedded Signup) ficam em `wa_business_numbers.access_token`; o painel nunca lê essa tabela,
só a RPC `list_business_numbers()`. A chave do agendador fica em `internal_settings.cron_key`.

## Comandos

```bash
npm install && npm run dev            # painel local
npm run build                         # tsc + vite (o tsconfig só inclui src/)
supabase link --project-ref utkdcbtjmkedpucjnbuz
supabase functions deploy <nome>      # whatsapp-webhook e calendar precisam de --no-verify-jwt
supabase db push                      # novas migrações (as atuais já estão aplicadas)
```
Push na `main` publica o painel sozinho (GitHub Actions). Funções e migrações NÃO são publicadas pelo Actions: use o CLI.

## Regras de negócio importantes

- **Multiempresas num só banco** (08/12/2026): `companies` + `company_members(company_id, email, role)`; `crm_users.is_owner`
  (dona da agência, vê todas) e `current_company_id` (empresa aberta no painel; RPCs `my_companies`, `set_current_company`,
  `create_company`, `rename_company`, `team_list/team_save/team_remove`, `crm_me` traz company_id/company_name/is_owner).
  Toda tabela de dados tem `company_id` (default `company_default()`), RLS `company_id = current_company()`; gatilhos
  `derive_company()` preenchem pelo número/página/pai. Edge Functions usam `crmCtx(req, body.company_id)` → {email, company, admin};
  service_role sem company_id = empresa padrão (`internal_settings.default_company`, a Uma Bala). wa_contacts PK (company_id, wa_id);
  bot_settings/scheduling_settings 1 linha por empresa (o painel ainda filtra `.eq("id", 1)`, que vale porque o RLS já filtra a empresa).
  Um número/Página/Instagram pertence a uma empresa só (conectar em outra dá erro).
- Link na bio: `bio_pages` (slug único global) + `bio_links` (clicks); visitante usa só as RPCs `bio_public(slug)` (conta visita) e `bio_click(id)`.
- Gatilhos das Respostas prontas (`auto_flows.match`): contains | exact | any (comentário) | story_reply | story_mention | ref (link
  ig.me/m/<@>?ref=<código> ou m.me/<página>?ref=; códigos nas keywords) | default (nada combinou; 1x a cada 12 h por conversa) | welcome (WhatsApp, 1ª conversa).
  Webhook detecta story_mention (anexo), reply_to.story e referral.ref. Novo seguidor/curtida/view de story: a Meta não avisa.
  Lista ManyChat × MM CRM em docs/manychat-recursos.md.

- Papéis (`crm_users.role`): `admin` cria/edita etiquetas, conecta contas/agenda e gerencia a Equipe; `agent` só usa as
  etiquetas do catálogo (`tags`). O gatilho `enforce_contact_tags` barra etiqueta nova vinda de atendente; backend/bot passam livre.
- Listas de transmissão: `contact_lists` + `contact_list_members`; no disparo viram `audience.list_ids` (opt-in/opt-out continuam valendo).
- Instagram conecta pela **API com login unificado** (Login do Facebook para Empresas + `bot_settings.ig_login_config_id`,
  sem Página): `social_accounts.login = 'unified'`, `page_id = ig_user_id`, Direct/privado em `POST {ig_user_id}/messages`.
  Página do Facebook (Messenger + comentários) continua pelo login do Facebook (`login = 'facebook'`, sem permissões de Instagram).
  Ao conectar pelo login unificado, `move_instagram_history()` leva conversas/comentários do Instagram da Página para a conta nova
  (mescla nome/@/foto/não lidas quando a conversa nova já existe). `social_accounts.linked_page_id` guarda a Página ligada.
- Perfil de quem manda Direct (`instagramProfile()` em `_shared/social.ts`): token unificado → token da Página ligada →
  `/{ig}/conversations?platform=instagram&user_id=` (só o @). O log da função diz o caminho ("perfil instagram ... via X").
  Conversa sem nome é completada na próxima mensagem; botão "Atualizar nomes" (Contas) faz o backfill.
- Bot nas redes (`bot-reply` modos `social_dm` e `social_comment`, acionados pelo webhook): liga por conta em Instagram e Facebook → Contas
  (`social_accounts.bot_dm`, `bot_comments` = off|public|private, RPC admin `set_social_bot`), pausa por conversa
  (`social_threads.bot_enabled`, botão 🤖 no topo da conversa; handoff pausa sozinho). Modo teste: `bot_settings.social_test_users`
  (@ ou nomes; vazio = todos). Comentário: só os principais, 1 vez (`social_comments.bot_replied`); sem resposta na base fica para a
  equipe. Facebook: resposta pública exige pages_manage_engagement (fora do app) → sempre privada. Também depende de `bot_settings.enabled`.
- Respostas prontas (`auto_flows`): canal whatsapp|dm|comment, status off|test|on (test = só `bot_settings.social_test_users`,
  que aceita @, nome ou número), conta opcional (`account_id` = page_id ou phone_number_id), post opcional (`media_id`),
  palavras-chave (contém a palavra inteira, mensagem exata ou — só comentários — `any` = qualquer comentário, que perde para palavra-chave; sem acento/caixa/pontuação), passos `[{text, delay, buttons}]` (delay 0–30 s; no 1º passo = espera antes de responder)
  (botões: WhatsApp até 3 interativos, Direct até 13 quick replies; o texto do botão volta como mensagem e casa com outro fluxo).
  Rodam no `bot-reply` ANTES da IA e mesmo com a IA desligada; o webhook aciona o bot-reply para toda mensagem/comentário com texto.
  Comentário → público (só Instagram) + 1ª mensagem como resposta privada; o resto fica em `social_threads.pending_flow_id/step`
  e vai quando a pessoa responder (até 7 dias). Conversa com bot pausado não recebe fluxo (exceto comentários). sent_by = `flow:<nome>`.
  Passo também aceita (08/12): `media {url,type image|video|audio|document,name}` (bucket público `flow-media`, pasta = company_id),
  `tags_add/tags_remove`, `stage_id`, `collect` (customer_name|email|phone|document|city|instagram|custom + `collect_key`,
  `collect_retry`) e `followers_only` + `gate_text` (botão "Já segui"). Espera fica em `pending_flow_id/step/at/kind`
  (kind continue|collect|collect_retry|gate|gate_retry) em `social_threads` E em `wa_contacts`; pedir dado/seguir espera 24 h,
  resposta inválida pergunta de novo 1 vez. Dado coletado no Direct fica em `social_threads.fields` (+ `tags`); WhatsApp
  informado cria/liga o contato (`social_threads.wa_id`). No WhatsApp vai direto para as colunas do contato (`phone` → alt_phone,
  `instagram` → company, custom → `custom`). Seguidor: `GET {igsid}?fields=is_user_follow_business`; null (sem o recurso do
  App Review) não bloqueia.
  Mais campos do passo: `cond {type tag|no_tag|field|no_field|field_eq|contact|no_contact, tag, field, value}` + `cond_else`
  skip|stop (avaliada em etiquetas/campos da conversa e do contato ligado); `cards [{title, subtitle, image_url, url, button}]`
  (Direct: modelo genérico; WhatsApp: interactive cta_url por cartão; falha → links em texto); `webhook` (https; POST JSON
  {event, flow, step, channel, contact{whatsapp,name,username,email,document,city,instagram,tags,fields}}, timeout 8 s).
  Passo pode ser só ação (etiqueta/etapa/webhook, sem texto). Fluxo de comentário: 1º passo só texto, condição ignorada.
- Boas-vindas (aba em Respostas prontas): IG/Messenger = ice breakers em `{nó}/messenger_profile` (Instagram unificado:
  nó = ig_user_id + `platform=instagram`; ações `social` get_ice_breakers/set_ice_breakers); o toque chega como postback e vira
  mensagem com o texto da pergunta. WhatsApp = `wa-admin` get_automation/set_automation (`conversational_automation`: até 4
  prompts + `enable_welcome_message`); o webhook recebe `request_welcome` → bot-reply `trigger: welcome` → fluxo com match `welcome`.
  Menu fixo (IG/Messenger): `social` get_menu/set_menu (`persistent_menu`; Messenger pede `get_started`, criado se a Meta exigir).
- Relatório por fluxo (08/12): `flow_events` (kind run|sent|buttons|click|collected|stopped|webhook_ok|webhook_fail, conv =
  `wa:<wa_id>` ou id da social_thread) gravado pelo motor; clique = mensagem que bate com um botão enviado nas últimas 24 h
  (`trackClick` no bot-reply, antes dos fluxos). Painel lê a RPC `flow_report(p_flow, p_days)`.
- Modelos (17/12): wa-admin create_template aceita `header {format TEXT|IMAGE|VIDEO|DOCUMENT|LOCATION, text, example, media_url}`
  e `buttons [{type QUICK_REPLY|URL|PHONE_NUMBER|COPY_CODE, text, url (com {{1}} no fim = dinâmico), example, phone_number}]`;
  mídia de exemplo sobe pela Resumable Upload API (`{APP_ID}/uploads` → header_handle). delete_template (admin) e o sync marcam
  `status = DELETED` (campanhas apontam para wa_templates). `wa_templates.rejected_reason`. Parâmetros de envio (campanha e
  sequência) em `_shared/template.ts`: header image|video|document|text|location, body[], buttons [{index, sub_type url|copy_code, value}].
- Sequências do WhatsApp (08/12): `sequences` (steps `[{delay_hours, kind template|text, template_name, language, category,
  params{header,body[]}, text}]`, stop_on_reply, phone_number_id opcional) + `sequence_enrollments` (1 ativa por
  sequência/contato; status active|done|stopped). Entra por RPC `sequence_enroll(p_seq, p_tag, p_wa_ids)` ou passo de fluxo
  `sequence_id` (Direct só com wa_id ligado; sequência desligada não inscreve). `sequence-run`: opted_out → para; respondeu
  depois de inscrito + stop_on_reply → para; modelo MARKETING sem opt-in → para; texto fora de 24 h → pula; erro fatal → tenta em 1 h;
  outros erros 3 tentativas. sent_by = `seq:<nome>`. Precisa de modelo aprovado (a SAC Uma Bala ainda não tem).
- Instagram/Messenger usam o MESMO webhook (`whatsapp-webhook`, objetos `instagram` e `page`). Resposta só até 24h após a
  última mensagem do cliente; resposta privada a comentário: 1 por comentário, até 7 dias.
- Coexistência: depois de conectar, chamar a sincronização (`smb_app_state_sync` e `history`) em até 24h.
- Marketing: só envia para `marketing_opt_in = true` por padrão; `opted_out` nunca recebe.
  O webhook marca opt-out por SAIR/PARAR/PARE/STOP/DESCADASTRAR e pelo botão "Parar promoções"; opt-in por palavras de aceite.
- Erros Meta: 131047 = fora da janela de 24h (precisa de modelo); 131049 = limite de marketing por pessoa (não é falha nossa);
  códigos fatais (190, 200, 10, 132000, 132001, 132005, 132007, 132015, 132016, 131031, 368) pausam a campanha.
- Preço de referência marketing Brasil: R$ 0,3217 por entregue (`bot_settings.marketing_price_brl`).
- `bot_settings.human_pause_minutes` = 0 (fase de testes: o bot não pausa quando um humano responde). Bot está desligado (`enabled=false`) até a base de conhecimento ser preenchida.
- `campaign-run` envia em lotes de 120 com 8 simultâneos e se reagenda; o pg_cron `mm-crm-campaigns` roda a cada minuto.

## Situação atual / bloqueios

- O número principal **+55 11 96351-9647** ("Erica Uma Bala", app WhatsApp Business no celular) está na BM **Uma Bala**,
  que está **desativada para a Plataforma do WhatsApp** (Política Comercial). Recurso/caso no suporte da Meta: `40324533747191663`.
  Enquanto não for reativada, a coexistência desse número não funciona. **Não criar números/WABAs/ativos novos na BM Uma Bala.**
- A conta SAC Uma Bala ainda não tem modelos aprovados; o primeiro disparo depende de criar um em Disparos → Modelos.
- Pode ser necessário App Review (acesso avançado a whatsapp_business_messaging/management) para clientes externos.
- Pendente: testes ponta a ponta, base de conhecimento do bot, ligar o bot.

## Regras de segurança para o assistente

- Nunca digitar tokens, senhas, PINs (incluindo o PIN de 2 etapas) ou chaves em campos; a usuária faz isso.
- Nunca commitar segredos (`.env`, tokens, verify token). A chave publicável do Supabase em `src/lib.ts` é pública por design.
- Pedir confirmação antes de enviar mensagens em nome da usuária (WhatsApp, suporte Meta, e-mail), aceitar termos,
  disparar campanhas reais ou fazer ações irreversíveis/destrutivas no banco.
- Commits terminam com as linhas de coautoria que a sessão indicar.

## Próximos passos (anotado em 04/12/2026, antes da viagem da Natalia)

Guia completo do App Review: https://claude.ai/artifact/GJNES1eBCm6SjSm39GhUjL
1. Fazer uma mensagem de teste chegar ao CRM (Instagram/Messenger). Hoje a Meta não faz nenhum POST no webhook (só os GETs de verificação). Assinaturas do app e das Páginas conferidas via API: estão certas.
2. Domínio próprio da MetaMarketing: comprar, verificar no portfólio MetaMarketing (Configurações → Domínios) e, se quiser, apontar o painel para ele.
3. Trocar no app WPUB tudo que usa umabala.com.br / nfm-lab.github.io: URL da política de privacidade, exclusão de dados, termos, Domínios do app, plataforma Site, domínios do JS SDK.
4. Publicar no domínio da MetaMarketing: política de privacidade do MM CRM, página de exclusão de dados e termos de uso.
5. Criar o usuário revisor no painel (Equipe); a senha é criada pela Natalia.
6. Gravar os 3 vídeos (Instagram, Messenger, WhatsApp) e enviar o App Review com as 9 permissões + Human Agent
   + o recurso **Business Asset User Profile Access** (texto: "Used to show the name, username and profile picture of
   customers who message the business's Instagram account, so agents know who they are talking to.").
7. Criar o primeiro modelo de marketing e testar um disparo; preencher a base do bot e ligá-lo.
8. Decidir se a Página "Qual é o Rolê SP" fica conectada ao CRM; apagar a função token-owner-check (diagnóstico desativado).
9. Acompanhar o recurso da BM Uma Bala (caso 40324533747191663) para liberar a coexistência do número da Erica.
10. **Login unificado: código pronto (04/12)** — falta só a Natalia criar a configuração no app WPUB, colar o ID em
    Instagram e Facebook → Contas e clicar em "Conectar Instagram" (para @umabala.oficial e @qualeorolesp). O botão da Página
    não conecta mais Instagram; as contas antigas seguem recebendo até serem reconectadas pelo login unificado.
    Nota original: **IMPORTANTE — migrar o Instagram para o "login unificado" (API do Instagram).** Hoje o CRM usa a "API do Instagram
    com login do Facebook" (conta do Instagram via Página do Facebook, token da Página, `social_accounts.access_token`).
    A Meta marca esse caminho como obsoleto: ainda funciona, mas só o login unificado recebe recursos novos.
    Fazer DEPOIS que o CRM estiver funcionando e o App Review aprovado; antes disso, não configurar a tela
    "Configuração da API com login unificado" no app WPUB (misturar os dois caminhos atrapalha o diagnóstico).
    Preparar nas próximas sessões: estudar a documentação atual da Meta, plano de migração (configuração do
    Login para Empresas com ativos do Instagram, tokens, webhooks, mudanças em `supabase/functions/social` e
    `_shared/social.ts`, tela `src/Social.tsx`), se precisa de novo App Review e como migrar contas já conectadas
    sem perder conversas. Apresentar o plano à Natalia antes de mudar qualquer coisa no app da Meta.

Atualizado em 04/12/2026: `pages_read_engagement` e `instagram_manage_messages` foram adicionadas ao app
("Add required messaging permissions" na API do Instagram com login do Facebook). Falta a Natalia reconectar a
Página Uma Bala no painel (Instagram e Facebook → Conectar com a Meta) e testar uma DM.

Diagnóstico Instagram/Messenger (04/12/2026, madrugada) — DMs de teste da Natalia (admin do app) para @qualeorolesp
NÃO geram nenhum POST no webhook (logs só mostram os GETs de verificação). Já conferido/feito:
- App subscriptions (Graph /app/subscriptions): instagram {messages, comments}, page {feed, message_echoes, messages}, WABA ok, todos ativos.
- Páginas Uma Bala e Qual é o Rolê SP: /{page}/subscribed_apps com messages, message_echoes, messaging_postbacks, feed.
- Contas do Instagram: POST /{ig_user_id}/subscribed_apps?subscribed_fields=messages,comments → success (feito manualmente;
  o botão "Conectar com a Meta" em supabase/functions/social NÃO faz isso ainda → incluir no connect).
- Permissões de mensagens do Instagram adicionadas ao app; "Permitir acesso às mensagens" ligado no Instagram.
- O app aparece no painel da Meta como "configuração da API com login unificado" (ver item 10).
Ainda não testado: mensagem pelo Messenger para a Página Uma Bala (isola Instagram vs app). Hipótese principal: a Meta
só entrega eventos do Instagram ao app publicado após acesso avançado (App Review) ou exige o setup de login unificado.
A configuração de Login para Empresas "WPUB Coexistencia" (config_id 1055425900923382, usada pelo Embedded Signup do
WhatsApp) foi editada pela Natalia com muitas permissões extras; recomendado voltar para só as do WhatsApp antes do App Review.
ATUALIZAÇÃO 04/12 02:59: Messenger FUNCIONA de ponta a ponta — mensagem "testeee" da Natalia para a Página Qual é o Rolê SP
chegou via webhook (POST 200) e virou conversa em social_threads/social_messages com nome do remetente. O bloqueio é só
das DMs do Instagram (nenhum POST). Próximo: investigar Instagram (acesso avançado/App Review ou login unificado).
ATUALIZAÇÃO 04/12 03:05: botão "Teste" do campo messages (aba login unificado → Configurar webhooks) chegou ao webhook com
sucesso, então o objeto instagram entrega. @qualeorolesp e @umabala.oficial adicionadas como "Testador do Instagram"
(Funções do app) — status Pendente até cada conta aceitar em instagram.com → Configurações → Apps e sites → Convites de
testador. Depois de aceitar, testar DM de novo. Ainda não criada a configuração de Login para Empresas do login unificado
(passo 1 da aba), que exige mudar o botão de conexão em src/Social.tsx — fica para o plano do item 10.
RESOLVIDO 04/12 03:14: DM do Instagram chegou ao CRM ("Tes", de @nataliafiorini para @qualeorolesp) e virou conversa.
A causa era a função "Testador do Instagram": até o App Review, cada conta do Instagram conectada precisa ser adicionada
em Funções do app → Testador do Instagram e aceitar em instagram.com → Configurações → Apps e sites → Convites do testador.
Instagram, Messenger e WhatsApp funcionando de ponta a ponta. Próximo: gravar os vídeos e seguir o guia do App Review.
04/12 03:40: criada no app WPUB a configuração de Login para Empresas "Instagram login unificado", config_id
1852841352534192 (token de usuário do sistema, nunca expira; ativo: Contas do Instagram; permissões: instagram_basic,
instagram_manage_messages, instagram_manage_comments — anúncios e content_publish removidos do modelo da Meta).
04/12 03:45 — login unificado conectado para @qualeorolesp (social_accounts page_id = ig_user_id 17841450735825787).
@umabala.oficial AINDA NÃO foi conectada pelo login unificado (pendente). Bugs abaixo CORRIGIDOS em 04/12 (perfil com
fallback pela Página + conversations, mesclagem no move, move rodando na conexão via linked_page_id):
- DM nova criou conversa separada (instagram:17841450735825787:<igsid>) porque move_instagram_history não rodou na
  conexão (a linha antiga da Página já estava com ig_user_id null) e, quando a conversa nova já existe, o
  `on conflict do nothing` descarta nome/foto da antiga. Corrigido à mão nesta vez (nome copiado + move rodado: 1 conversa,
  4 mensagens). Fazer o move funcionar na conexão e mesclar nome/username/profile_pic/unread quando já existir.
- ensureThread: com o token do login unificado, GET /{igsid}?fields=name,username,profile_pic falha com
  (#36103) Insufficient permissions → conversas novas ficam sem nome. Investigar o campo/permissão certo para o
  login unificado (ex.: recurso "Business Asset User Profile Access", ou buscar via /{ig}/conversations?fields=participants).

## Para o final do projeto (backlog — não fazer antes do App Review e do CRM estável)
- **Captura de leads com consentimento no site da Uma Bala** (umabala.com.br, atacado B2B com preço só após login):
  pop-up/formulário oferecendo algo em troca do WhatsApp (ex.: "receba a tabela de preços do atacado"), com caixa
  "aceito receber mensagens" → cria/atualiza contato no CRM com marketing_opt_in=true, opt_in_source="site",
  source="site:<página>". Opcional: recuperação de carrinho só para quem consentiu; integração com Lead Ads.
  NÃO usar "identificação de visitantes" nem tentar obter WhatsApp pelo pixel (o pixel não devolve dados pessoais;
  mensagem sem consentimento viola LGPD e a política do WhatsApp Business e derruba a qualidade do número).

ATUALIZAÇÃO 11/12/2026: a BM Uma Bala foi REATIVADA na Plataforma do WhatsApp Business (resposta do suporte da Meta:
conta "compliant", restrição revertida; pode ser preciso reverificar/registrar o número de novo). A Meta também subiu
o limite da BM Uma Bala para 2.000 conversas iniciadas pela empresa em 24h. Qualidade da conta (business-support-home):
contas de mensagens sem problemas. Próximo: conectar o número da Erica (+55 11 96351-9647) em coexistência pela tela
Números → "Conectar app Business", escolhendo o portfólio BM Uma Bala. A sincronização de contatos/histórico precisa
ocorrer em até 24h (o connect_number já dispara). Cuidado com o volume de mensagens repetidas da Erica (foi um dos
prováveis motivos do bloqueio): usar modelos aprovados e respeitar opt-in/opt-out.
11/12/2026 — Coexistência do número da Erica ainda bloqueada mesmo com a BM reativada: Embedded Signup abre a lista de
números (sem a opção "conectar app WhatsApp Business existente") e dá #3441107 "o app desse parceiro ainda não foi
configurado para conectar números do app WhatsApp Business". Conferido: botão usa featureType
whatsapp_business_app_onboarding + sessionInfoVersion 3 + version v4; config 1055425900923382 = variação "Cadastro
incorporado do WhatsApp", permissões só business_management, whatsapp_business_management, whatsapp_business_messaging,
paid_marketing_messages; webhooks de coexistência assinados. Causa provável (doc da Meta, Embedded Signup overview):
não dá para onboardar clientes até o app ter ACESSO AVANÇADO aprovado às permissões; com app publicado, só aparecem
permissões aprovadas. → Destrava com o App Review de whatsapp_business_management/messaging. NÃO verificar o número da
Erica por SMS/ligação nesse fluxo (migraria o número para só API).

18/12/2026 — Removidos (estavam no banco remoto, sobras da migração multiempresas) os índices únicos
wa_contacts_wa_id_tmp (wa_id) e calendar_connections_provider_tmp (provider). Eles impediam o mesmo contato em duas
empresas (a msg do número novo "Loja Uma Bala" +1 555-906-2042, empresa Uma Bala, foi descartada em silêncio porque o
contato já existia na empresa Qual é o Rolê SP) e cada empresa de conectar a própria agenda. Chaves corretas:
(company_id, wa_id) e (company_id, provider). Sugestão: o webhook deveria logar o erro de upsert (hoje é silencioso).

## Backlog — módulo "Anúncios" (depois do App Review de WhatsApp/Instagram)
Cliente conecta a BM pelo Login para Empresas e a agência cria/gerencia campanhas pelo CRM via API de Marketing:
permissões ads_management, ads_read, business_management (+ leads_retrieval, pages_manage_ads para Lead Ads);
precisa de acesso avançado à API de Marketing (App Review próprio). Integrar com o funil: lead de anúncio de clique
para WhatsApp e Lead Ads entrando como contato, custo por lead e venda por anúncio. Até lá, usar acesso de parceiro
na BM do cliente (Configurações → Parceiros).
