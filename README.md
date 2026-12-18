# Cloud Kitchen Platform

A React + TypeScript starter for a multi-kitchen ordering platform.

## Modules
- Customer storefront: browse kitchens, menus, cart, checkout and order status.
- Kitchen operations: incoming orders, accept/reject, update preparation status.
- Platform admin: overview of kitchens, orders and users (starter UI).
- API: Express + TypeScript, JWT authentication, role-based authorization, Prisma/PostgreSQL, Socket.IO events.

## Run locally
Requirements: Node.js 20+ and PostgreSQL 15+.

1. Copy `backend/.env.example` to `backend/.env`, then set `DATABASE_URL` and a long random `JWT_SECRET`.
2. Run `npm install`.
3. Run `npm run db:generate -w backend`.
4. Run `npm run db:migrate -w backend`.
5. Run `npm run dev`.
Frontend: http://localhost:5173 | API: http://localhost:4000

The storefront includes demo data for preview. The API is a starter, not a production-ready marketplace.
Before launch, integrate a payment provider and delivery workflow, add email/phone verification, image storage, audit logging, rate limiting, automated tests, monitoring and backups. Review all permissions and legal requirements.
