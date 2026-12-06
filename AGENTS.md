# AGENTS.md

## Production evidence

`src/app.module.ts` does not wire NestJS Observe. Do not assume Observe traces,
credentials, dashboard data or an MCP integration exist. Source tests cannot
establish production behavior. Use explicitly authorized deployment evidence for
production investigations; do not connect to production or change its data as
part of source-only remediation.
