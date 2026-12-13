# Threat model

## What is being protected

| Asset | Why it matters |
|---|---|
| Payout records and the mobile money number each payout goes to | Changing a payout number is the most common way savings group money is stolen |
| Contribution ledger | Members' trust depends on everyone seeing the same paid / unpaid record |
| Members' personal data: names, emails, phone numbers, next of kin | Protected under Ghana's Data Protection Act 2012 (Act 843); useful to fraudsters for social engineering |
| Governance records: votes, accepted terms and bylaw versions | Settle disputes about what was agreed |
| The admin account | Controls every pod, payment record and payout |

## Who might attack it

| Actor | Likely goal | Starting access |
|---|---|---|
| Outsider who finds the portal link | Harvest personal data, deface, spam | The public web app URL |
| Fraudster targeting members | Redirect a payout by changing a member's MoMo number; phish passwords | Public URL, member names from social media |
| Curious or dishonest member | See other members' data, alter their own contribution record, run script in the admin's browser | A valid member account |
| Compromised admin Google account | Everything | Full control of sheet, script and email |

## Trust boundaries

```
 Internet ──► Google-hosted web app (runs as owner) ──► Sheets / Drive / Gmail (owner's data)
   ▲                      ▲
   │                      └─ every top-level server function is reachable from the browser
   └─ Google Site that frames the app
```

1. **Browser to server.** Everything in `Index.html` and `DashboardView.html` is under the user's control. All checks that matter run in `Code.gs` and `Dashboard.gs`.
2. **Web app to owner data.** The app executes as the owner account, so a missing check in any server function exposes the owner's full access. This is why SEC-01, SEC-02 and SEC-11 were Critical.
3. **Member to member.** Members share a pod but must not see each other's contact details or private payout splits.
4. **Member to admin.** Text a member types (names, notes, messages) is later displayed to the admin and must never run as code.

## Threats and controls (STRIDE)

| Threat | Example | Control |
|---|---|---|
| **Spoofing** | Guessing a member's password | Salted, peppered hashing; lockout after 5 failures for 15 minutes, applied to sign-in and account linking (SEC-04) |
| Spoofing | Taking over the admin | Emailed 6-digit code, 10-minute life, at most 6 codes per window (SEC-05) |
| Spoofing | Phishing page that frames the portal | Frame guard limited to Google and the official Site (SEC-07) |
| **Tampering** | Changing the payout number | Phone changes held as pending until the admin calls the member on the old number |
| Tampering | Formula injection into Sheets | `sheetSafe_` prefixes risky leading characters on every write |
| Tampering | Anonymous ledger changes | No `doGet` actions; repair code editor-only or removed (SEC-01, SEC-02) |
| **Repudiation** | "I never agreed to that" | Versioned terms and bylaws with acceptance timestamps; append-only audit log; payout receipt confirmation by the recipient |
| **Information disclosure** | Reading member data without signing in | Session token required on every server call; dashboard limited to the admin Google account (SEC-11) |
| Information disclosure | Members seeing each other's numbers | Server returns only what each role needs; split recipients' numbers shown to the member and admin only |
| Information disclosure | Old data lingering | Unused invitations erased after 30 days; admin can erase departed members' contact details |
| **Denial of service** | Spam signups blocking invited members | Separate rate counters; signup-code lockout (SEC-08); Gmail quota reserve kept for sign-in codes and resets |
| **Elevation of privilege** | Member script running as admin | All dynamic HTML escaped; no data in inline handlers (SEC-03, SEC-12) |
| Elevation of privilege | Calling maintenance functions | `editorOnly_` with a short owner-set maintenance window (SEC-02) |

## Residual risks
See [Known limitations](KNOWN_LIMITATIONS.md). The largest is concentration: one Google account owns the data, runs the code and receives the admin sign-in codes.
