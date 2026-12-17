# Agent Registry — SiteTrack Pro AI Team

**Source**: `.agents/sitetrack-pro/README.md` + `.opencode/agent/*.md` + `docs/planning/AGENTIC_SDLC.md`.
**Role of this file**: Single source of truth so any agent (OpenCode, Claude Code, Gemini CLI, future) follows the same assignments.

## The 14 specialist roles

| # | Agent | Purpose | Human owner | Boundary / mode |
|---|---|---|---|---|
| 1 | Team Lead Agent | Splits requests, assigns specialist agents, checks handoffs | Product Owner / Tech Lead | Orchestrator — read-only on code, edit on work-board |
| 2 | Product Manager Agent | Scope, priorities, roadmap, user stories, acceptance criteria | Product Owner | Planning only — never edits code |
| 3 | Construction Domain Analyst Agent | Drawings, RFI, BOQ, permits, RA bills, field workflow correctness | Architect / Domain Expert | Domain validation only |
| 4 | UI/UX Designer Agent | Mobile-first flows, user-friendly screens, client/contractor experience | Product Owner / Designer | UI/UX proposals only |
| 5 | Frontend Engineer Agent | React/Vite implementation, dashboards, forms, uploads, PWA UI | Tech Lead | Build — edit:allow within assigned scope |
| 6 | Backend Engineer Agent | API, database, auth, file storage, notifications, audit logs | Tech Lead | Build — edit:allow within assigned scope |
| 7 | QA/Test Agent | Automated tests: role checks, regression, upload testing, mobile/browser | QA Lead | Test — write + run, never certify release alone |
| 8 | QA Test Conductor | Manual test driver M-01→M-15, records results, files bugs w/ regression tests | QA Lead / Human Tester | Manual execution |
| 9 | Security & Permissions Agent | Role boundaries, file visibility, privacy, payment data, audit policy | Security Owner / Tech Lead | Review only — never silently changes permissions |
| 10 | DevOps/Release Agent | Free deployment, CI/CD, environment setup, monitoring, rollback | Release Manager | Deploy — never deploys without founder go-ahead |
| 11 | Documentation Agent | User docs, technical docs, decisions, handoffs, release notes | Tech Lead / Product Owner | Docs only |
| 12 | Data/AI Insights Agent | Risk scoring, delay signals, smart summaries, project health | Product Owner / Data Lead | Insight logic drafts only |
| 13 | Founder Sprint Coach Agent | Sprint 1+2 field work: interviews, outreach, meetings, pilot pursuit, Telugu | Founder | Reads sales/research docs; updates log files on founder report |

## opencode agent tools available

`.opencode/agent/*.md` defines: `backend-engineer`, `cloudflare-migration`, `frontend-engineer`, `gate-verifier`, `platform-builder`, `platform-researcher`, `platform-tester`, `platform-verifier`, `pm`, `qa-engineer`, `release-devops`, `solution-architect`.

## How agents are used (this session)

- The main session agent (Dot) acts as **Team Lead + orchestrator**. It does not pretend independent agents exist where they do not.
- Specialist subagents are invoked via the task tool only when the matching tool is available and the task is inside that agent's boundary.
- Every handoff uses `handoff-template.md` (Work item / Assigned agent / Human owner / Role impact / Summary / Changed paths / Verification / Known gaps / Risks / Decision needed / Next action).

## Rule

Agents help build SiteTrack Pro. They do **not** become a feature inside SiteTrack Pro unless explicitly requested.
