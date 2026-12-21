# GateBay screen index (review order)

Stitch project: https://stitch.withgoogle.com/projects/12472580269762583994
Design system: GateBay Signal. Stitch cannot rename or reorder screens, so use this index. Review in this order.

## 1. Entry and auth
1.1 GateBay Sign-in (Mobile) : f3ff6617617642dfaded128a65c9dda3
1.2 Demo landing (desktop) : be49a6b0d63947c784a5de3af468db7f

## 2. Guard phone: the gate flow
2.1 Guard Scan Home : b10a28ec09b3457d81ca130fd2284e07
2.2 Confirm Plate : 3aa4412cf8c24731a372952670c13526
2.3 Result ALLOWED : 50054722916444239ca19436b2f5a4b1
2.4 Result ALLOWED BUT FLAGGED : 60d7d728c564454285d19688d035d566
2.5 Result ASK : dd41e78956e74e548affb3233c89cd21
2.6 Waiting for Approval : 7e09bdb8bde94650977247abbd4c1977
2.7 Approval Answered APPROVED : db2e52900a1e45ee93d7f54a423f4aa0
2.8 Approval Answered DECLINED : 30a93f5acfc84b24b922ddea0fc75c74
2.9 Approval End States (escalated, expired, withdrawn) : c9fc0794c53747859750bebb4ee3f8d0
2.10 Result DENIED : 9ab6ecf17cc84b2ea97d5ad8e86767a0
2.11 Turn-away reason picker : 3f409b48ce7d4734b51a058d1cf211ec

## 3. Guard phone: tabs and special states
3.1 Inside tab : 01450b1891a149fa8ddd73b5a06b47d8
3.2 Requests tab : 7d6dfd60ce3b4ee5bd4155c2575e21c0
3.3 Log tab : 40b868c4891d4ee1aff2d3dd3b9fb463
3.4 Visitor Pass Check : 53c4af05612c41328009758a9556975c
3.5 Offline state : f37d006d4f4743a58697694aff354310

## 4. Public pages (no login, mobile)
4.1 Public Approval Page : f8885e61d9354d7698d192789ede7fb7
4.2 Approval result states : de7bf8a6e51c423c9b95f2a2c83e3cb6
4.3 Visitor Pass Page : 0440b24aca9949efaaa3622a79449a88

## 5. Company admin (desktop)
5.1 Dashboard : e838322fb27949cb8f7efc8500cd646b (fixed: table no longer clips; replaces 1259a111...)
5.2 Vehicles and CSV dry run : b0e2fb25534340c6a2024a970cc107fd
5.3 Visitor passes : 75eaf20034ef4d5595ceeed8c034f3b8
5.4 Requests inbox : c27a93ea5ca14127a8644830a49aca71 (all 5 statuses; replaces 212f5a99...)

## 6. Building manager (desktop)
6.1 Overview : 1225b5d97c7543189ad04daacf08e822
6.2 Gate log : 95201e9828f1401680b55436278df267
6.3 Requests and escalations : 076fe9e1cc8747a2a0a7156f7a128305
6.4 Settings, companies, users, blocklist : bd56c99f92f14ebd8b2b46a59ab6e7d1
6.5 Devices, audit, notification failures : 915ed6cdca494035b5baa1605f109e78

## 7. Platform admin and demo
7.1 Platform admin console, buildings and demo controls : ca417528dc804832b58c2eda9c9c8bf5
7.2 Demo tools (outbox viewer, tour, sandbox) : 6aa05d8124c044c58039e3e7e77f9a8c

## 8. Responsive and prototype flows
8.1 Guard tablet, scan and ALLOWED : 3d00cf20bcbb4420a1cb0d019318e54f
Flow map in flows.md. Prototype entries in Stitch are listed under the play button; the 31-screen one is the full set.

Note: Stitch edits create a new screen next to the old one, so the old Dashboard (1259a111...) and Requests (212f5a99...) remain on the canvas as superseded copies.
