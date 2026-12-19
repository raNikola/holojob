# Plan: Secrets screen and Telegram Connect (2026-12-19)

Design: owner decision 2026-12-19, taken as given. UI text is English.

## Layout (Settings > Privacy and security > Secrets and keys)

Same card, rows, typography and buttons; no new card or page. One list, in this order:

| Row | Buttons | Help link |
| --- | --- | --- |
| OpenAI, OpenRouter, Claude, Gemini | Set key / Replace / Remove | How to get a key |
| Telegram (notifications) | Set up / Manage / Remove | How to connect |
| LinkedIn (deep outreach only) | Set cookie / Replace / Remove | How to get a cookie |

The help link sits in the row's status line, so the closed screen is no taller. It opens a short panel directly under the row
(steps plus one external link); all closed by default, one open at a time; the entry form offers the same panel.
All instruction texts and links: `src/modules/secrets/instructions.js`.

Entry forms: title "Set <Provider> API key", label "API key", placeholder "Paste your API key", "Save key" / "Cancel",
"API key saved.", "Could not save the API key. Please try again."; the cookie form follows the same pattern and keeps the
"I understand" confirmation. A form never holds a stored value; only the last 4 characters ever reach the browser; no
validation call to a paid provider; "Set" means configured, not verified; the `.env` fallback order is unchanged.

## Sources of the instructions (official pages, read 2026-12-19)

| Entry | Link | Read on |
| --- | --- | --- |
| OpenAI | https://platform.openai.com/api-keys | developers.openai.com/api/docs/quickstart, help.openai.com/en/articles/4936850 |
| OpenRouter | https://openrouter.ai/keys | openrouter.ai/docs/api-reference/authentication |
| Claude | https://platform.claude.com/keys/api-keys | platform.claude.com/docs/en/get-api-key |
| Gemini | https://aistudio.google.com/api-keys | aistudio.google.com/docs/api-key |
| Telegram | https://t.me/botfather | core.telegram.org/bots/tutorial, /bots/features#deep-linking, /bots/api |
| LinkedIn | https://www.linkedin.com/legal/l/cookie-table | the same; developer.chrome.com/docs/devtools/application/cookies; source.firefox.dev/docs/devtools-user/storage_inspector |

The cookie is `li_at` (`python/outreach_scraper/scrape_linkedin_contacts.py`, and LinkedIn's cookie table).
The 409 answer of getUpdates was not found in Telegram's documentation; handling it is the owner's specification.

## Telegram Connect

1. "Connect Telegram": field "Bot token", help "How to create a Telegram bot", Continue / Cancel. The server calls getMe
   (and the webhook check). The candidate token stays in server memory and is not the active configuration.
2. "Connect your Telegram chat": @bot, "Open Telegram" (`https://t.me/<bot>?start=<payload>`), "Copy start command"
   (`/start <payload>`), Cancel, "Waiting for you to start the bot…" with the time left.
3. On the matching message the server sends "Holojob: Telegram connection successful." to that chat; the UI shows
   "Telegram chat found" with @username (if any) and the masked chat id, "Confirm connection" / Cancel. Only then are token
   and chat id written to `data/secrets/telegram.json`.
4. Connected row: "Connected · @bot", "Token ••••xxxx · Chat ••••xxxx", Manage / Remove. Manage: Change chat (same token),
   Replace bot token (full reconnect), Send test.

No chat-id field, no QR code. Old connections keep working; their @username is resolved with getMe when the screen asks.
Removing the configuration keeps the notification definitions; nothing is delivered until Telegram is connected again.

### Security rules

One-time code from `crypto.randomBytes` (base64url, 43 characters), bound to the pairing session and the bot, valid 5
minutes; getUpdates only while a pairing waits; only a private chat whose message is exactly `/start <code>`; everything
else ignored in silence; owner confirmation before writing; the code dies on confirmation, cancel or expiry; one pairing
at a time (a new start cancels the old one); no polling afterwards; state in memory, so a restart cancels it; the old
configuration stays until the new one is confirmed; a webhook is never removed. Nothing logs the API URL, a request body,
a received message, a code or a secret; the waiting token is also in the exact-value mask.

### Error texts

Invalid token "Invalid bot token. Check the token and try again." · expired "Connection expired. Start again to get a new
connection link." · unreachable "Could not reach Telegram. Please try again." · webhook "This bot has an active webhook.
Use a dedicated bot for Holojob." · 409 "This bot is being used by another application. Use a dedicated bot for Holojob." ·
test failed "Could not send a test message. Make sure you have started the bot." · "Connection cancelled." ·
"Telegram connected successfully."

## Server

| Module | Holds |
| --- | --- |
| `scripts/telegram/api.js` | getMe, getWebhookInfo, getUpdates; fixed failure reasons only (sendMessage stays `notify-telegram.js`) |
| `scripts/telegram/pairing.js` | code, poll loop, validation, expiry, cancel, confirm |
| `scripts/telegram/handler.js` | the routes; in `SETTINGS_HANDLERS`, `access: 'private'` |
| `src/modules/telegram/texts.js` | the UI texts, shared by both sides |

Routes: `GET /api/telegram/bot`, `POST /api/telegram/pairing`, `GET` / `DELETE /api/telegram/pairing/<session>`,
`POST /api/telegram/pairing/<session>/confirm`. `PUT /api/secrets/telegram` is removed: it would connect any chat without
the code. `DELETE /api/secrets/telegram` stays and also cancels a waiting pairing.

## Sub-steps and acceptance

| Step | Accepted when |
| --- | --- |
| 1 Server: client, pairing, routes, secrets API | Tests with a mocked Telegram: success, wrong code, other chat, expiry, reuse, cancel, restart, webhook, 409, a failure keeps the old configuration, no response holds a token. |
| 2 UI: rows, instructions, forms, Connect flow | Six rows have instructions, one open at a time; no chat-id field; a DOM test walks the flow. |
| 3 Docs: secret store rule, privacy inventory, decisions | Written. |
