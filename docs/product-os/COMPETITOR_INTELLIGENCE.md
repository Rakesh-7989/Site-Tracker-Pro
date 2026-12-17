# Competitor Intelligence — SiteTrack Pro 2.0

**Source**: `docs/research/02_CHATGPT_SITETRACK_OVERVIEW.md` (competitor study, blueprint, RBAC V2, Principal SDE review), `docs/research/VERIFIED_GAPS_MATRIX.md`, founder Option B product vision.
**Owner**: Product Manager Agent (maintains) / Product Owner (approves use).
**Rule**: Study publicly available workflows and product patterns; use original implementations. Do NOT copy proprietary source code or bypass access controls.
**Status**: Baseline captured 2026-09-18.

## Competitors studied

| Competitor | Focus | Relevance to SiteTrack |
|---|---|---|
| Procore | Construction management (drawings, RFI, BOQ, field) | Reference for drawings register, RFI, BOQ, field workflows |
| Autodesk Construction Cloud (ACC) | BIM + design coordination | Reference for drawing versions, diff overlay, 3D (future) |
| Buildertrend | SMB residential construction | Reference for CRM, scheduling, client portal |
| Zoho | Business apps suite (CRM, Books, Projects) | Reference for org model, modules, multi-tenant SaaS; founder's Zoho-for-Startups input |
| RDash | Construction dashboard | Reference for dashboards, KPI strips |

## Capability gap matrix (verified)

| Capability | SiteTrack | Procore | ACC | Buildertrend | Zoho | Gap? |
|---|---|---|---|---|---|---|
| Multi-tenant orgs + RLS | ✅ | ✅ | ✅ | ✅ | ✅ | No |
| Role-based access (22 roles) | ✅ | ✅ | ✅ | ✅ | ✅ | No |
| CRM sales pipeline (leads→agreements) | ✅ (Phase A) | ✅ | ✅ | ✅ | ✅ | No |
| Client portal (payments, milestones, drawings) | ✅ (B2) | ⬜ | ⬜ | ✅ | ⬜ | Differentiator |
| Drawings register + version diff | ✅ (B1/B5) | ✅ | ✅ | ⬜ | ⬜ | No |
| Figma-style drawing comments (x/y pins) | ✅ (B1) | ⬜ | ⬜ | ⬜ | ⬜ | **Killer feature** |
| Share links + approval + final lock + digital signature | ✅ (B1) | ⬜ | ⬜ | ⬜ | ⬜ | **Killer feature** |
| India compliance (GST/TDS, RERA, EPF/ESI) | ✅ (C1-C3, G3) | ⬜ | ⬜ | ⬜ | ⬜ | **Differentiator (India)** |
| Per-industry module toggles | ✅ (module system) | ⬜ | ⬜ | ⬜ | ✅ | No |
| Offline-first field DPR (IndexedDB queue) | ✅ (Sprint 2) | ⬜ | ⬜ | ⬜ | ⬜ | Differentiator |
| Superadmin platform panel | ✅ (Track A) | ✅ | ✅ | ✅ | ✅ | No |
| White-label branding | ✅ (org branding) | ⬜ | ⬜ | ⬜ | ⬜ | Partial |
| White-label subdomains | Code complete, DNS blocked | ⬜ | ⬜ | ⬜ | ⬜ | Blocked (DNS) |
| Mobile `.aab` | PWA + Capacitor shell; `.aab` pending | ✅ | ✅ | ✅ | ⬜ | Pending |
| AI features (floor-plan, change detection, voice) | ⬜ | ⬜ | ⬜ | ⬜ | ⬜ | Deferred (needs keys) |

## Differentiators SiteTrack should emphasize

1. **Client Approval & Revision System** — Figma-style x/y comment pins on drawings + share links with password/OTP/expiry + approve/reject + final lock + digital signature. Not matched by Procore/ACC/Buildertrend/Zoho in this combination.
2. **India-ready compliance** — GST/TDS percentage math, RERA per-state submission (KA/MH/TG), EPF/ESI, labour register, attendance/shift roster. Strong differentiator for Indian market.
3. **Offline-first field DPR** — Voice + geotag photo + IndexedDB offline queue, syncs when back online.
4. **Per-industry module surface** — Construction / Architecture / Interior / Consultancy toggles + templates at onboarding.

## Where SiteTrack trails

| Area | Gap | Blocker |
|---|---|---|
| Real WhatsApp/Twilio/push delivery | B4 partial (email LIVE only) | No provider secrets |
| Mobile `.aab` on Play Store | PWA shell only | Needs Android Studio + founder Play Console |
| White-label subdomains live | Code complete, DNS not set | Founder adds wildcard CNAME |
| AI features | Not built | Needs AI provider keys |
| Native DWG/SKP preview | DXF-only preview shipped | DWG converter / SKP parsing |

## How intelligence is used

- Product Manager Agent references this when shaping roadmap and gap-analysis stories.
- UX/UI Designer Agent references workflow patterns (not source code).
- All competitive claims are based on public product documentation; no proprietary source accessed.
