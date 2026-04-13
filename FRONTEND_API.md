# Integração do frontend (Next) com a API no Render

## URL base

No app Next, configure a URL pública do backend (sem barra final):

```env
NEXT_PUBLIC_API_URL=https://sharezin-render.onrender.com
```

(Substitua pelo domínio do seu serviço Render se for outro.)

Todas as rotas REST usam o prefixo `/api` neste repositório, alinhado ao padrão `app/api` do Next:

- Autenticação: `POST ${NEXT_PUBLIC_API_URL}/api/auth/login`, `/api/auth/register`, `GET /api/auth/me`, `POST /api/auth/change-password`
- Recibos: `GET /api/receipts`, `GET /api/receipts/dashboard-stats`, `GET /api/receipts/:id`, etc.
- Notificações: `GET|POST|PUT|DELETE ${NEXT_PUBLIC_API_URL}/api/notifications/...`
- Planos: `GET /api/plans`
- Assinaturas: `GET|POST|PUT /api/subscriptions`, `POST /api/subscriptions/cancel`
- Participantes: `GET /api/participants/:id/user-id`

## CORS

O backend deve ter `CORS_ORIGIN` com a origem do front (ex.: `https://seu-app.vercel.app`). Ver [DEPLOY.md](DEPLOY.md).

## JWT

O servidor emite tokens com `id`, `userId` (mesmo valor) e `email`. Envie:

```http
Authorization: Bearer <token>
```

## Realtime (WebSocket)

Ver [FRONTEND_REALTIME.md](FRONTEND_REALTIME.md).

## Checklist de paridade

Após apontar o front para o Render, validar: login, me, listagem de recibos, dashboard-stats, notificações e assinatura (conforme telas usadas).
