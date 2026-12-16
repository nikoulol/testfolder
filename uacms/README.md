# UACMS: User Activity & Connectivity Monitoring (revised)

Employees sign in with their @flipside.ai Google account. The system collects
no passwords, access keys or PINs.

## Files

| File | Where it goes in Apps Script |
|---|---|
| `Code.gs` | Script file named `Code` |
| `Index.html` | HTML file named `Index` (exactly) |

## Setup (on a computer)

1. The spreadsheet and its script must be owned by a **@flipside.ai** account.
2. Open the spreadsheet → **Extensions → Apps Script**.
3. Replace the contents of `Code.gs` and `Index.html` with these files and save.
4. Choose **setupMonitoring** in the function dropdown → **Run** → approve the permissions.
   It creates or upgrades the sheets, deletes the old `Access Key Hash`, `Password`
   and `Last Active` columns, removes the old admin PIN, makes the account that
   runs it the first admin, and installs a daily job that deletes history older
   than 90 days.
5. **Users** sheet: one row per employee: email, name, `TRUE`.
6. **Deploy → New deployment → Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone within flipside.ai**, or **Anyone with Google account**
     if that option isn't offered (the code still refuses non-@flipside.ai accounts).
7. To update later without changing the URL: **Deploy → Manage deployments →
   pencil icon → Version: New version → Deploy**.

## Admins

- Dashboard access: **Project Settings (gear) → Script Properties → `ADMIN_EMAILS`**,
  comma-separated. Takes effect immediately.
- Anyone the spreadsheet is shared with can also read all records, and editors can
  change the script. Keep the sharing list small.

## Statuses

| Status | Meaning |
|---|---|
| ONLINE | The page is open and sending a signal every 30 seconds |
| ON BREAK | The user clicked Start break; no signals until End break |
| DISCONNECTED | No signal for more than 3 minutes; cause unknown (network, sleep, page closed or power) |
| SIGNED OUT | The user clicked End session |
| NOT STARTED | Registered but never started a session |

## Tests

1. Start session → ONLINE on the page and dashboard.
2. Start break → ON BREAK; End break → ONLINE, and the log shows the break length.
3. Airplane mode for 4+ minutes, then reconnect → one row in Outage History, RECONNECTED in Activity Logs.
4. End session → SIGNED OUT, no disconnection recorded.
5. **A colleague (not the script owner) opens the URL.** If they get "Open this page while
   signed in to your @flipside.ai Google account", Google isn't passing their identity
   to the script, and sign-in needs to change (e.g. emailed sign-in links).
6. A personal Gmail account is refused.

## Known limits

- "Sorry, unable to open the file" means the browser has several Google accounts signed
  in. Use a browser profile or incognito window with only the @flipside.ai account,
  or add `u/1/` after `/macros/` in the URL.
- Phones pause the page when the screen locks, so expect false disconnections.
  Treat it as laptop/desktop only.
- Pasting code in the mobile Apps Script editor can add stray characters; use a computer.

## DPO checklist before rollout

- [ ] Old deployment archived (Deploy → Manage deployments → Archive) so the old URL stops working
- [ ] `Password` and `Access Key Hash` columns removed from the original spreadsheet (and version history considered)
- [ ] Staff who sent keys by DM told to change reused passwords; DMs deleted
- [ ] Purpose recorded: login/logout, breaks, unexpected disconnections; no idle or activity tracking
- [ ] DPIA, lawful basis and staff privacy notice completed
- [ ] Retention period confirmed (`RETENTION_DAYS` in `Code.gs`, default 90)
- [ ] Admin list (`ADMIN_EMAILS` + spreadsheet sharing) recorded
- [ ] Test copies with real employee data deleted
