# Community Savings Portal

A member portal for a rotating savings and credit association (ROSCA, known in Ghana as a *susu* group), built on Google Apps Script, Google Sheets, Google Drive and Gmail. It has run a real group since September 2026: six-member pods, a fixed contribution each cycle, and one member collecting the full pot (GHS 6,000) each cycle by rotation.

This repository is published as a security case study. Member data, account identifiers, collection numbers and deployment URLs have been replaced with placeholders, and one-off data-repair scripts written for specific members have been removed.

## Why it exists

Informal savings groups usually run on WhatsApp messages, a notebook and one trusted treasurer. That works until a payment is missed, a payout is disputed or the treasurer's phone is lost. The portal gives every member the same view of the schedule, what has been paid, who has been paid out and what was decided, with an audit trail behind each change.

## What it does

- **Pods and rotation:** six slots per pod, payout order drawn by ballot, automatic rotation at the end of a round, slot swaps between members.
- **Contributions:** the administrator logs each mobile money payment; lump sums are split across cycles automatically and any surplus is held as wallet credit.
- **Payouts:** recorded with the mobile money reference and confirmed by the recipient, with a reminder after 48 hours and a dispute path. Members can ask for part of a payout to go to named third parties, or for an amount to be kept back as advance contributions.
- **Shared slots:** two members can share one slot at half the contribution and half the payout.
- **Governance:** proposals and votes, announcements, versioned terms and bylaws with a material-change rule.
- **Reconciliation:** the administrator can load an Android SMS backup in the browser and match mobile money alerts to logged payments. Nothing leaves the browser.
- **Management dashboard:** pod performance, contribution and payout rates, payout evidence and disputes, opened by the administrator from the Admin Console.

## Files

| File | Role |
|---|---|
| `Code.gs` | Server: sign-in, sessions, roles, business rules, Sheets/Drive/Gmail access, audit log |
| `Index.html` | Member and admin single-page app |
| `Dashboard.gs` | Server side of the management dashboard (admin account only) |
| `DashboardView.html` | Management dashboard view |

## Architecture

```
Browser (Index.html / DashboardView.html)
        |  google.script.run (HTTPS)
        v
Apps Script server (Code.gs, Dashboard.gs)
  - run_() gate: session token, lockout, rate limits, script lock
  - role checks: requireAdmin_, requireMember_, requireDashboardOwner_
        |                |              |
  Google Sheets    Google Drive      Gmail
  (15 tables)      (bylaws, guide)   (notices, sign-in codes)
```

The web app runs as the owning account. Members never get direct access to the spreadsheet or Drive folder; every read and write goes through server functions that check the session token and role.

## Security

The security work is the main reason this repository is public.

- [Security review](docs/SECURITY_REVIEW.md): 13 findings across two review passes (3 Critical, 5 High, 4 Medium, 1 Low), with the root cause and fix for each.
- [Threat model](docs/THREAT_MODEL.md): assets, attackers, trust boundaries and STRIDE threats with their controls.
- [Known limitations](docs/KNOWN_LIMITATIONS.md): what is still weak and why.
- [Controls mapping](docs/CONTROLS_MAPPING.md): controls mapped to the Data Protection Act 2012 (Act 843) principles and OWASP ASVS areas.

Found a problem? See [SECURITY.md](SECURITY.md).

## Running your own copy

1. Create a Google Sheet and a Drive folder in a dedicated Google account with two-step verification turned on.
2. Create an Apps Script project bound to the sheet and add the four files. In `Code.gs`, fill the `CONFIG` block with your sheet ID, folder ID, admin email and site URL.
3. In Project Settings > Script Properties, add a long random `PASSWORD_PEPPER`. Never commit it, and never delete it: losing it invalidates every password.
4. Set `MAINTENANCE_UNTIL` to a time within the next hour, run `setupAdminAccount()` from the editor, then clear it.
5. Deploy as a web app (execute as me). Install reminders and backups with `installPayoutReminders()` and `installWeeklyBackup()` during a maintenance window.
6. The management dashboard opens from the Admin Console (Open Management Dashboard). If the script is bound to the spreadsheet, you can also add a sheet menu by calling `onOpenDashboard()` from your `onOpen()`.

Anyone running this for a group should check their legal position: depending on how money is held and moved, Bank of Ghana rules on susu operators and the Payment Systems and Services Act 2019 (Act 987) may apply.

## Author

Dennis Gborglah, MSc Digital Forensics and Cybersecurity candidate, GIMPA. [LinkedIn](https://linkedin.com/in/dennisgborglah)

Built with the help of AI coding assistants. The design, the scope of the security reviews and every fix were reviewed and accepted by the author.
