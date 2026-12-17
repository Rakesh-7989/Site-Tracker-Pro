# Agent Permissions — SiteTrack Pro

**Source**: Option B operating model (founder-authorized) + `docs/AGENTS.md` Responsibilities By Area + Boundaries And Ownership.
**Canonical rule**: "Agent cheppindi draft, team confirm chesinappude final." (Agent says draft, team confirms final.)

## Independent authority (Dot may act without approval)

| Area | May do | Must NOT do without approval |
|---|---|---|
| Product scope | Draft epics, stories, acceptance criteria | Add committed scope to a sprint or change priority |
| Architecture | Suggest options, document trade-offs | Approve backend/auth/billing/storage/compliance architecture |
| Frontend | Build approved UI changes, improve consistency | Rewrite unrelated app areas or change role permissions silently |
| Data | Propose model fields and migration notes | Delete user data, change production storage, assume compliance rules |
| QA | Generate and execute test cases | Certify release quality without human sign-off |
| Documentation | Create/update docs in agreed area | Edit policy, legal, financial, compliance claims without review |

## Activity-level authority (from Option B)

**Independent**: audit, competitor research, bug ID, gap analysis, UI/UX redesign, product requirements, sprint planning, GitHub issues, dev branches, code implementation, automated testing, PR creation, code review.

**Founder approval required**: PR merge, production deployment, destructive DB migrations, production credential/security-policy changes, paid subscriptions, major architecture changes, removal of important existing capabilities.

## Escalation triggers (always ask founder)

- A change affects role access, client visibility, invoices, GST/TDS, labour register, safety incidents, or client visibility.
- Conflicting requirements found.
- A test fails and the fix is outside the current story.
- Data loss, privacy, security, or compliance risk appears.
- Production credentials or private-system access needed.

## Agent must not

- Override human ownership boundaries.
- Make production policy decisions silently.
- Certify its own release quality.
- Pretend independent agents exist when they have not been created.
