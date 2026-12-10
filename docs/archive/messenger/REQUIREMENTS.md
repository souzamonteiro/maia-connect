# Requirements and UX
| ID | Requirement | Acceptance |
|---|---|---|
| F01 | Login and directory | active user accesses only their tenant |
| F02 | Direct messages | persistence before ACK and paginated history |
| F03 | Private groups and departments | only authorized members access |
| F04 | Offline | recipient receives history even after sender disconnects |
| F05 | Presence and receipts | distinguish pending, persisted, delivered, read, and failed |
| F06 | Files | download only after clean scan and authorization |
| F07 | Administration | create/deactivate user and revoke sessions/WS |
| F08 | Search | text search in authorized history, zero leak |
| F09 | Notifications | badge and alerts in open app; optional external push |
| F10 | LAN | full operation of F01–F09 without WAN, except external push |
| F11 | Accessibility | keyboard, contrast, focus, and labels |
| F12 | Retention | purge per policy, including orphaned files |

## Layout
Sidebar: conversations, groups, departments, contacts, search. Center area: history, delivery states, attachments, composer. Optional right panel: members and files. Separate admin view. Responsive interface, light/dark theme. PWA caches only static assets by default, not sensitive conversations. No internet does not mean no connection to LAN server; unsent messages must appear as pending or failed. Closed-app notifications on LAN depend on desktop client or specific infrastructure; do not promise offline Web Push.

## Out of MVP
WhatsApp, ERP, calls, AI, federation, E2EE, screen sharing, collaborative editing, and native clients. Evaluate Tauri client after pilot.
