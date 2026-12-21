# GateBay design pathway (v2)

Stitch is the only visual engine. Rules live in `design-direction-v2.md` and the Stitch design system "GateBay Signal v2" (asset 8036232631510180365). Method for every screen: audit with the unslop signs list, write a one-line direction, edit or generate in Stitch, download, check, fix, then record the ID in `screen-index.md`.

## Shared rules
- Plates: realistic Indian plate (white, black mono characters, blue IND strip) ONLY where the plate is the hero (guard decision screens, visitor pass page). In tables and lists: plain mono text, one line, no box, no IND.
- One accent (deep blue) for actions. Green, amber, red only for ALLOWED, ASK, DENIED and request status. Status = dot + text.
- Flat, hairline dividers, one card level, 4px radius, no shadows or gradients.
- Tables get fixed column widths and a single-line detail column; every action button must be fully visible. Check this on every table screen before accepting.
- Demo strip identical on every screen.
- One rich element per screen: guard = the decision block; manager = bay ticks; company dashboard = open requests; public approval = the plate and the question.

## Order of work
1. Foundation (done): design system v2, direction doc.
2. Proof screens: Guard ALLOWED v2 (done), Company dashboard v2 (done), Manager overview v3 (done, final fix pending sidebar height and one overhanging button).
3. Guard phone flow: Scan Home, Confirm plate, ALLOWED (done), FLAGGED, ASK, Waiting, APPROVED, DECLINED, DENIED, Turn-away, Inside, Requests tab, Log, Pass check, Offline. Rule: same header row and demo strip on all.
4. Public approval page + result states + visitor pass page (single-column, one decision, large buttons).
5. Company console: Dashboard (done), Vehicles, Visitor passes, Requests, Team, Notifications.
6. Manager console: Overview (done), Gate log, Requests, Companies, Settings, Devices and audit.
7. Platform admin and Demo tools.
8. Sign-in and landing.
9. Tablet guard (two-pane) and responsive pass for console screens (mobile 390).
10. Prototype: rebuild one clean click-through in Stitch's prototype editor in flow order (flows.md), then verify it plays.
11. Export review images (max 5 to 6 for Reddit) and update screen-index.md.

## References
- Mobbin: free tier blurs screens and the MCP needs a paid plan ("Mobbin MCP requires a paid plan"). Not used. Revisit only if the user upgrades.
- 21st.dev (searched via the 21st MCP, 2026-12-21). Patterns taken, not styles:
  - KPI rows: plain figure, label, delta "vs yesterday", no icon tiles (Stat Card, KPI Tile, "Figures with deltas" strip).
  - Approval inbox: Pending / Approved / Rejected tabs with counts, one row per request, small Approve and Deny at row end, keyboard hints (A approve, D deny) (Approval Inbox, Access Request Inbox, Approval Queue).
  - Risk labelling on a decision: quiet text label, red only for the highest risk (Approval Card).
  - Admin dashboard: one dominant data block, secondary lists below as hairline tables (Fathom, Supabase dashboard sections).
- Public product pages for patterns: envoy.com (visitor approvals), mygate.com (pre-approvals), brivo.com and verkada.com (plate recognition), Linear and Stripe dashboards (dense, quiet tables).
