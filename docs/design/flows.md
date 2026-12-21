# Prototype flows (screen-to-screen links)

Numbers refer to [screen-index.md](screen-index.md). In Stitch, the Prototype editor (play button on the canvas toolbar) holds the click-through. Stitch's AI connected the screens when they were added; each 'Add existing screen' action created its own Prototype entry, so the list under the play button has several entries. The largest one (31 screens) is the full set. Refine links in Edit mode using the hotspots below.

## Flow A. Gate lookup, three outcomes (the main demo)
1.1 Sign-in (Guard tab) -> 2.1 Scan Home
2.1 "Check plate" -> 2.2 Confirm Plate -> branch on decision:
- Registered, under limit -> 2.3 ALLOWED -> "Let in" -> 2.1 Scan Home
- Over limit, flagged -> 2.4 ALLOWED BUT FLAGGED -> "Let in" -> 2.1
- Unknown plate -> 2.5 ASK -> "Ask company" -> 2.6 Waiting
  - company approves -> 2.7 APPROVED -> "Let in" -> 2.1
  - company declines -> 2.8 DECLINED -> "Turn away" -> 2.11 reason picker -> 2.1
  - no answer 5 min / 30 min / withdrawn -> 2.9 End States -> "Turn away" -> 2.11, or "Ask again" -> 2.6
- Blocklisted -> 2.10 DENIED -> "Turn away" -> 2.11 -> 2.1

## Flow B. Company approves from the link
2.6 Waiting (sends message) -> Demo outbox -> 4.1 Public Approval Page
4.1 "Approve" / "Decline" -> confirm sheet -> 4.2 result states (done / already answered / expired)

## Flow C. Visitor pass
5.3 Visitor passes "Create and send" -> 4.3 Visitor Pass Page (visitor) -> 3.4 Visitor Pass Check (guard scans) -> 2.3-style ALLOWED

## Flow D. Guard tabs (bottom bar)
Scan 2.1 <-> Inside 3.1 <-> Requests 3.2 <-> Log 3.3. 3.2 "Let in" on an approved row -> 2.7. 3.5 Offline appears when the network drops.

## Flow E. Company admin
1.1 Office sign-in -> 5.1 Dashboard -> rail: 5.2 Vehicles (Import CSV opens the dry-run drawer), 5.3 Visitor passes, 5.4 Requests inbox. 5.1 "Approve" -> 5.4.

## Flow F. Building manager
1.1 -> 6.1 Overview -> rail: 6.2 Gate log, 6.3 Requests and escalations, 6.4 Settings, 6.5 Devices and audit.

## Flow G. Demo entry
1.2 Landing "Start the demo" -> role switcher -> Guard 2.1 / Company 5.1 / Manager 6.1. Demo tools (outbox, tour, expired sandbox) reachable from every demo screen.
