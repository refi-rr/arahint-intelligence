# OpenDeck Host-Server Architecture & Governance Guide

OpenDeck runs directly on a Linux or macOS host server via Node.js, Express, and native Python 3 without requiring Docker containers. The Express backend serves OpenWebUI-compatible REST endpoints, SSE streaming chat completions, SQLite persistence via node:sqlite, and the compiled React PWA frontend on port 3000.

## Admin-Controlled Model Access & Profile Mapping
Only host administrators can configure per-user model ACLs, create custom Model Profiles, bind Knowledge Collections and Python/Webhook Tools to models, register tenants, and generate user API keys. Non-admin users only see models explicitly assigned to them or published as public profiles.

## OpenWebUI Python Tools
Administrators can author Python `class Tools:` scripts directly in the Tools console. Method signatures and docstrings are parsed into JSON Schema parameters and executed natively on the host server inside an isolated Python 3 process with stripped environment variables and timeout enforcement.

## Admin Tenant Registration & OpenAPI 3.1 Spec
The full OpenAPI 3.1 specification is published at GET /api/openapi.json. Administrators can programmatically register tenants (POST /api/v1/admin/tenants), provision users with per-user model ACLs (POST /api/v1/admin/users), and generate scoped user API keys (POST /api/v1/admin/users/:id/api-key).