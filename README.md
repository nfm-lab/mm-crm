# MM CRM — CRM de WhatsApp da MetaMarketing

Conversas em tempo real, CRM (funil + ficha), chatbot com IA treinável e disparos pagos pela API oficial do WhatsApp.

- Painel (React + Vite): `src/`, publicado no GitHub Pages: https://nfm-lab.github.io/mm-crm/
- Back-end (Supabase): `supabase/functions` (Edge Functions) e `supabase/migrations` (banco).
- Nenhum segredo fica neste repositório; a chave em `src/lib.ts` é a chave pública do Supabase, protegida por RLS.
- Contexto completo do projeto, IDs e regras: veja `CLAUDE.md`.

```bash
npm install
npm run dev     # painel local
npm run build   # gera dist/
```
