# Known limitations

These are weaknesses that remain after the security review, with the reason each one has not been fixed yet.

## 1. One account holds everything
The owner Google account owns the spreadsheet and the script, runs the web app, and receives the admin's one-time sign-in codes. Whoever controls that account controls the group's records. The second factor for the portal lands in the same mailbox it is meant to protect.
**Mitigation now:** a dedicated account used only for the portal, with Google's own two-step verification on a hardware key or authenticator app.
**Better:** a second admin who must approve payouts and phone-number changes (four-eyes rule).

## 2. The audit log is append-only only from inside the app
The app never edits or deletes audit rows, but the owner can edit the sheet directly.
**Better:** a weekly export of the log to a location the owner cannot change, or a hash chain across rows so edits are detectable.

## 3. Password hashing is light
Passwords use 100 rounds of HMAC-SHA256 with a per-user salt and a server-side pepper. Modern guidance prefers a memory-hard function (Argon2id, scrypt) or tens of thousands of PBKDF2 iterations. Apps Script has no native Argon2 or bcrypt, and every round adds sign-in time on Google's servers. The pepper means a leaked sheet alone is not enough to start cracking.
**Next step:** time the hashing with `timePasswordHashing()` and raise `HASH_ROUNDS` as far as sign-in speed allows; existing hashes upgrade at next sign-in.

## 4. Hash comparison is not constant-time
Stored and computed hashes are compared with `===`. Network and Apps Script timing noise make this hard to exploit, but a constant-time comparison would remove the question.

## 5. Framing protection runs in the browser
The app must allow framing so it can sit inside a Google Site, so it uses `ALLOWALL` and relies on a client-side check of the parent origin. A determined attacker controls their own page and can interfere with client-side checks.
**Mitigation:** members are told to use only the official link; nothing sensitive happens without a valid session.

## 6. Dashboard reads columns by position
`Dashboard.gs` reads sheets by fixed column numbers, while `Code.gs` maps columns by header name. If a column is moved, the dashboard will show wrong figures without warning.
**Next step:** reuse the header-based mapping from `Code.gs`.

## 7. Money moves outside the system
Contributions and payouts are sent by mobile money by hand and then recorded. The portal cannot prove a transfer happened; it relies on references, the SMS reconciliation tool and the recipient's confirmation within 48 hours.

## 8. SMS backup files are sensitive
Reconciliation needs a full export of the admin's text messages, which includes unrelated personal and banking messages. Parsing happens only in the browser, but the export file stays on the phone or computer.
**Practice:** delete the backup after each reconciliation.

## 9. Built on a free-tier platform
Gmail daily quotas, Apps Script run-time limits and the lack of a staging environment limit scale. This suits a few pods of six members, not a commercial service.

## 10. Legal position
Software that helps a group record its own savings differs from a service that holds or moves other people's money. A group or operator using this code should check the Bank of Ghana rules for susu operators and the Payment Systems and Services Act 2019 (Act 987) for its own situation.
