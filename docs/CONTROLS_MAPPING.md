# Controls mapping

How the portal's controls line up with the data protection principles in Ghana's Data Protection Act 2012 (Act 843) and with areas of the OWASP Application Security Verification Standard (ASVS). This is the author's own mapping for learning purposes, not a compliance certification.

## Data Protection Act 2012 (Act 843) principles

| Principle | How the portal addresses it |
|---|---|
| Accountability | Named administrator; audit log of sensitive actions; versioned terms and bylaws |
| Lawfulness of processing | Members accept the Terms and Conditions and bylaws before joining; acceptance time and version recorded |
| Specification of purpose | Data collected is limited to running the savings group (contact, payout number, next of kin) |
| Compatibility of further processing | No marketing use; member messages carry a footer stating who sent them |
| Quality of information | Members update their own profile; phone changes verified before use |
| Openness | Members can read the terms, bylaws and portal guide in the app at any time |
| Data security safeguards | Hashed credentials, session expiry, lockouts, role checks, escaping, formula-injection protection, limited document sharing |
| Data subject participation | Members see their own payments, payouts and votes; departed members' contact details can be erased; unused invitations erased after 30 days |

## OWASP ASVS areas

| ASVS area | Implementation | Gap |
|---|---|---|
| V2 Authentication | Salted and peppered hashes; minimum length; lockout; emailed code for the admin | Light hashing cost (Known limitations 3) |
| V3 Session management | Random tokens stored as keyed hashes; 8-hour expiry; rotation on password change; logout clears the token | Tokens kept in session storage, readable by script if XSS returned |
| V4 Access control | Server-side role checks on every admin and member function; admin-only dashboard | Single admin, no separation of duties |
| V5 Validation and encoding | Output escaping in all views; sheet formula guard; URL token filtering | |
| V7 Logging | Append-only audit log for sign-in, payments, payouts, role and phone changes | Log editable by the sheet owner |
| V8 Data protection | Data minimisation; scheduled erasure; private split details | |
| V14 Configuration | Secrets in Script Properties, not code; editor-only maintenance with a time-limited window | |
