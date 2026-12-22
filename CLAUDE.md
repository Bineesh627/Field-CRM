# Core Field CRM

## Project
Multi-tenant Field Service Management SaaS.

## Stack
- Backend: NestJS + TypeScript
- Frontend: React + Vite
- Database: PostgreSQL
- Queue: Redis + BullMQ
- Storage: S3-compatible
- Field App: Offline-first PWA

## Architecture
Read docs/CORE_FIELD_ARCHITECTURE.md.

Follow the architecture strictly.
Do not introduce microservices.

## Development Rules
1. Implement one module at a time.
2. Never rewrite working modules unnecessarily.
3. Follow existing database migrations.
4. Use DTO validation and RBAC.
5. Enforce tenant isolation.
6. Write tests for every module.
7. Never use mock data in production code.
8. Do not modify unrelated files.
9. Run relevant tests before completing a task.
10. Update docs/PROGRESS.md after each task.

## Workflow
- Inspect only relevant files.
- Prepare a short implementation plan.
- Implement the approved task.
- Run tests.
- Report changed files and remaining issues.