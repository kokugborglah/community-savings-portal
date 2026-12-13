# Security review

**Scope:** all four source files (`Code.gs`, `Index.html`, `Dashboard.gs`, `DashboardView.html`), about 12,000 lines, version 2.9.x. Method: manual line-by-line review of every function reachable from the browser, every place server data is written into the page, and every place user input reaches Google Sheets, Drive or Gmail.

**Reviews:** first pass on 3 December 2026 (SEC-01 to SEC-10, against `Code.gs` and `Index.html`). Second pass on 13 December 2026 added the dashboard component (SEC-11 to SEC-13), re-checked the server and member app for account-state, rate-limit and client-side gaps (SEC-14 to SEC-18), and confirmed each earlier fix in the code. Fixes shipped in versions 2.9.2 to 2.9.4.

**Totals:** 18 findings: 3 Critical, 7 High, 6 Medium, 2 Low. 17 fixed in code; SEC-10 is partly fixed, with two operational items left.

**Severity:** Critical = unauthenticated access to member data or money records. High = an attacker with some access can take over a session, run script in another user's browser, or bypass a security control. Medium = weakens a control or enables abuse. Low = hygiene.

## Summary

| ID | Severity | Finding | Status |
|---|---|---|---|
| SEC-01 | Critical | Unauthenticated `doGet` actions could read member data and change the ledger | Fixed |
| SEC-02 | Critical | Maintenance functions callable from the browser without a role check | Fixed |
| SEC-11 | Critical | Dashboard data and CSV export callable by any visitor through `google.script.run` | Fixed |
| SEC-03 | High | DOM-based XSS through values placed inside inline `onclick` handlers | Fixed |
| SEC-04 | High | Account linking bypassed the login lockout (unlimited password guessing) | Fixed |
| SEC-05 | High | Admin one-time code counter could be reset; several tokens hashed without a secret | Fixed |
| SEC-06 | High | Reset and verify tokens from the URL not filtered | Fixed |
| SEC-12 | High | Stored XSS in the management dashboard through member-entered text | Fixed |
| SEC-14 | High | A removed or rejected member could rejoin by accepting an invitation | Fixed |
| SEC-15 | High | Linked accounts kept access to inactive accounts' pods; unlinking left indirect links in place | Fixed |
| SEC-07 | Medium | Frame guard did nothing in Firefox | Fixed |
| SEC-08 | Medium | One shared signup counter let spam block invited members | Fixed |
| SEC-09 | Medium | Drive auto-sharing rule could match unintended files | Fixed |
| SEC-10 | Medium | Email header injection, low hashing cost, SMS backups left on disk | Partly fixed |
| SEC-16 | Medium | Sign-in rate limits failed open when the cache service timed out | Fixed |
| SEC-17 | Medium | Dashboard read sheet columns by fixed position, so a moved column could misread role or removal status | Fixed |
| SEC-13 | Low | Real member data hard-coded as fallback values in the dashboard | Fixed |
| SEC-18 | Low | Document viewer trusted any address; a few values and handlers missed the escaping and delegation rules | Fixed |

## Findings

### SEC-01 (Critical): unauthenticated actions in `doGet`
**What:** the web app entry point accepted `?action=` parameters that ran diagnostic and repair helpers (`auditPayments`, `applyPaymentsFix` and five others) with no sign-in.
**Impact:** anyone with the URL could read member records and rewrite payment rows.
**Fix:** all `action` branches removed from `doGet`. The helpers are private (`_` suffix) and only runnable from the editor. One-off data repairs were later deleted from the public code entirely.

### SEC-02 (Critical): unguarded maintenance functions
**What:** `getActiveSheetId`, `setSpreadsheetId`, `previewFixBetaPodPayout` and `applyFixBetaPodPayout` had no underscore suffix, so the browser could call them.
**Impact:** an outsider could point the app at a different spreadsheet or trigger data changes.
**Fix:** wrapped in `editorOnly_()`, which refuses every call unless a short maintenance window (`MAINTENANCE_UNTIL`, at most 24 hours) has been set in Script Properties by the owner.

### SEC-11 (Critical): dashboard functions open to any visitor
**What:** `Dashboard.gs` was written as a spreadsheet add-on (opened from a Sheets menu), but it lives in the same Apps Script project as the public web app. In Apps Script, every top-level function without a trailing underscore can be called through `google.script.run` from any page the project serves. `getDashboardData()` and `exportEvidenceTableCsv()` had no access check.
**Impact:** a visitor to the login page could call them from the browser console without signing in and receive member names, emails, payout amounts, mobile money references and dispute notes. Each call to the export also wrote a file into the group's Drive folder.
**Root cause:** treating "only opened from the spreadsheet menu" as an access control. The project boundary, not the menu, is the attack surface.
**Fix:** the spreadsheet-menu functions now call `requireDashboardOwner_()`, which compares `Session.getActiveUser()` with the admin account and refuses everyone else. The dashboard was then moved into the portal's Admin Console: it loads through `adminDashboardPage(token)` and `adminDashboardData(token)`, which use the same session token and `requireAdmin_` check (password plus emailed code) as every other admin action. The CSV export in the portal returns the file to the browser instead of writing to Drive, and cells that start with `=`, `+`, `-` or `@` are prefixed so they cannot run as formulas when the CSV is opened in a spreadsheet. Test: call `google.script.run.getDashboardData()` from the browser console in a signed-out private window; it must fail.
**Lesson:** every new server file needs the same review as the main one. The first review covered two of the four files.

### SEC-03 (High): DOM XSS through inline handlers
**What:** member names, references and pod names were HTML-escaped and then placed inside `onclick="fn('...')"`. Browsers decode entities in attributes before running the handler, so an escaped quote became a real quote.
**Impact:** a member could set their name to a payload that runs script in the admin's session.
**Fix:** every handler that carried data now uses `data-*` attributes read by one delegated click listener. The only inline handlers left carry numbers produced by `Number()`.

### SEC-04 (High): account linking bypassed the lockout
**What:** `linkAccount` checked another account's password without the lockout used by `login`, and without telling that account.
**Impact:** a signed-in member could guess another member's password without limit.
**Fix:** the same lockout (5 failures, 15 minutes) and failure logging as `login`, plus an email to the linked account every time a link is made.

### SEC-05 (High): one-time code reset and unkeyed token hashes
**What:** each call to `login` reset the admin's 5-attempt code counter, with no cap on codes issued. Session, reset, invite, email-verify and code hashes were plain SHA-256 without a server secret. Changing the password did not end the old session.
**Impact:** unlimited guessing of the 6-digit admin code; a leaked sheet would allow offline matching of short codes.
**Fix:** at most 6 codes per window and no new code after 5 failures. All token hashes are HMAC-SHA256 keyed with a secret held in Script Properties (`t2$`, `r2$`, `i2$`, `v2$`, `o2$`), with a read-only fallback for tokens issued before the change. A password change issues a new session token and clears any reset token.

### SEC-06 (High): unfiltered URL tokens
**What:** `resetToken` and `verify` were taken from the URL and only truncated.
**Fix:** characters outside `[A-Za-z0-9-]` are stripped and length is capped at 64 before use.

### SEC-12 (High): stored XSS in the management dashboard
**What:** `DashboardView.html` built tables with template strings and `innerHTML`, inserting member names, pod names, references, statuses and the member's own payout dispute note without escaping.
**Impact:** a member who reported a payout problem with a script in the note would have it run in the admin's browser when the dashboard opened.
**Fix:** an `esc()` helper is applied to all 52 interpolated values; the status banner now uses `textContent`.

### SEC-14 (High): removed members could rejoin through an invitation
**What:** when an invited email already had an account, `acceptInvite` checked the password and placed the person in a pod without checking whether the account had been removed, rejected or was still pending.
**Impact:** a member removed for default, whose sign-in details had not yet been erased, could regain full membership through any sponsor's invitation.
**Fix:** removed, rejected, pending and admin accounts are refused at that step, and the invitation is marked superseded for removed or rejected accounts.

### SEC-15 (High): linked accounts outlived the account's status
**What:** the list of a user's pods included linked accounts without checking they were still active members; the session did not re-check the active pod's account; unlinking removed only the direct link, so A to C to B chains stayed connected.
**Impact:** a person could keep viewing a pod through a linked account after that account was removed, or after unlinking it.
**Fix:** only active member accounts count when building the linked group and the pod list; the session falls back to the signed-in account if the linked one is inactive; unlinking removes the account from the whole linked group.

### SEC-07 (Medium): frame guard skipped in Firefox
**What:** the client-side check that the page is framed only by the group's Google Site read `window.location.ancestorOrigins`, which Firefox does not provide, and then allowed everything.
**Fix:** falls back to `document.referrer` and blocks any non-Google, non-Site framing origin. See Known limitations: this remains a client-side control.

### SEC-08 (Medium): shared signup rate counter
**What:** code-based applications and invitation acceptances shared one hourly counter.
**Impact:** spam applications could block a genuinely invited person.
**Fix:** separate counters; 10 wrong signup codes lock code entry for 15 minutes; the invitation counter only counts valid tokens.

### SEC-09 (Medium): broad Drive sharing rule
**What:** files whose names contained "bylaw" or "member portal guide" were automatically shared by link.
**Fix:** the rule now matches only the exact official file names with an optional version and a `.pdf` or `.docx` extension.

### SEC-10 (Medium): email headers, hashing cost, SMS backups
**What:** subjects were not stripped of line breaks; password hashing uses 100 HMAC rounds; the reconciliation tool encourages exporting full SMS histories.
**Fix:** line breaks removed from all subjects. Hashing cost and SMS backup handling are operational items in Known limitations.

### SEC-16 (Medium): rate limits failed open during cache outages
**What:** sign-in lockouts and one-time code limits were kept only in Apps Script's cache. When cache calls timed out, the code skipped the checks rather than blocking.
**Impact:** during a cache outage, password and code guessing were not limited.
**Fix:** when the cache is marked broken, the counters fall back to Script Properties, and the stored code is wiped after five wrong guesses. Normal operation makes no extra calls.

### SEC-17 (Medium): fixed column positions in the dashboard
**What:** `Dashboard.gs` read each sheet by fixed column numbers, while the main app finds columns by header text.
**Impact:** inserting or moving a column in the Users sheet could make the dashboard read the wrong field as the role or removal date, and count removed members as active.
**Fix:** `resolveDashCols_` finds each column by its header name, with the old numbers kept only as a fallback.

### SEC-13 (Low): real data as fallback values
**What:** when the payout sheet was empty, the dashboard returned two hard-coded payout records with real names, emails and a transaction reference, and showed "11 active members" when it could not count.
**Impact:** personal data in source code, and a dashboard that could show invented figures.
**Fix:** fallbacks removed from `Dashboard.gs`; empty data now shows as empty. In 2.9.4 the sample records in `DashboardView.html`'s offline preview were removed as well.

### SEC-18 (Low): defence-in-depth gaps in the member app
**What:** the document viewer displayed whatever address the server returned; one button label was inserted without escaping; the payout preference card still used inline handlers.
**Impact:** none exploitable on its own, since the values come from the server or from fixed amounts, but each broke a rule the rest of the code follows.
**Fix:** `isSafeDocSrc` allows only Google Drive addresses and inline images in the viewer; the label is escaped; the preference buttons use the delegated listener. The server's dashboard function no longer writes to the sheet while building a read.

## Verified controls
Confirmed in code during the second pass: server-side role checks on every admin function (`requireAdmin_`); member-only actions behind `requireMember_`; formula-injection protection on every sheet write (`sheetSafe_`); per-user salts with a secret pepper; session expiry after 8 hours; append-only audit log written by the app; phone-number changes held until the admin confirms by call-back; split-payout recipients' numbers hidden from other members.
