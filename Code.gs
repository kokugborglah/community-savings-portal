/**
 * ============================================================================
 *  COMMUNITY SAVINGS PORTAL  -  Code.gs  (server side, Google Apps Script)
 *  Version 2.9.4  -  2026-12-13  (restores SEC-17 and SEC-18 fixes lost in 2.9.3; no server logic change)
 *  Version 2.9.3  -  2026-12-13  (fixing Dashboard issues after 2.9.2)
 *
 *  Paste this whole file over your existing Code.gs, and the matching
 *  Index.html (also 2.9.3) over your existing Index.html, then create a NEW
 *  deployment version (Deploy > Manage deployments > Edit > Version: New version).
 *  Also update Dashboard.gs and DashboardView.html in the bound script project.
 *
 *  2.9.3 in short:
 *  - Fixes to Executive Dashboard and other enhancements.
 *    
 * 2.9.2 in short:
 *  - Final security sweep (SEC-11 through SEC-18):
 *    - Executive Dashboard (Dashboard.gs / DashboardView.html): owner-only guard
 *      (requireDashboardOwner_), header-based column resolution (resolveDashCols_),
 *      CSV formula neutralization, HTML output escaping, and clean empty fallbacks.
 *    - Invite & cluster guards: acceptInvite() blocks removed, rejected, pending,
 *      or admin rows; linked-account clusters and pod lists restrict traversal to
 *      active members and clear transitive links on unlinkAccount().
 *    - Storage-resilient auth rate limits (RL_* in Script Properties when
 *      CacheService fails), dead write cleanup in dashboard_(), and client DOM
 *      document URL allowlist + delegated preference controls in Index.html.
 *
 *  2.9.1 in short:
 *  - Batched Sheets & Properties reads: table_() fetches ss.getSheets() and
 *    sh.getDataRange().getValues() once per request; allProps_() loads Script
 *    Properties in one getProperties() RPC with retry; CacheService reads use
 *    resilient try/catch wrappers (cacheGet_/cacheGetAll_) so transient storage
 *    DEADLINE_EXCEEDED errors never block sign-in.
 *  - Fast sign-in & background admin checks: login() and verifyLoginCode()
 *    return the session token immediately without holding ScriptLock across
 *    dashboard_(); DriveApp sharing checks and trigger checks run lazily via
 *    getAdminHealthWarnings() after the portal opens.
 *  - Full-screen login & rendering: Index.html allows Apps Script sandboxed
 *    ancestors and empty referrers in full-screen mode and defers hidden tabs.
 *
 *  2.9.0 in short:
 *  - Collector Self-Contribution Offset (Payouts.ContributionOffset) and
 *    Multi-Cycle Lump-Sum Payments across Cycles, Wallet, and SMS Matching.
 *  - Security hardening (SEC-01 through SEC-10): timing-safe auth, OTP/signup
 *    rate limits, invite revocation, audit/XSS/formula-injection guards.
 *
 *  2.8.x in short:
 *  - Admin Transactions Hub, Bank/MoMo SMS auto-matcher, Cycle Payment &
 *    Wallet Dashboard, Shared Slots (split contribution/payout), and Multi-Pod
 *    linked account switching.
 *
 *  2.5.0 - 2.7.x in short:
 *  - Sponsor invitations, material vs non-material Terms/Bylaws versioning,
 *    payout notices & split payouts (PayoutSplits), receipt confirmations,
 *    admin sign-in OTP, append-only AuditLog, and HMAC-PEPPER v3 hashing.
 * ============================================================================
 */

const APP_VERSION = '2.9.4';   // Index.html shows a warning if its own version differs

// ---------------------------------------------------------------------------
// 1. CONFIGURATION  (the only section you normally need to edit)
// ---------------------------------------------------------------------------
const CONFIG = {
  APP_NAME: 'Member Portal',
  SPREADSHEET_ID: 'YOUR_SPREADSHEET_ID', // Live Google Sheet ID
  SHARED_FOLDER_ID: 'YOUR_SHARED_FOLDER_ID', // Drive: Susu > Savings Group (bylaws + member guide). Previous folder: 1w5TFYU-CGBCWbdfBLR3uPLfTXRfFCCiC
  ADMIN_EMAIL: 'admin@example.com',                    // always treated as Admin
  MAX_POD_SIZE: 6,
  LEGACY_POD: 'Alpha Pod',          // members with a blank PodName belong here
  SESSION_HOURS: 8,
  RESET_LINK_MINUTES: 60,
  RESET_COOLDOWN_MINUTES: 10,       // one reset email per address per this many minutes
  MAX_LOGIN_FAILURES: 5,            // failed sign-ins before a temporary lock
  LOCKOUT_MINUTES: 15,
  MIN_PASSWORD_LENGTH: 8,           // applies to NEW passwords only
  CURRENCY: 'GHS',
  DEFAULT_PAYOUT: 6000,             // pre-filled payout amount on the admin form
  FREQUENCIES: ['Semi-monthly', 'Bi-weekly', 'Monthly'],
  // Rotation after a full round:
  //   'LAST_TO_FIRST' -> slot 6 moves to slot 1, everyone else moves down one
  //   'FIRST_TO_LAST' -> slot 1 moves to slot 6, everyone else moves up one
  ROTATION: 'LAST_TO_FIRST',
  DOCS_PUBLIC_LINK: true,           // share MEMBER documents by "anyone with the link" so non-Google members can view them
  // Only files whose name matches this are listed to members and ever shared by link.
  // Treat anything matching it as public-grade: removed members keep old links.
  MEMBER_DOCS: /^(?:community[- ]savings[- ]bylaws|member[- ]portal[- ]guide)(?:[- ]v?\d+(?:\.\d+)*)?\.(?:pdf|docx)$/i,
  ALLOW_EMBED: true,                // must stay true while the portal is embedded in Google Sites
  FRAME_GUARD: true,                // page refuses to run when framed by a site outside Google (see Index.html)
  ADMIN_LOGIN_CODE: true,           // admin sign-in needs a 6-digit code emailed to the admin's address
  LOGIN_CODE_MINUTES: 10,
  REQUIRE_APPROVAL: true,           // people who apply with the signup code wait for the Board Admin to approve them
  // Sponsor invitations (2.5.0)
  CODE_APPLICATIONS: true,          // false: joining is by invitation only (the signup-code application form is refused)
  INVITE_DAYS: 7,                   // how long an invitation link works
  REVOKE_WINDOW_DAYS: 7,            // the Board Admin can cancel a new membership for this many days after joining
  SPONSOR_MIN_DAYS: 14,             // a member can invite others once they have been a member this long
  MAX_OPEN_INVITES: 2,              // unused invitations a member can have at one time (the admin has no limit)
  MAX_INVITES_PER_30_DAYS: 3,       // invitations a member can send in any 30 days (the admin has no limit)
  ERASE_INVITES_AFTER_DAYS: 30,     // name and email in an unused invitation are erased this long after it ends
  VERIFY_LINK_HOURS: 48,            // how long an email confirmation link works
  MAX_SIGNUPS_PER_HOUR: 10,         // across the whole portal
  TEMP_PASSWORD_HOURS: 72,          // a temporary password from the admin stops working after this
  MEMBER_EMAILS_PER_DAY: 3,         // emailed member-to-member messages per member per 24 hours
  EMAIL_RESERVE: 20,                // keep this many daily emails for sign-in codes, resets and confirmations
  HASH_ROUNDS: 100,                 // password hashing rounds (v3). Raising it slows sign-in; see documentation
  ERASE_REMOVED_AFTER_DAYS: 90,     // admin is reminded to erase removed/rejected members' contact details after this
  SITE_URL: 'https://sites.google.com/view/your-site/home',                     // your Google Site address, e.g. 'https://sites.google.com/view/...'; when set, emails link to it
  SEND_EMAILS: true,                // turn off if you hit the daily email quota
  // Payout notices and receipt confirmation (2.4.0)
  EMAIL_POD_ON_PAYOUT: true,        // email the rest of the pod when a payout is sent (the recipient is always emailed)
  EMAIL_POD_ON_CONFIRM: false,      // also email the pod when the recipient confirms (the portal announcement is always posted)
  PAYOUT_REMINDER_HOURS: 48,        // remind the recipient once if they have not confirmed after this long
  PAYOUT_FLAG_DAYS: 7,              // after this many days unconfirmed, the admin is emailed and warned in the portal
  MAX_PAYOUT_SPLITS: 10,            // most people other than the member who can be paid from one payout
  POD_SERIES: ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta',
               'Theta', 'Iota', 'Kappa', 'Lambda', 'Mu'],
  LIMITS: { name: 80, phone: 30, title: 150, body: 5000, notes: 500, ref: 100 },
  // Shared slots: allows two members to split contribution (e.g. 500 each) and payout (e.g. 3000 each)
  SHARED_SLOTS: {
    // 'Alpha Pod': [{ slot: 1, primaryEmail: 'member.a@example.com', partnerEmail: 'member.b@example.com',
    //   primaryContribution: 500, partnerContribution: 500, primaryPayout: 3000, partnerPayout: 3000 }]
  }
  // TERMS_VERSION is set from TERMS_VERSIONS_ below (the last entry). Do not add it here.
};

// ---------------------------------------------------------------------------
// 1b. WHEN MEMBERS ARE ASKED TO ACCEPT AGAIN (2.5.0)
//     A version is "material" when it changes members' rights or money: contributions,
//     payouts, fees or penalties, defaults and removal, voting, how members join or leave,
//     or what personal data is held, why, and who sees it. Members are asked to accept a
//     material version. Anything else (clearer wording, corrections, layout, contact
//     details) is non-material: set material: false and list the changes; the portal
//     announces it once to everyone and nobody has to accept it.
//     When in doubt, mark it material. If a member says a "non-material" change affects
//     them, treat it as material (Terms clause 11).
// ---------------------------------------------------------------------------
// Ordered oldest to newest. The last entry is the version in force.
const TERMS_VERSIONS_ = [
  { v: 'v1', material: true, changes: [] },
  { v: 'v2', material: true, changes: [] },
  { v: 'v3', material: true, changes: [
    'You may ask for part or all of your payout to be sent to other people. The Board Admin records each person\'s name, MoMo number, amount and transaction reference, and you confirm in the portal that the payout was made as you asked (clause 4).',
    'Your pod sees the names of the people paid from your payout and the amounts, not their numbers or references. You confirm that the people you name agree to their details being recorded (clause 7).',
    'Your pod can see your Member ID (clause 7).',
    'New members join by invitation from a member in good standing or the Board Admin, and join their pod straight away. The Board Admin can cancel a new membership within ' + CONFIG.REVOKE_WINDOW_DAYS + ' days (clause 1).',
    'The portal records who invited each member, and the name and email in an unused invitation are erased (clause 7).',
    'From now on you are asked to accept new terms only when a change affects your rights or your money. Other changes are announced in the portal (clause 11).'
  ] }
  // Example of a later non-material change (no one is asked to accept it; it is announced):
  // { v: 'v3.1', material: false, changes: ['Clause 9 now gives the Board Admin\'s new email address.'] }
];
CONFIG.TERMS_VERSION = TERMS_VERSIONS_[TERMS_VERSIONS_.length - 1].v;

// Bylaws version (2.4.3). Members sign a specific version in the portal. When a new version is adopted:
// put its PDF in the documents folder (its name must contain "bylaw" and be the newest such file),
// set version below, and list what changed under changes. Members who signed an older version are asked
// to sign again and are shown the changes; new members simply sign the current version.
// 2.5.0: order lists every version oldest to newest (including drafts not yet in force), and
// material says whether members must sign it again (see section 1b). An amendment that needs
// signatures under Article 10 is always material.
const BYLAWS_ = {
  version: 'v1',
  order: ['v1', 'v2'],
  material: { v1: true, v2: true },
  labels: { v1: 'Bylaws ratified by portal vote, September 2026', v2: 'Bylaws of Community Savings Portal, revised September 2026' },
  changes: { v2: [
      "The group is now called Community Savings Portal. It runs in pods of exactly 6 members, and a new pod is created when one fills (Article 2.1).",
      "Members are listed by Member ID instead of by name (Articles 2.2 and 2.6, Schedule A).",
      "Your next of kin details are visible only to you and the Secretary/Treasurer (Article 2.4).",
      "New members join by invitation, email confirmation and approval, and a new pod's slots are drawn by ballot (Articles 2.5 and 3.3A).",
      "The collection number can only change by amendment, and a new payout number is confirmed by a phone call first (Articles 5.3 and 5.4).",
      "New rules on portal records, backups and your personal data (Articles 8.4 and 8.5).",
      "Documents can be signed and votes held in the portal, and earlier portal votes are confirmed as valid (Article 12).",
      "A new rule for amending the bylaws now that there are several pods (Article 10).",
      "You may ask for part or all of your payout to be sent to other people. Your pod sees their names and the amounts, not their numbers (Articles 5.4, 5.5 and 8.6)."
  ] }
};
function bylawsLabel_(v) { return (BYLAWS_.labels[v] || 'Bylaws') + ' (version ' + v + ')'; }
// Version a member signed. Consent recorded before versions existed counts as v1 (the ratification vote).
function bylawsVerOf_(U, row) { return clean_(get_(U, row, 'bylawsVersion')) || (clean_(get_(U, row, 'bylawsAt')) ? 'v1' : ''); }

// True when a member who accepted version `had` must accept again: they never accepted, their
// version is unknown, or a material version came after theirs, up to the one in force.
function needsSign_(had, order, current, isMaterial) {
  const cur = order.indexOf(current), pos = order.indexOf(clean_(had));
  if (!clean_(had) || pos < 0 || cur < 0) return true;
  for (let i = pos + 1; i <= cur; i++) if (isMaterial(order[i])) return true;
  return false;
}
// Every change listed after version `had`, up to the one in force (all of them if `had` is blank)
function changesSince_(had, order, current, changesOf) {
  const cur = order.indexOf(current), pos = clean_(had) ? order.indexOf(clean_(had)) : -1;
  const out = [];
  for (let i = pos + 1; i <= cur; i++) (changesOf(order[i]) || []).forEach(c => out.push(c));
  return out;
}
const TERMS_ORDER_ = TERMS_VERSIONS_.map(x => x.v);
function termsEntry_(v) { return TERMS_VERSIONS_.find(x => x.v === v) || null; }
function termsMaterial_(v) { const e = termsEntry_(v); return !e || e.material !== false; }
function termsNeedSign_(had) { return needsSign_(had, TERMS_ORDER_, CONFIG.TERMS_VERSION, termsMaterial_); }
function bylawsMaterial_(v) { return BYLAWS_.material[v] !== false; }
function bylawsNeedSign_(had) { return needsSign_(had, BYLAWS_.order, BYLAWS_.version, bylawsMaterial_); }
function termsChangesSince_(had) { return changesSince_(had, TERMS_ORDER_, CONFIG.TERMS_VERSION, v => (termsEntry_(v) || {}).changes); }
function bylawsChangesSince_(had) { return changesSince_(had, BYLAWS_.order, BYLAWS_.version, v => BYLAWS_.changes[v]); }

// Member Terms and Conditions, shown at signup and to members who have not accepted yet.
// The bylaws file is found in the shared folder by a name containing "bylaw".
const TERMS_ = [
  'These terms apply to every member of the savings group. By accepting them you agree to the following.',
  '1. Membership. The group is a private rotating savings group (susu) run in pods of 6 members. Membership is by invitation. A member in good standing, or the Board Admin, invites you from the portal. The invitation is sent to your email address, works only for that address and can be used once. The member who invites you (your sponsor) confirms that they know you, and their name is recorded with your membership. Inviting someone does not make the sponsor responsible for that person\'s contributions unless the bylaws say so. You join the pod that is open as soon as you accept the invitation. The Board Admin is told, and may cancel a new membership within ' + CONFIG.REVOKE_WINDOW_DAYS + ' days of joining; any contribution you have paid by then is returned to you. If instead you apply with a signup code from the Board Admin, you must confirm your email address and the Board Admin must approve your application before you become a member. Payout slots for a new pod are drawn by ballot before its cycle starts, or set as the bylaws provide.',
  '2. Bylaws. The group bylaws form part of these terms. You must read and accept them before your membership is complete. If these terms and the bylaws ever differ, the bylaws apply.',
  '3. Contributions. You agree to pay your full contribution on or before each due date and time set in the bylaws or announced by the Board for your pod, into the official group collection number only. Payments made any other way are not recognised. The collection number is never changed by a portal message, email or WhatsApp message. If anyone asks you to pay somewhere else, call the Board Admin before paying.',
  '4. Payouts. Payouts follow the slot order of your pod and are paid to the phone (MoMo) number on your record. A change to that number takes effect only after the Board Admin has confirmed it with you by phone call. You may ask the Board Admin, before your payout is sent, to send part or all of it to other people. The Board Admin then records each person\'s name, MoMo number, amount and transaction reference in the portal, and any balance is paid to your number. A payout sent this way counts in full as your payout for the round. When your payout is sent, you will be notified and must confirm in the portal, within 48 hours, that you received it (and, if it was split, that it was paid as you asked), or report any problem. Your confirmation is kept as the group\'s record of the payout, and your pod is told when a payout has been made. A slot that has already been paid out cannot be swapped. A swap needs both members to agree through the portal.',
  '5. Defaults. If you miss a contribution or pay less than the full amount, the other members of your pod cover the shortfall and you will be removed from the group. The group will then take steps to recover what you owe, as set out in the bylaws.',
  '6. Rotation. After each full round, the slot order moves on as set out in the bylaws.',
  '7. Your personal data. The portal holds your name, email, phone (MoMo) number, next of kin details, contributions, payouts, votes, messages and a record of your acceptances. They are used only to run the group: contributions, payouts, notices, and contacting your next of kin as the bylaws provide. Members of your pod see your name, Member ID, slot, payout date, payout status and whether you have confirmed receiving your payout. If part of your payout is sent to other people at your request, your pod also sees their names and the amounts, but not their numbers or the transaction references. Only you and the Board Admin see your phone number, your next of kin, and the numbers and references of the people paid from your payout. The Board Admin sees all member details. When you ask for part of your payout to be sent to someone else, you confirm that they agree to their name and number being given to the Board Admin for that purpose. If you were invited, the portal records who invited you. When you invite someone, you confirm that they agree to their name and email address being given to the portal for the invitation; if the invitation is not used, their name and email are erased ' + CONFIG.ERASE_INVITES_AFTER_DAYS + ' days after it ends. The data is stored in Google services (Google Sheets, Drive and Gmail), whose servers may be outside Ghana. You can see and correct your details in the portal at any time, and you can ask the Board Admin for a copy of your data or to correct or erase it. Contribution and payout records, including the names, numbers and amounts of people paid from a payout, are kept for the life of the group so accounts can be settled. After you leave or are removed, and once any amounts owed are settled, your phone number and next of kin details are erased.',
  '8. Account security. Keep your password private and do not share your account. The Board Admin will never ask for your password. Important account changes, such as a new phone number, are recorded in the portal\'s audit log.',
  '9. Notices. Formal notices are sent through the portal and by email. WhatsApp remains the general channel for conversation. Messages between members are written by those members, not by the Board.',
  '10. Conduct. Treat fellow members with respect. Raise any concern or dispute with the Board Admin first.',
  '11. Changes. The Board may update these terms. A change that affects your rights or your money, such as contributions, payouts, fees or penalties, defaults and removal, voting, how members join or leave, or what personal data is held and who sees it, applies to you only after you accept it in the portal. Other changes, such as clearer wording, corrections or layout, are announced in the portal with a list of what changed and apply without a new acceptance. If you believe such a change does affect your rights or your money, tell the Board Admin, and it will be treated as a change you must accept.'
];


// ---------------------------------------------------------------------------
// 2. SHEET SCHEMAS
//    Columns are found BY HEADER NAME, not by position. Missing columns are
//    added automatically. Order below = order used when a sheet is created.
// ---------------------------------------------------------------------------
const SCHEMAS = {
  Users: [['email', 'Email'], ['salt', 'Salt'], ['hash', 'Hash'], ['token', 'Token'],
          ['expiry', 'Expiry'], ['mustChange', 'MustChangePassword'], ['resetToken', 'ResetToken'],
          ['name', 'Name'], ['role', 'Role'], ['podName', 'PodName'], ['signupAt', 'SignupTimestamp'],
          ['resetExpiry', 'ResetExpiry'], ['phone', 'Phone'],
          ['termsAt', 'TermsAcceptedAt'], ['termsVersion', 'TermsVersion'], ['bylawsAt', 'BylawsAcceptedAt'], ['agReminderAt', 'AgreementPromptedAt'], ['bylawsSource', 'BylawsConsentSource'],
          ['pendingPhone', 'PendingPhone'], ['pendingPhoneAt', 'PendingPhoneRequestedAt'], ['tempExpiry', 'TempPasswordExpiry'],
          ['otpHash', 'LoginCodeHash'], ['otpExpiry', 'LoginCodeExpiry'], ['verifyToken', 'EmailVerifyToken'],
          ['verifyExpiry', 'EmailVerifyExpiry'], ['verifiedAt', 'EmailVerifiedAt'], ['approvedAt', 'ApprovedAt'],
          ['approvedBy', 'ApprovedBy'], ['removedAt', 'RemovedAt'], ['erasedAt', 'ContactDetailsErasedAt'],
          ['memberId', 'MemberID'], ['bylawsVersion', 'BylawsVersionAccepted'],
          ['sponsor', 'SponsoredBy'], ['inviteId', 'JoinedWithInvite'], ['reviewUntil', 'NewMemberReviewUntil'],
          ['linkedEmails', 'LinkedEmails'], ['activePod', 'ActivePod']],
  Pods: [['podId', 'PodID'], ['podName', 'PodName'], ['status', 'Status'], ['memberCount', 'MemberCount'],
         ['dateCreated', 'DateCreated'], ['startDate', 'CycleStartDate'], ['frequency', 'Frequency'],
         ['payoutAmount', 'PayoutAmount'], ['round', 'CycleRound']],
  LinkedAccounts: [['id', 'LinkID'], ['email1', 'Email1'], ['email2', 'Email2'], ['linkedAt', 'LinkedAt'], ['linkedBy', 'LinkedBy']],
  Savings: [['email', 'Email'], ['podName', 'PodName'], ['payoutDate', 'Payout Date'],
            ['payoutAmount', 'Payout Amount'], ['cycle', 'Cycle'], ['notes', 'Notes']],
  Proposals: [['id', 'ProposalID'], ['date', 'DateCreated'], ['title', 'Title'], ['description', 'Description'],
              ['author', 'CreatedBy'], ['votes', 'VotesJSON'], ['podName', 'PodName'], ['status', 'Status']],
  Announcements: [['id', 'AnnID'], ['date', 'Date'], ['title', 'Title'], ['body', 'Body'],
                  ['author', 'Author'], ['podName', 'PodName']],
  SwapRequests: [['id', 'SwapID'], ['requester', 'RequesterEmail'], ['target', 'TargetEmail'],
                 ['podName', 'PodName'], ['status', 'Status'], ['date', 'DateRequested'], ['resolvedAt', 'DateResolved']],
  MemberMessages: [['id', 'MsgID'], ['date', 'Date'], ['sender', 'Sender'], ['recipients', 'Recipients'],
                   ['subject', 'Subject'], ['body', 'Body'], ['podName', 'PodName'], ['emailed', 'EmailSent']],
  Payments: [['email', 'Email'], ['date', 'Date'], ['amount', 'Amount'], ['status', 'Status'], ['notes', 'Notes'],
             ['podName', 'PodName'], ['round', 'CycleRound'], ['loggedBy', 'LoggedBy'],
             ['deliveredTo', 'DeliveredTo'], ['deliveredAt', 'DeliveredAt']],
  NextOfKin: [['email', 'Email'], ['name', 'Name'], ['relationship', 'Relationship'],
              ['phone', 'Phone'], ['notes', 'Notes']],
  // One row per payout sent to a member, with the recipient's confirmation of receipt
  Payouts: [['id', 'PayoutID'], ['podName', 'PodName'], ['round', 'CycleRound'], ['slot', 'Slot'],
            ['recipient', 'RecipientEmail'], ['amount', 'Amount'], ['reference', 'TransactionReference'],
            ['phone', 'PaidToNumber'], ['sentAt', 'SentAt'], ['sentBy', 'SentBy'], ['status', 'Status'],
            ['confirmedAt', 'ConfirmedAt'], ['amountReceived', 'AmountReceived'], ['memberNote', 'MemberNote'],
            ['remindedAt', 'ReminderSentAt'], ['flaggedAt', 'AdminFlaggedAt'],
            ['resolvedAt', 'ResolvedAt'], ['resolvedBy', 'ResolvedBy'], ['resolution', 'Resolution'],
            ['memberShare', 'AmountToMember'], ['advanceAmount', 'AdvanceRetained'],
            ['contributionOffset', 'ContributionOffset']],
  // Part of a payout sent to someone other than the member, at the member's request (2.4.4).
  // One row per person paid. Pod members see name and amount only; the number and reference stay with the member and the admin.
  PayoutSplits: [['id', 'SplitID'], ['payoutId', 'PayoutID'], ['podName', 'PodName'], ['round', 'CycleRound'],
                 ['recipient', 'MemberEmail'], ['name', 'PaidToName'], ['phone', 'PaidToNumber'], ['amount', 'Amount'],
                 ['reference', 'TransactionReference'], ['recordedAt', 'RecordedAt'], ['recordedBy', 'RecordedBy']],
  // Payout instructions and preferences submitted by members (advance contribution to retain for upcoming cycles)
  PayoutInstructions: [['id', 'InstructionID'], ['email', 'MemberEmail'], ['podName', 'PodName'],
                       ['round', 'CycleRound'], ['slot', 'Slot'], ['advanceAmount', 'AdvanceAmount'],
                       ['notes', 'Notes'], ['status', 'Status'], ['createdAt', 'CreatedAt'],
                       ['updatedAt', 'UpdatedAt'], ['appliedAt', 'AppliedAt'], ['payoutId', 'PayoutID']],
  // Invitations from a sponsor (2.5.0). The link token is stored only as a hash. Name and email of an
  // unused invitation are erased CONFIG.ERASE_INVITES_AFTER_DAYS after it ends (ErasedAt is then set).
  Invites: [['id', 'InviteID'], ['tokenHash', 'TokenHash'], ['email', 'InviteeEmail'], ['name', 'InviteeName'],
            ['sponsor', 'SponsorEmail'], ['createdAt', 'CreatedAt'], ['expiresAt', 'ExpiresAt'], ['status', 'Status'],
            ['usedAt', 'UsedAt'], ['endedAt', 'EndedAt'], ['erasedAt', 'ErasedAt']],
  // Append-only: the code only ever adds rows here. Keep the sheet shared with the owner account only.
  AuditLog: [['id', 'EntryID'], ['at', 'Timestamp'], ['actor', 'Actor'], ['action', 'Action'],
             ['target', 'Target'], ['details', 'Details']]
};

// Extra header spellings accepted for a column (compared lower-case, letters/digits only).
// The schema label is always tried first, so an alias only applies when the label is absent.
// These cover the column names used by the original portal build (for example PasswordHash).
const ALIASES = {
  cycle: ['cyclenumber', 'position', 'lootposition', 'slotposition'],
  mustChange: ['mustchange'],
  signupAt: ['signupdate', 'signedup'],
  hash: ['passwordhash'],
  token: ['sessiontoken'],
  expiry: ['tokenexpiry'],
  id: ['id', 'messageid'],
  sender: ['senderemail'],
  recipients: ['recipientemails'],
  body: ['messagebody'],
  name: ['kinname', 'fullname'],
  linkedEmails: ['linkedemails', 'linked_emails', 'linkedaccounts'],
  activePod: ['activepod', 'currentpod'],
  advanceAmount: ['advanceretained', 'advanceamount', 'advance'],
  contributionOffset: ['contributionoffset', 'selfoffset', 'offsetamount']
};

// Records written before pods existed have a blank PodName; they belong to the legacy pod
function recPod_(v) { return clean_(v) || CONFIG.LEGACY_POD; }

const STATUS = {
  POD_OPEN: 'OPEN', POD_FULL: 'CLOSED', POD_ACTIVE: 'ACTIVE',
  PAY_PENDING: 'Posted - awaiting delivery', PAY_DELIVERED: 'Delivered',
  SWAP_PENDING: 'PENDING', SWAP_ACCEPTED: 'ACCEPTED', SWAP_DECLINED: 'DECLINED', SWAP_CANCELLED: 'CANCELLED',
  PROP_OPEN: 'OPEN', PROP_CLOSED: 'CLOSED',
  ROLE_ADMIN: 'Admin', ROLE_MEMBER: 'Member', ROLE_REMOVED: 'Removed',
  ROLE_PENDING: 'Pending', ROLE_REJECTED: 'Rejected',
  PO_AWAITING: 'Awaiting confirmation', PO_CONFIRMED: 'Confirmed by member', PO_DISPUTED: 'Problem reported',
  PO_ADMIN_CONFIRMED: 'Confirmed by admin call', PO_RESOLVED: 'Resolved',
  INV_OPEN: 'Open', INV_USED: 'Used', INV_CANCELLED: 'Cancelled', INV_EXPIRED: 'Expired', INV_SUPERSEDED: 'Superseded'
};

// ---------------------------------------------------------------------------
// 3. WEB APP ENTRY POINT
// ---------------------------------------------------------------------------
function cachedExecUrl_() {
  try {
    const u = ScriptApp.getService().getUrl() || '';
    return u.replace(/\/dev(\?.*)?$/i, '/exec');
  } catch (e) { return ''; }
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  const t = HtmlService.createTemplateFromFile('Index');
  t.resetToken = p.resetToken ? String(p.resetToken).replace(/[^A-Za-z0-9-]/g, '').slice(0, 64) : '';
  t.inviteToken = p.invite ? String(p.invite).replace(/[^A-Za-z0-9]/g, '').slice(0, 80) : '';
  t.notice = p.verify ? verifyEmailLink_(String(p.verify).replace(/[^A-Za-z0-9-]/g, '').slice(0, 64)) : '';
  t.frameGuard = CONFIG.FRAME_GUARD ? '1' : '';
  t.siteUrl = clean_(CONFIG.SITE_URL);
  t.execUrl = cachedExecUrl_();   // the full-screen link offered to phones inside the Google Site
  return t.evaluate()
    .setTitle(CONFIG.APP_NAME)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(CONFIG.ALLOW_EMBED ? HtmlService.XFrameOptionsMode.ALLOWALL : HtmlService.XFrameOptionsMode.DEFAULT);
}

// ---------------------------------------------------------------------------
// 4. DATA ACCESS LAYER  (one read per sheet per request, batched writes)
// ---------------------------------------------------------------------------
let MEMO_ = {};   // per-request cache: sheet tables plus derived indexes (keys starting with _)

function norm_(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, ''); }

function getSpreadsheet_() {
  if (MEMO_._ss) return MEMO_._ss;
  let ss = null;
  if (CONFIG.SPREADSHEET_ID && String(CONFIG.SPREADSHEET_ID).trim()) {
    try { ss = SpreadsheetApp.openById(String(CONFIG.SPREADSHEET_ID).trim()); } catch (e) { console.warn('openById failed: ' + e.message); }
  }
  if (!ss) {
    try {
      const prop = propsGet_('SPREADSHEET_ID');
      if (prop && String(prop).trim()) ss = SpreadsheetApp.openById(String(prop).trim());
    } catch (e) { /* ignore */ }
  }
  if (!ss) {
    try {
      const active = SpreadsheetApp.getActiveSpreadsheet();
      if (active) ss = active;
    } catch (e) { /* ignore */ }
  }
  if (ss) { MEMO_._ss = ss; return ss; }
  fail_('Live Google Sheet could not be opened. Please set SPREADSHEET_ID in CONFIG or Script Properties.');
}

function table_(name, tailRows) {
  if (MEMO_[name] && (!MEMO_[name].tailOnly || tailRows != null)) return MEMO_[name];
  MEMO_._stage = 'table:' + name;
  const schema = SCHEMAS[name];
  const ss = getSpreadsheet_();
  if (!MEMO_._sheets) {
    MEMO_._sheets = {};
    if (typeof ss.getSheets === 'function') {
      ss.getSheets().forEach(s => { MEMO_._sheets[s.getName()] = s; });
    }
  }
  let sh = MEMO_._sheets[name] || ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, schema.length).setValues([schema.map(s => s[1])]);
    sh.setFrozenRows(1);
    MEMO_._sheets[name] = sh;
  }
  let headers = [], values = [], startRow = 2;
  const partial = tailRows != null && typeof sh.getLastRow === 'function' && typeof sh.getLastColumn === 'function';
  if (partial) {
    const lastRow = sh.getLastRow();
    const lastCol = sh.getLastColumn();
    headers = (lastRow >= 1 && lastCol >= 1)
      ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim())
      : [];
    if (tailRows > 0 && lastRow > 1) {
      const count = Math.min(tailRows, lastRow - 1);
      startRow = lastRow - count + 1;
      values = sh.getRange(startRow, 1, count, headers.length).getValues();
    }
  } else if (typeof sh.getDataRange === 'function') {
    const grid = sh.getDataRange().getValues();
    const nonEmpty = grid.length > 1 || (grid.length === 1 && grid[0].some(c => String(c).trim() !== ''));
    if (nonEmpty) {
      headers = grid[0].map(h => String(h).trim());
      values = grid.slice(1);
    }
  } else {
    const lastRow = sh.getLastRow();
    const lastCol = sh.getLastColumn();
    headers = (lastRow >= 1 && lastCol >= 1)
      ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim())
      : [];
    values = lastRow > 1 ? sh.getRange(2, 1, lastRow - 1, headers.length).getValues() : [];
  }
  const normed = headers.map(norm_);
  const col = {};
  let headerChanged = false;

  schema.forEach(([key, label], pos) => {
    const candidates = [norm_(label)].concat(ALIASES[key] || []);
    let idx = -1;
    for (let i = 0; i < candidates.length && idx < 0; i++) idx = normed.indexOf(candidates[i]);
    if (idx < 0) {
      // Older versions wrote this field into its default position without a header.
      // Claim that column if its header is blank, otherwise add a new column.
      if (pos < headers.length && headers[pos] === '') idx = pos;
      else { idx = headers.length; headers.push(''); normed.push(''); }
      headers[idx] = label;
      normed[idx] = norm_(label);
      headerChanged = true;
    }
    col[key] = idx;
  });

  if (headerChanged) sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  const width = headers.length;
  if (values.length && values[0].length < width) {
    values.forEach(r => { while (r.length < width) r.push(''); });
  }
  const t = {
    name: name, sh: sh, col: col, width: width, headers: headers,
    tailOnly: !!partial,
    rows: values.map((v, i) => ({ r: i + startRow, v: v })),
    dirty: [], adds: []
  };
  MEMO_[name] = t;
  return t;
}

// Any change to a table drops the indexes built from it
function invalidate_(name) {
  if (name === 'Users') { delete MEMO_._users; delete MEMO_._members; delete MEMO_._byKey; delete MEMO_._orderedPod; }
  if (name === 'Savings') { delete MEMO_._savings; delete MEMO_._orderedPod; }
}

// Sheets parses written strings like typed input: "0241234567" loses its zero,
// "+233..." becomes a number, "=..." becomes a formula. A leading apostrophe
// stores the value as plain text and is not part of the value read back.
function sheetSafe_(v) {
  return (typeof v === 'string' && /^[=+\-@0-9]/.test(v)) ? "'" + v : v;
}

function get_(t, row, key) { const i = t.col[key]; return (i == null || !row) ? '' : row.v[i]; }

function set_(t, row, key, val) {
  row.v[t.col[key]] = val;
  if (row.r && t.dirty.indexOf(row) < 0) t.dirty.push(row);
  invalidate_(t.name);
}

function add_(t, obj) {
  const v = new Array(t.width).fill('');
  Object.keys(obj).forEach(k => { if (t.col[k] != null) v[t.col[k]] = obj[k]; });
  const row = { r: 0, v: v };
  t.rows.push(row);
  t.adds.push(row);
  invalidate_(t.name);
  return row;
}

function flush_() {
  Object.keys(MEMO_).forEach(name => {
    if (name.charAt(0) === '_') return;
    const t = MEMO_[name];
    t.dirty.forEach(row => t.sh.getRange(row.r, 1, 1, t.width).setValues([row.v.map(sheetSafe_)]));
    t.dirty = [];
    if (t.adds.length) {
      const start = t.sh.getLastRow() + 1;
      t.sh.getRange(start, 1, t.adds.length, t.width).setValues(t.adds.map(r => r.v.map(sheetSafe_)));
      t.adds.forEach((r, i) => { r.r = start + i; });
      t.adds = [];
    }
  });
}

function deleteRows_(t, rows) {
  if (!rows.length) return;
  flush_();
  rows.map(r => r.r).filter(Boolean).sort((a, b) => b - a).forEach(r => t.sh.deleteRow(r));
  delete MEMO_[t.name];
  invalidate_(t.name);
}

/**
 * Every public function goes through run_. It resets the per-request cache,
 * optionally takes the script lock, writes all changes in one pass, and turns
 * exceptions into { ok:false, error }. With dash set, the reply also carries the
 * refreshed dashboard so the page needs one round trip per action, not two.
 * dash: a token string, or true to use the token the action returned.
 */
function run_(fn, needsLock, dash) {
  MEMO_ = { _stage: 'init' };
  let lock = null;
  try {
    if (needsLock) { MEMO_._stage = 'lock'; lock = LockService.getScriptLock(); lock.waitLock(20000); }
    MEMO_._stage = 'action';
    const out = Object.assign({ ok: true }, fn() || {});
    MEMO_._stage = 'flush';
    flush_();
    if (lock) { lock.releaseLock(); lock = null; }
    const tok = dash === true ? out.token : dash;
    if (tok && !out.needsConfirm) {
      MEMO_._stage = 'dashboard';
      if (dash === true) {
        try { out.dashboard = dashboard_(tok); }
        catch (dashErr) { console.warn('Deferred login dashboard load (' + MEMO_._stage + '): ' + dashErr.message); }
      } else {
        out.dashboard = dashboard_(tok);
      }
    }
    return JSON.parse(JSON.stringify(out));   // Dates become strings: google.script.run cannot return Date
  } catch (e) {
    const msg = String((e && e.message) || e);
    const auth = msg.indexOf('AUTH:') === 0;
    const step = MEMO_._stage ? ' [step: ' + MEMO_._stage + ']' : '';
    if (!auth && !(e && e.userFacing)) console.error((e && e.stack ? e.stack : msg) + step);
    const outErr = (!auth && !(e && e.userFacing) && MEMO_._stage) ? (msg + step) : msg.replace(/^AUTH:/, '');
    return { ok: false, auth: auth, error: outErr };
  } finally {
    if (lock) lock.releaseLock();
  }
}

function fail_(msg) { const e = new Error(msg); e.userFacing = true; throw e; }

// ---------------------------------------------------------------------------
// 5. SMALL HELPERS
// ---------------------------------------------------------------------------
function clean_(v) { return String(v == null ? '' : v).trim(); }
function lower_(v) { return clean_(v).toLowerCase(); }
function text_(v, max) { return clean_(v).slice(0, max); }
function num_(v) { const n = Number(String(v == null ? '' : v).replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : 0; }
function isDate_(v) { return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime()); }
function tz_() { return Session.getScriptTimeZone() || 'Africa/Accra'; }
function fmt_(v) { return isDate_(v) ? Utilities.formatDate(v, tz_(), 'd MMM yyyy') : clean_(v); }
function fmtTime_(v) { return isDate_(v) ? Utilities.formatDate(v, tz_(), 'd MMM yyyy, HH:mm') : clean_(v); }
function iso_(v) { return isDate_(v) ? Utilities.formatDate(v, tz_(), 'yyyy-MM-dd') : ''; }
function uuid_() { return Utilities.getUuid(); }
function randomPassword_() { return Utilities.getUuid().replace(/-/g, '').slice(0, 10); }
function validEmail_(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 120; }
function money_(n) { return CONFIG.CURRENCY + ' ' + Number(n || 0).toLocaleString(); }
function props_() { return PropertiesService.getScriptProperties(); }
function cache_() { return CacheService.getScriptCache(); }

// Reads all Script Properties once per request; only retries if the first call failed quickly.
function allProps_() {
  if (MEMO_._allProps !== undefined) return MEMO_._allProps;
  MEMO_._stage = 'props';
  const p = props_();
  MEMO_._propsReadError = false;
  if (typeof p.getProperties !== 'function') { MEMO_._allProps = null; return null; }
  for (let i = 0; i < 2; i++) {
    const t0 = Date.now();
    try { MEMO_._allProps = p.getProperties() || {}; MEMO_._propsReadError = false; return MEMO_._allProps; }
    catch (e) {
      MEMO_._propsReadError = true;
      console.warn('Properties read attempt ' + (i + 1) + ' failed: ' + e.message);
      if (i > 0 || (Date.now() - t0) >= 2500) break;
      if (typeof Utilities !== 'undefined' && typeof Utilities.sleep === 'function') Utilities.sleep(200);
    }
  }
  MEMO_._allProps = null;
  return null;
}

function propsGet_(key) {
  const all = allProps_();
  if (all) return all[key] != null ? all[key] : null;
  MEMO_._stage = 'prop:' + key;
  for (let i = 0; i < 2; i++) {
    const t0 = Date.now();
    try { MEMO_._propsReadError = false; return props_().getProperty(key); }
    catch (e) {
      MEMO_._propsReadError = true;
      console.warn('Property ' + key + ' read failed: ' + e.message);
      if (i > 0 || (Date.now() - t0) >= 2500) break;
      if (typeof Utilities !== 'undefined' && typeof Utilities.sleep === 'function') Utilities.sleep(200);
    }
  }
  return null;
}

function propsGetStrict_(key) {
  const v = propsGet_(key);
  if (v == null && MEMO_._propsReadError) {
    fail_('Temporary server error reading security configuration. Please try again in a moment.');
  }
  return v;
}

function propsSet_(key, val) {
  const s = String(val);
  if (MEMO_._allProps) MEMO_._allProps[key] = s;
  props_().setProperty(key, s);
}

function propsDelete_(key) {
  if (MEMO_._allProps) delete MEMO_._allProps[key];
  if (typeof props_().deleteProperty === 'function') props_().deleteProperty(key);
}

function cacheGet_(key) {
  if (!MEMO_._cache) MEMO_._cache = {};
  if (key in MEMO_._cache) return MEMO_._cache[key];
  if (MEMO_._cacheBroken) return null;
  MEMO_._stage = 'cache:get:' + key;
  const t0 = Date.now();
  try {
    const v = cache_().get(key);
    if ((Date.now() - t0) >= 2500) MEMO_._cacheBroken = true;
    MEMO_._cache[key] = v != null ? v : null;
    return MEMO_._cache[key];
  } catch (e) {
    MEMO_._cacheBroken = true;
    console.warn('Cache get failed (' + key + '): ' + e.message);
    return null;
  }
}

function cacheGetAll_(keys) {
  if (!MEMO_._cache) MEMO_._cache = {};
  if (MEMO_._cacheBroken) return;
  const missing = keys.filter(k => !(k in MEMO_._cache));
  if (!missing.length) return;
  MEMO_._stage = 'cache:getAll';
  const t0 = Date.now();
  try {
    const c = cache_();
    if (typeof c.getAll === 'function') {
      const res = c.getAll(missing) || {};
      if ((Date.now() - t0) >= 2500) MEMO_._cacheBroken = true;
      missing.forEach(k => { MEMO_._cache[k] = res[k] != null ? res[k] : null; });
    } else {
      missing.forEach(k => { const v = c.get(k); MEMO_._cache[k] = v != null ? v : null; });
    }
  } catch (e) {
    MEMO_._cacheBroken = true;
    console.warn('Cache getAll failed: ' + e.message);
    missing.forEach(k => { MEMO_._cache[k] = null; });
  }
}

function cachePut_(key, val, sec) {
  if (!MEMO_._cache) MEMO_._cache = {};
  MEMO_._cache[key] = String(val);
  if (MEMO_._cacheBroken) return;
  MEMO_._stage = 'cache:put:' + key;
  try { cache_().put(key, String(val), sec); }
  catch (e) { MEMO_._cacheBroken = true; console.warn('Cache put failed (' + key + '): ' + e.message); }
}

function cacheRemove_(key) {
  if (MEMO_._cache) delete MEMO_._cache[key];
  if (MEMO_._cacheBroken) return;
  MEMO_._stage = 'cache:remove:' + key;
  try { cache_().remove(key); }
  catch (e) { MEMO_._cacheBroken = true; console.warn('Cache remove failed (' + key + '): ' + e.message); }
}

function parseDay_(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean_(s));
  if (!m) fail_('Please pick a valid date.');
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
}

function hex_(bytes) { return bytes.map(b => (b < 0 ? b + 256 : b).toString(16).padStart(2, '0')).join(''); }

// Legacy (2.0.0 and earlier) password hash, and the session-token hash
function hash_(password, salt) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    String(password) + String(salt), Utilities.Charset.UTF_8));
}

// Secret kept in Script Properties, never in the sheet. A copied sheet alone is not
// enough to test password guesses. Do not delete it: every v2 password depends on it.
function pepper_() {
  if (MEMO_._pepper) return MEMO_._pepper;
  let v = propsGetStrict_('PASSWORD_PEPPER');
  if (!v) { v = uuid_() + uuid_(); propsSet_('PASSWORD_PEPPER', v); }
  MEMO_._pepper = v;
  return v;
}

function hashV2_(password, salt) {
  return 'v2$' + hex_(Utilities.computeHmacSha256Signature(String(password) + String(salt), pepper_(), Utilities.Charset.UTF_8));
}

// v3: the v2 value run through further HMAC rounds, so each guess costs more. Format v3$<rounds>$<hex>
function hashV3_(password, salt, rounds) {
  let h = hashV2_(password, salt);
  const key = pepper_();
  for (let i = 0; i < rounds; i++) {
    h = hex_(Utilities.computeHmacSha256Signature(h + String(salt) + i, key, Utilities.Charset.UTF_8));
  }
  return 'v3$' + rounds + '$' + h;
}

function hmacHash_(purpose, value) {
  return hex_(Utilities.computeHmacSha256Signature(String(purpose) + ':' + String(value), pepper_(), Utilities.Charset.UTF_8));
}

function tokenHash_(token) { return 't2$' + hmacHash_('session', token); }
function legacyTokenHash_(token) { return 't$' + hash_(token, 'session'); }

function newSalt_() { return 's' + uuid_().replace(/-/g, '').slice(0, 11); }

function setPassword_(U, row, password) {
  const salt = newSalt_();
  set_(U, row, 'salt', salt);
  set_(U, row, 'hash', hashV3_(password, salt, CONFIG.HASH_ROUNDS));
}

// Checks a password; upgrades a legacy or v2 hash (or one with fewer rounds) to current v3 on success
function verifyPassword_(U, row, password) {
  const salt = clean_(get_(U, row, 'salt'));
  const stored = clean_(get_(U, row, 'hash'));
  if (!salt || !stored || !password) return false;
  let ok, current = false;
  const m3 = /^v3\$(\d+)\$/.exec(stored);
  if (m3) { ok = hashV3_(password, salt, Number(m3[1])) === stored; current = Number(m3[1]) === CONFIG.HASH_ROUNDS; }
  else if (stored.indexOf('v2$') === 0) ok = hashV2_(password, salt) === stored;
  else ok = hash_(password, salt) === stored;
  if (ok && !current) setPassword_(U, row, password);
  return ok;
}

function hashKind_(stored) {
  stored = clean_(stored);
  return stored.indexOf('v3$') === 0 ? 'v3' : stored.indexOf('v2$') === 0 ? 'v2' : stored ? 'legacy' : 'none';
}

// Opaque, stable id for a member. Other members' browsers get this, never the email address.
function memberKey_(email) {
  const e = lower_(email);
  if (!MEMO_._keys) MEMO_._keys = {};
  if (MEMO_._keys[e]) return MEMO_._keys[e];
  const k = 'm' + hex_(Utilities.computeHmacSha256Signature('member-key:' + e, pepper_(), Utilities.Charset.UTF_8)).slice(0, 16);
  MEMO_._keys[e] = k;
  return k;
}

// Accepts a member key (or, for older pages and admin tools, an email) and returns the user view
function resolve_(keyOrEmail) {
  const k = lower_(keyOrEmail);
  if (!k) return null;
  users_();
  return MEMO_._byKey[k] || users_()[k] || null;
}

// Append-only audit trail. Never reads historical rows just to append a new entry.
function audit_(actor, action, target, details) {
  add_(table_('AuditLog', 0), { id: uuid_(), at: new Date(), actor: lower_(actor) || 'system', action: action,
                             target: lower_(target), details: text_(details, 500) });
}

// Maintenance functions run from the Apps Script editor only. A web-app visitor calling them
// through google.script.run is not signed in to Google as the admin, so this refuses them.
function requireEditor_() {
  const raw = clean_(propsGet_('MAINTENANCE_UNTIL'));
  let until = null;
  if (raw) { try { until = Utilities.parseDate(raw, tz_(), 'yyyy-MM-dd HH:mm'); } catch (e) { until = null; } }
  const now = Date.now();
  if (!until || until.getTime() <= now || until.getTime() > now + 24 * 3600 * 1000) {
    const e = new Error('Maintenance is switched off. Set MAINTENANCE_UNTIL in Project Settings > Script Properties.');
    e.userFacing = true;
    throw e;
  }
}

// Runs a maintenance function body, and returns the refusal as text instead of throwing
function editorOnly_(fn) {
  try { requireEditor_(); } catch (e) { console.warn(e.message); return { ok: false, error: e.message }; }
  return fn();
}

function checkNewPassword_(p) {
  if (String(p || '').length < CONFIG.MIN_PASSWORD_LENGTH) {
    fail_('Password must be at least ' + CONFIG.MIN_PASSWORD_LENGTH + ' characters.');
  }
  if (String(p).length > 200) fail_('Password is too long.');
}

function lastDay_(d) { return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); }

// anchorDay = the start date's day of month, so Monthly never drifts (31 Jan -> 28 Feb -> 31 Mar)
function nextPayout_(d, frequency, anchorDay) {
  const x = new Date(d.getTime());
  if (frequency === 'Bi-weekly') { x.setDate(x.getDate() + 14); return x; }
  if (frequency === 'Monthly') {
    const day = anchorDay || x.getDate();
    x.setDate(1); x.setMonth(x.getMonth() + 1);
    x.setDate(Math.min(day, lastDay_(x)));
    return x;
  }
  // Semi-monthly: the 15th and the 30th (or last day of a shorter month)
  const monthEnd = Math.min(30, lastDay_(x));
  const day = x.getDate();
  if (day < 15) x.setDate(15);
  else if (day < monthEnd) x.setDate(monthEnd);
  else { x.setDate(1); x.setMonth(x.getMonth() + 1); x.setDate(15); }
  return x;
}

function payoutDates_(start, frequency, count) {
  const out = [new Date(start.getTime())];
  for (let i = 1; i < count; i++) out.push(nextPayout_(out[i - 1], frequency, start.getDate()));
  return out;
}

// ---------------------------------------------------------------------------
// 6. USERS, SESSIONS, PODS  (indexed once per request)
// ---------------------------------------------------------------------------
function isAdminRow_(U, row) {
  return lower_(get_(U, row, 'role')) === 'admin' || lower_(get_(U, row, 'email')) === lower_(CONFIG.ADMIN_EMAIL);
}
function isRemovedRow_(U, row) { return !isAdminRow_(U, row) && lower_(get_(U, row, 'role')) === 'removed'; }
function isPendingRow_(U, row) { return !isAdminRow_(U, row) && lower_(get_(U, row, 'role')) === 'pending'; }
function isRejectedRow_(U, row) { return !isAdminRow_(U, row) && lower_(get_(U, row, 'role')) === 'rejected'; }

function podOf_(U, row) {
  if (isAdminRow_(U, row)) return '';
  return clean_(get_(U, row, 'podName')) || CONFIG.LEGACY_POD;
}

function userView_(row) {
  const U = table_('Users');
  const admin = isAdminRow_(U, row), removed = isRemovedRow_(U, row);
  const pending = isPendingRow_(U, row), rejected = isRejectedRow_(U, row);
  const email = lower_(get_(U, row, 'email'));
  return {
    email: email, key: memberKey_(email), memberId: clean_(get_(U, row, 'memberId')), name: clean_(get_(U, row, 'name')) || email, phone: clean_(get_(U, row, 'phone')),
    role: admin ? STATUS.ROLE_ADMIN : removed ? STATUS.ROLE_REMOVED : pending ? STATUS.ROLE_PENDING
        : rejected ? STATUS.ROLE_REJECTED : STATUS.ROLE_MEMBER,
    isAdmin: admin, removed: removed, pending: pending, rejected: rejected,
    inactive: removed || pending || rejected,
    pod: (pending || rejected) ? '' : podOf_(U, row), row: row,
    linkedEmails: clean_(get_(U, row, 'linkedEmails')),
    activePod: clean_(get_(U, row, 'activePod')),
    pendingPhone: clean_(get_(U, row, 'pendingPhone')), pendingPhoneAt: fmtTime_(get_(U, row, 'pendingPhoneAt')),
    agreed: !termsNeedSign_(get_(U, row, 'termsVersion')) && !bylawsNeedSign_(bylawsVerOf_(U, row)),
    bylawsVer: bylawsVerOf_(U, row),
    termsAt: fmtTime_(get_(U, row, 'termsAt')), termsVer: clean_(get_(U, row, 'termsVersion')),
    bylawsAt: fmtTime_(get_(U, row, 'bylawsAt')), promptedAt: fmtTime_(get_(U, row, 'agReminderAt')),
    bylawsSource: clean_(get_(U, row, 'bylawsSource')),
    sponsor: lower_(get_(U, row, 'sponsor')), reviewUntil: isDate_(get_(U, row, 'reviewUntil')) ? get_(U, row, 'reviewUntil') : null
  };
}

// { email -> view } for every account, including admins and removed members
function users_() {
  if (!MEMO_._users) {
    const U = table_('Users');
    const map = {}, byKey = {};
    U.rows.forEach(r => {
      const e = lower_(get_(U, r, 'email'));
      if (e && !map[e]) { map[e] = userView_(r); byKey[map[e].key] = map[e]; }
    });
    MEMO_._users = map;
    MEMO_._byKey = byKey;
  }
  return MEMO_._users;
}

function findUser_(email) { const u = users_()[lower_(email)]; return u ? u.row : null; }

// Active pod members only (no admins, no removed members)
function members_() {
  if (!MEMO_._members) {
    const all = users_();
    MEMO_._members = Object.keys(all).map(k => all[k]).filter(u => !u.isAdmin && !u.inactive);
  }
  return MEMO_._members;
}

function admins_() { const all = users_(); return Object.keys(all).map(k => all[k]).filter(u => u.isAdmin); }

// ---------------------------------------------------------------------------
// MULTI-POD & LINKED ACCOUNTS HELPERS
// ---------------------------------------------------------------------------
function isActiveMemberRow_(U, r) {
  return !!(r && !isAdminRow_(U, r) && !isRemovedRow_(U, r) && !isPendingRow_(U, r) && !isRejectedRow_(U, r));
}

function getLinkedEmailsCluster_(email) {
  email = lower_(clean_(email));
  if (!email) return [];
  const U = table_('Users');
  const first = findUser_(email);
  if (!isActiveMemberRow_(U, first)) return [];
  const seen = {};
  seen[email] = true;
  const queue = [email];
  while (queue.length > 0) {
    const cur = queue.shift();
    const r = findUser_(cur);
    if (isActiveMemberRow_(U, r)) {
      const linked = clean_(get_(U, r, 'linkedEmails')).split(',').map(lower_).filter(Boolean);
      linked.forEach(e => {
        if (!seen[e] && isActiveMemberRow_(U, findUser_(e))) {
          seen[e] = true;
          queue.push(e);
        }
      });
    }
  }
  return Object.keys(seen);
}

function getUserPodsList_(loginEmail, activePodName) {
  const cluster = getLinkedEmailsCluster_(loginEmail);
  const S = table_('Savings');
  const P = ensurePods_();
  const counts = podCounts_();
  const U = table_('Users');
  const activeSet = {};
  cluster.forEach(e => { activeSet[e] = true; });
  const list = [];
  const seenPods = {};

  // 1. Pods found in Savings for active accounts in this member's cluster
  S.rows.forEach(r => {
    const e = lower_(get_(S, r, 'email'));
    if (activeSet[e]) {
      const p = clean_(get_(S, r, 'podName')) || CONFIG.LEGACY_POD;
      const pKey = lower_(p);
      if (!seenPods[pKey]) {
        seenPods[pKey] = true;
        const pr = findPod_(p);
        const slot = num_(get_(S, r, 'cycle')) || null;
        const d = get_(S, r, 'payoutDate');
        const payoutAmt = num_(get_(S, r, 'payoutAmount')) || (pr ? num_(get_(P, pr, 'payoutAmount')) : CONFIG.DEFAULT_PAYOUT);
        list.push({
          name: p,
          email: e,
          slot: slot,
          maxSlots: CONFIG.MAX_POD_SIZE,
          payoutDate: fmt_(d) || 'Pending',
          payoutAmount: payoutAmt,
          status: pr ? clean_(get_(P, pr, 'status')).toUpperCase() : STATUS.POD_OPEN,
          round: pr ? (num_(get_(P, pr, 'round')) || 1) : 1,
          memberCount: counts[p] || 0
        });
      }
    }
  });

  // 2. Pods found directly on active Users rows (for primary pod if not yet in Savings)
  cluster.forEach(e => {
    const r = findUser_(e);
    if (isActiveMemberRow_(U, r)) {
      const p = podOf_(U, r);
      const pKey = lower_(p);
      if (p && !seenPods[pKey]) {
        seenPods[pKey] = true;
        const pr = findPod_(p);
        list.push({
          name: p,
          email: e,
          slot: null,
          maxSlots: CONFIG.MAX_POD_SIZE,
          payoutDate: 'Pending',
          payoutAmount: pr ? num_(get_(P, pr, 'payoutAmount')) : CONFIG.DEFAULT_PAYOUT,
          status: pr ? clean_(get_(P, pr, 'status')).toUpperCase() : STATUS.POD_OPEN,
          round: pr ? (num_(get_(P, pr, 'round')) || 1) : 1,
          memberCount: counts[p] || 0
        });
      }
    }
  });

  // Mark which pod is active
  list.forEach(item => {
    item.active = lower_(item.name) === lower_(activePodName || '');
  });

  return list;
}

function getLinkedAccountsList_(loginEmail) {
  const primary = lower_(loginEmail);
  const cluster = getLinkedEmailsCluster_(primary).filter(e => e !== primary);
  const U = table_('Users');
  return cluster.map(e => {
    const r = findUser_(e);
    return {
      email: e,
      name: r ? clean_(get_(U, r, 'name')) : e,
      pod: r ? podOf_(U, r) : ''
    };
  });
}

// allowMustChange: only the dashboard and changePassword accept a session that still
// holds a temporary password. Everything else refuses it on the server.
function session_(token, allowMustChange) {
  if (!token) throw new Error('AUTH:Please sign in.');
  const U = table_('Users');
  const th = tokenHash_(token);
  const thLegacy = legacyTokenHash_(token);
  const sessionRow = U.rows.find(r => {
    const stored = String(get_(U, r, 'token'));
    return stored === th || stored === thLegacy;
  });
  if (!sessionRow) throw new Error('AUTH:Your session has ended. Please sign in again.');
  const exp = get_(U, sessionRow, 'expiry');
  const expDate = isDate_(exp) ? exp : new Date(exp);
  if (!exp || isNaN(expDate.getTime()) || expDate < new Date()) {
    throw new Error('AUTH:Your session has expired. Please sign in again.');
  }
  const sessionMe = userView_(sessionRow);
  if (sessionMe.removed) throw new Error('AUTH:This account has been removed from the group. Contact the Board Admin.');
  if (sessionMe.pending || sessionMe.rejected) throw new Error('AUTH:This account is not an active member account.');
  sessionMe.mustChange = String(get_(U, sessionRow, 'mustChange')).toUpperCase() === 'TRUE';
  if (sessionMe.mustChange && !allowMustChange) fail_('Please choose a new password first.');

  if (sessionMe.isAdmin) {
    sessionMe.loginEmail = sessionMe.email;
    sessionMe.sessionToken = token;
    sessionMe.sessionRow = sessionRow;
    return sessionMe;
  }

  // Determine active pod from cache or stored preference
  const loginEmail = lower_(sessionMe.email);
  let activePod = clean_(cacheGet_('ap:' + th));
  if (!activePod) activePod = clean_(get_(U, sessionRow, 'activePod'));

  const userPods = getUserPodsList_(loginEmail, activePod);
  const hasActive = userPods.some(p => lower_(p.name) === lower_(activePod));
  if (!hasActive) {
    activePod = userPods.length ? userPods[0].name : (sessionMe.pod || CONFIG.LEGACY_POD);
  }

  // Resolve effective identity for the active pod; fall back cleanly if linked row became inactive
  const podEntry = userPods.find(p => lower_(p.name) === lower_(activePod));
  const candidateEmail = podEntry ? podEntry.email : loginEmail;
  const candidateRow = findUser_(candidateEmail);
  const useSessionRow = !isActiveMemberRow_(U, candidateRow);
  const effectiveRow = useSessionRow ? sessionRow : candidateRow;
  if (useSessionRow) activePod = sessionMe.pod || CONFIG.LEGACY_POD;
  const me = userView_(effectiveRow);

  me.loginEmail = loginEmail;
  me.sessionToken = token;
  me.sessionRow = sessionRow;
  me.activePod = activePod;
  me.pod = activePod;
  me.mustChange = sessionMe.mustChange;
  me.availablePods = getUserPodsList_(loginEmail, activePod);
  me.linkedAccounts = getLinkedAccountsList_(loginEmail);
  return me;
}

function startSession_(U, row) {
  const token = uuid_() + uuid_();
  set_(U, row, 'token', tokenHash_(token));
  set_(U, row, 'expiry', new Date(Date.now() + CONFIG.SESSION_HOURS * 3600 * 1000));
  return token;
}

function requireAdmin_(token) {
  const me = session_(token);
  if (!me.isAdmin) fail_('Only the Board Admin can do that.');
  return me;
}

function requireMember_(token) {
  const me = session_(token);
  if (me.isAdmin) fail_('This action is for pod members. Admins manage it from the Admin Console.');
  return me;
}

function ensurePods_() {
  const P = table_('Pods');
  if (!P.rows.length) {
    const alphaCount = members_().filter(m => m.pod === CONFIG.LEGACY_POD).length;
    add_(P, { podId: uuid_(), podName: CONFIG.LEGACY_POD, status: STATUS.POD_FULL, memberCount: alphaCount,
              dateCreated: new Date(), frequency: 'Semi-monthly', payoutAmount: CONFIG.DEFAULT_PAYOUT, round: 1 });
    add_(P, { podId: uuid_(), podName: 'Beta Pod', status: STATUS.POD_OPEN, memberCount: 0,
              dateCreated: new Date(), frequency: 'Semi-monthly', payoutAmount: CONFIG.DEFAULT_PAYOUT, round: 1 });
  }
  return P;
}

function findPod_(name) {
  const P = ensurePods_();
  const n = lower_(name);
  return P.rows.find(r => lower_(get_(P, r, 'podName')) === n) || null;
}

function podRound_(podName) {
  const P = ensurePods_();
  const r = findPod_(podName);
  return r ? (num_(get_(P, r, 'round')) || 1) : 1;
}

function getAllSharedSlots_() {
  if (MEMO_._sharedSlots) return MEMO_._sharedSlots;
  let store = {};
  try {
    const prop = propsGet_('SHARED_SLOTS');
    if (prop) store = JSON.parse(prop) || {};
  } catch (e) { store = {}; }
  if (CONFIG.SHARED_SLOTS) {
    Object.keys(CONFIG.SHARED_SLOTS).forEach(pod => {
      if (!store[pod] || !store[pod].length) {
        store[pod] = CONFIG.SHARED_SLOTS[pod];
      }
    });
  }
  MEMO_._sharedSlots = store;
  return store;
}

function getSharedSlots_(podName) {
  const all = getAllSharedSlots_();
  return Array.isArray(all[podName]) ? all[podName] : [];
}

function isSharedMember_(podName, email) {
  const normEmail = lower_(email);
  if (!normEmail) return { isShared: false };
  const list = getSharedSlots_(podName);
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    const p1 = lower_(s.primaryEmail);
    const p2 = lower_(s.partnerEmail);
    if (normEmail === p1) {
      const u2 = users_()[p2];
      return {
        isShared: true,
        slot: s.slot,
        role: 'primary',
        isPrimary: true,
        isPartner: false,
        partnerEmail: p2,
        partnerName: u2 ? u2.name : p2,
        contribution: num_(s.primaryContribution) || 500,
        payout: num_(s.primaryPayout) || 3000
      };
    }
    if (normEmail === p2) {
      const u1 = users_()[p1];
      const podMems = orderedPodMembers_(podName);
      const hasOwnSlot = podMems.some(m => lower_(m.email) === p2);
      const partnerShare = num_(s.partnerContribution) || 500;
      // If partner is an active member with their own slot, they contribute 1,000 for their own slot + 500 for the shared slot = 1,500
      const totalContrib = hasOwnSlot ? (1000 + partnerShare) : partnerShare;
      return {
        isShared: true,
        slot: s.slot,
        role: hasOwnSlot ? 'partner_with_own_slot' : 'partner',
        isPrimary: false,
        isPartner: true,
        hasOwnSlot: hasOwnSlot,
        primaryEmail: p1,
        primaryName: u1 ? u1.name : p1,
        partnerShare: partnerShare,
        contribution: totalContrib,
        payout: num_(s.partnerPayout) || 3000
      };
    }
  }
  return { isShared: false };
}

function podCounts_() {
  const c = {};
  const S = table_('Savings');
  const seen = {};
  const allUsers = users_();
  S.rows.forEach(r => {
    const e = lower_(get_(S, r, 'email'));
    const p = clean_(get_(S, r, 'podName')) || CONFIG.LEGACY_POD;
    const u = allUsers[e];
    if (u && !u.inactive && !seen[p + '|' + e]) {
      seen[p + '|' + e] = true;
      c[p] = (c[p] || 0) + 1;
    }
  });
  members_().forEach(m => {
    if (m.pod && !seen[m.pod + '|' + m.email]) {
      seen[m.pod + '|' + m.email] = true;
      c[m.pod] = (c[m.pod] || 0) + 1;
    }
  });
  return c;
}

function nextPodName_() {
  const P = ensurePods_();
  const names = P.rows.map(r => clean_(get_(P, r, 'podName')));
  let maxIdx = -1;
  names.forEach(n => {
    const i = CONFIG.POD_SERIES.indexOf(n.replace(/\s+Pod$/i, ''));
    if (i > maxIdx) maxIdx = i;
  });
  let candidate = (maxIdx + 1 < CONFIG.POD_SERIES.length) ? CONFIG.POD_SERIES[maxIdx + 1] + ' Pod' : 'Pod ' + (names.length + 1);
  let k = names.length + 1;
  while (names.map(lower_).indexOf(lower_(candidate)) >= 0) candidate = 'Pod ' + (++k);
  return candidate;
}

function createPod_(name) {
  return add_(ensurePods_(), { podId: uuid_(), podName: name, status: STATUS.POD_OPEN, memberCount: 0,
                               dateCreated: new Date(), frequency: 'Semi-monthly',
                               payoutAmount: CONFIG.DEFAULT_PAYOUT, round: 1 });
}

function openPodForSignup_() {
  const P = ensurePods_();
  const counts = podCounts_();
  let row = P.rows.find(r => clean_(get_(P, r, 'status')).toUpperCase() === STATUS.POD_OPEN &&
                             (counts[clean_(get_(P, r, 'podName'))] || 0) < CONFIG.MAX_POD_SIZE);
  if (!row) row = createPod_(nextPodName_());
  return row;
}

// Savings rows indexed by pod (blank PodName = legacy pod), then by email
function savingsIndex_() {
  if (!MEMO_._savings) {
    const S = table_('Savings');
    const idx = {};
    S.rows.forEach(r => {
      const e = lower_(get_(S, r, 'email'));
      if (!e) return;
      const p = lower_(get_(S, r, 'podName')) || lower_(CONFIG.LEGACY_POD);
      (idx[p] = idx[p] || { list: [], by: {} }).list.push(r);
      if (!idx[p].by[e]) idx[p].by[e] = r;
    });
    MEMO_._savings = idx;
  }
  return MEMO_._savings;
}

function podSavingsRows_(podName) { const x = savingsIndex_()[lower_(podName)]; return x ? x.list.slice() : []; }
function savingsRowFor_(email, podName) { const x = savingsIndex_()[lower_(podName)]; return x ? (x.by[lower_(email)] || null) : null; }

// Pod of a payment row; older rows without PodName fall back to the member's current pod
function payPod_(Pay, row) {
  const p = clean_(get_(Pay, row, 'podName'));
  if (p) return p;
  const u = users_()[lower_(get_(Pay, row, 'email'))];
  return u ? u.pod : '';
}

// Set of "email" keys who have received a delivered payout in this pod's current round
function deliveredThisRound_(podName) {
  const Pay = table_('Payments');
  const round = podRound_(podName);
  const out = {};
  Pay.rows.forEach(r => {
    if (clean_(get_(Pay, r, 'status')) !== STATUS.PAY_DELIVERED) return;
    if (payPod_(Pay, r) !== podName) return;
    if ((num_(get_(Pay, r, 'round')) || 1) !== round) return;
    const to = lower_(get_(Pay, r, 'deliveredTo'));
    if (to) out[to] = true;
  });
  return out;
}

// Members of a pod in payout order: current slot first, then signup time, then sheet order
function orderedPodMembers_(podName) {
  if (!MEMO_._orderedPod) MEMO_._orderedPod = {};
  if (MEMO_._orderedPod[podName]) return MEMO_._orderedPod[podName];
  const U = table_('Users');
  const S = table_('Savings');
  const res = members_()
    .filter(m => m.pod === podName)
    .map(m => {
      const srow = savingsRowFor_(m.email, podName);
      const slot = srow ? num_(get_(S, srow, 'cycle')) : 0;
      const signup = get_(U, m.row, 'signupAt');
      const t = isDate_(signup) ? signup.getTime() : (Date.parse(signup) || Infinity);
      return { m: m, slot: slot > 0 ? slot : Infinity, t: t, r: m.row.r || Infinity };
    })
    .sort((a, b) => (a.slot - b.slot) || (a.t - b.t) || (a.r - b.r))
    .map(x => x.m);
  MEMO_._orderedPod[podName] = res;
  return res;
}

function writeSchedule_(podName, emails, start, frequency, amount, note) {
  const S = table_('Savings');
  const dates = payoutDates_(start, frequency, emails.length);
  const keep = [];
  emails.forEach((email, i) => {
    let row = savingsRowFor_(email, podName);
    if (!row) row = add_(S, { email: email, podName: podName });
    set_(S, row, 'podName', podName);
    set_(S, row, 'payoutDate', dates[i]);
    set_(S, row, 'payoutAmount', amount);
    set_(S, row, 'cycle', i + 1);
    set_(S, row, 'notes', note);
    keep.push(row);
  });
  deleteRows_(S, podSavingsRows_(podName).filter(r => keep.indexOf(r) < 0));
  return dates;
}

// Pending swaps refer to positions; any schedule change makes them stale
function cancelPendingSwaps_(podName, onlyEmail) {
  const W = table_('SwapRequests');
  let n = 0;
  W.rows.forEach(r => {
    if (clean_(get_(W, r, 'status')).toUpperCase() !== STATUS.SWAP_PENDING) return;
    if (podName && clean_(get_(W, r, 'podName')) !== podName) return;
    if (onlyEmail && lower_(get_(W, r, 'requester')) !== onlyEmail && lower_(get_(W, r, 'target')) !== onlyEmail) return;
    set_(W, r, 'status', STATUS.SWAP_CANCELLED);
    set_(W, r, 'resolvedAt', new Date());
    n++;
  });
  return n;
}

function pendingPaymentExists_(email, podName) {
  const Pay = table_('Payments');
  return Pay.rows.some(r => lower_(get_(Pay, r, 'email')) === email && payPod_(Pay, r) === podName &&
                            clean_(get_(Pay, r, 'status')).indexOf('Posted') === 0);
}

// ---------------------------------------------------------------------------
// 7. ANNOUNCEMENTS, EMAIL, RATE LIMITS
// ---------------------------------------------------------------------------
function announce_(podName, title, body, author) {
  add_(table_('Announcements'), { id: uuid_(), date: new Date(), title: title, body: body,
                                  author: author || 'System', podName: podName || 'ALL' });
}

// priority: sign-in codes, reset links, email confirmations and approvals. Other email stops
// while fewer than CONFIG.EMAIL_RESERVE sends are left today, so those always get through.
// noSiteLink: leave out the "Open the portal" line (for emails whose own link must be used, such as invitations)
function mail_(recipients, subject, body, priority, noSiteLink) {
  if (!CONFIG.SEND_EMAILS) return 'Email is switched off in CONFIG.';
  const list = recipients.map(lower_).filter(validEmail_).filter((e, i, a) => a.indexOf(e) === i);
  if (!list.length) return 'No valid recipients.';
  try {
    const left = MailApp.getRemainingDailyQuota();
    if (left < list.length) return 'Daily email limit reached, so no email was sent.';
    if (!priority && left - list.length < CONFIG.EMAIL_RESERVE) {
      return 'Email skipped: today\'s remaining emails are kept for sign-in codes and password resets.';
    }
    const cleanSubject = String(subject == null ? '' : subject).replace(/[\r\n]+/g, ' ').trim();
    const link = noSiteLink ? '' : clean_(CONFIG.SITE_URL);
    const msg = { subject: cleanSubject, body: body + (link ? '\n\nOpen the portal: ' + link : ''), name: CONFIG.APP_NAME, replyTo: CONFIG.ADMIN_EMAIL };
    if (list.length === 1) msg.to = list[0];
    else { msg.to = CONFIG.ADMIN_EMAIL; msg.bcc = list.filter(e => e !== lower_(CONFIG.ADMIN_EMAIL)).join(','); }
    MailApp.sendEmail(msg);
    return '';
  } catch (e) {
    console.warn('Email failed: ' + e.message);
    return 'Email could not be sent (' + e.message + ').';
  }
}

function podEmails_(podName) {
  return members_().filter(m => podName === 'ALL' || m.pod === podName).map(m => m.email);
}

function rlKey_(scope, email) { return 'RL_' + scope + '_' + hmacHash_('rl', lower_(email)).slice(0, 12); }

function rlGet_(cacheKey, scope, email) {
  const cv = cacheGet_(cacheKey);
  if (cv != null && !MEMO_._cacheBroken) return Number(cv) || 0;
  if (MEMO_._cacheBroken || MEMO_._allProps) {
    try {
      const raw = propsGet_(rlKey_(scope, email));
      if (raw) {
        const obj = JSON.parse(raw);
        if (obj && obj.exp > Date.now()) return Math.max(Number(cv) || 0, Number(obj.c) || 0);
      }
    } catch (e) {}
  }
  return Number(cv) || 0;
}

function rlBump_(cacheKey, scope, email, ttlSec) {
  const next = rlGet_(cacheKey, scope, email) + 1;
  cachePut_(cacheKey, String(next), ttlSec);
  if (MEMO_._cacheBroken) {
    try { propsSet_(rlKey_(scope, email), JSON.stringify({ c: next, exp: Date.now() + ttlSec * 1000 })); } catch (e) {}
  }
  return next;
}

function rlClear_(cacheKey, scope, email) {
  cacheRemove_(cacheKey);
  if (MEMO_._cacheBroken || (MEMO_._allProps && MEMO_._allProps[rlKey_(scope, email)] != null)) {
    try { propsDelete_(rlKey_(scope, email)); } catch (e) {}
  }
}

function loginLocked_(email) { return rlGet_('lf:' + email, 'lf', email) >= CONFIG.MAX_LOGIN_FAILURES; }
function loginFailed_(email) {
  rlBump_('lf:' + email, 'lf', email, CONFIG.LOCKOUT_MINUTES * 60);
}

function signupCode_() { return clean_(propsGet_('SIGNUP_CODE')); }

function validPhone_(p) { return /^\+?[0-9 ]{7,20}$/.test(p); }

// Phone numbers are stored in one format: +233 followed by 9 digits, no spaces.
// 0241234567, 241234567, 233241234567, 00233241234567 and +233 24 123 4567 all become +233241234567.
// A number that is not Ghanaian is kept as typed, without spaces.
function normPhone_(p) {
  const s = String(p == null ? '' : p).replace(/[\s().-]/g, '');
  if (!s) return '';
  let d = s.replace(/^\+/, '');
  if (/^00/.test(d)) d = d.slice(2);
  if (/^0\d{9}$/.test(d)) return '+233' + d.slice(1);
  if (/^233\d{9}$/.test(d)) return '+' + d;
  if (/^\d{9}$/.test(d) && s.charAt(0) !== '+') return '+233' + d;
  return s;
}

// Names that could pass for the Board or its officers are kept for the admin account
function checkName_(name) {
  if (!name) fail_('Enter your full name.');
  if (/admin|board|treasurer|secretary|official|support/i.test(name)) {
    fail_('Please use your own name. Titles such as "Admin", "Board" or "Treasurer" are reserved.');
  }
}

function sixDigitCode_() {
  const hex = uuid_().replace(/-/g, '').slice(0, 12);
  return String(parseInt(hex, 16) % 1000000).padStart(6, '0');
}

function codeHash_(code, email) { return 'o2$' + hmacHash_('login:' + lower_(email), String(code)); }

function portalUrl_() { return ScriptApp.getService().getUrl(); }

// Sends the email confirmation link for a pending application
function sendVerifyLink_(U, row) {
  const vt = uuid_().replace(/-/g, '') + uuid_().replace(/-/g, '');
  set_(U, row, 'verifyToken', 'v2$' + hmacHash_('verify', vt));
  set_(U, row, 'verifyExpiry', new Date(Date.now() + CONFIG.VERIFY_LINK_HOURS * 3600 * 1000));
  const first = clean_(get_(U, row, 'name')).split(' ')[0] || 'there';
  return mail_([get_(U, row, 'email')], CONFIG.APP_NAME + ': confirm your email address',
    'Hi ' + first + ',\n\nThank you for applying to join the savings group. Please confirm your email address by opening this link within ' +
    CONFIG.VERIFY_LINK_HOURS + ' hours:\n\n' + portalUrl_() + '?verify=' + encodeURIComponent(vt) +
    '\n\nAfter that, the Board Admin will review your application. You can sign in once it is approved.' +
    '\n\nIf you did not apply, ignore this email.', true);
}

// Called by doGet when someone opens a confirmation link. Returns the notice shown on the sign-in page.
function verifyEmailLink_(token) {
  const res = run_(() => {
    const U = table_('Users');
    const cleanTok = clean_(token);
    const wantNew = cleanTok ? 'v2$' + hmacHash_('verify', cleanTok) : '';
    const wantLegacy = cleanTok ? 'v$' + hash_(cleanTok, 'verify') : '';
    const row = wantNew ? U.rows.find(r => {
      const stored = clean_(get_(U, r, 'verifyToken'));
      return stored === wantNew || stored === wantLegacy;
    }) : null;
    const exp = row ? get_(U, row, 'verifyExpiry') : '';
    if (!row || !isDate_(exp) || exp < new Date()) {
      return { text: 'This confirmation link is invalid or has expired. Sign in with your email and password to get a new one.' };
    }
    set_(U, row, 'verifiedAt', new Date());
    set_(U, row, 'verifyToken', '');
    set_(U, row, 'verifyExpiry', '');
    const email = lower_(get_(U, row, 'email')), name = clean_(get_(U, row, 'name'));
    audit_(email, 'Email confirmed', email, 'Application email address confirmed');
    if (isPendingRow_(U, row)) {
      mail_([CONFIG.ADMIN_EMAIL], 'Membership application: ' + name,
        name + ' (' + email + ', phone ' + clean_(get_(U, row, 'phone')) + ') has applied to join and confirmed their email address. ' +
        'Review the application in the Admin Console (Membership applications).', true);
      return { text: 'Thank you, your email address is confirmed. The Board Admin will review your application, and we will email you when it is approved.' };
    }
    return { text: 'Thank you, your email address is confirmed.' };
  }, true);
  return res.ok ? res.text : 'Something went wrong confirming your email. Please try the link again later.';
}

// ---------------------------------------------------------------------------
// 8. PUBLIC API: AUTHENTICATION AND ACCOUNT
// ---------------------------------------------------------------------------
function login(email, password) {
  return run_(() => {
    email = lower_(email);
    if (!email || !password) fail_('Enter your email and password.');
    cacheGetAll_(['lf:' + email, 'hk', 'oc:' + email, 'oi:' + email, 'vr:' + email]);
    if (loginLocked_(email)) fail_('Too many failed attempts. Try again in ' + CONFIG.LOCKOUT_MINUTES + ' minutes, or reset your password.');
    const U = table_('Users');
    const row = findUser_(email);
    if (!row || !verifyPassword_(U, row, password)) { loginFailed_(email); fail_('Invalid email or password.'); }
    cacheRemove_('lf:' + email);
    rlClear_('lf:' + email, 'lf', email);
    if (!cacheGet_('hk')) {
      ensureMemberIds_();                         // gives every account a Member ID the first time anyone signs in
      tidyInvites_();                             // housekeeping in a locked call: expire and erase old invitations
      postChangeNotices_();                       // announces a non-material terms or bylaws change once
      cachePut_('hk', '1', 900);
    }
    if (isRemovedRow_(U, row)) fail_('This account has been removed from the group. Contact the Board Admin.');
    if (isRejectedRow_(U, row)) fail_('This application was not approved. Contact the Board Admin if you think this is a mistake.');
    if (isPendingRow_(U, row)) {
      if (!clean_(get_(U, row, 'verifiedAt'))) {
        let extra = '';
        if (!cacheGet_('vr:' + email)) {                 // resend at most once per cooldown period
          cachePut_('vr:' + email, '1', CONFIG.RESET_COOLDOWN_MINUTES * 60);
          extra = sendVerifyLink_(U, row) ? '' : ' We have emailed you a new confirmation link; use the newest email.';
          flush_();                                  // keep the new link valid although this call reports an error
        }
        fail_('Please confirm your email address using the link we emailed you.' + extra);
      }
      fail_('Your application is waiting for the Board Admin\'s approval. We will email you when it is approved.');
    }
    const mustChange = String(get_(U, row, 'mustChange')).toUpperCase() === 'TRUE';
    const tExp = get_(U, row, 'tempExpiry');
    if (mustChange && isDate_(tExp) && tExp < new Date()) {
      fail_('This temporary password has expired. Use "Forgot password?" or ask the Board Admin for a new one.');
    }
    if (isAdminRow_(U, row) && CONFIG.ADMIN_LOGIN_CODE) {
      if (rlGet_('oc:' + email, 'oc', email) >= 5) {
        fail_('Too many wrong sign-in codes. Wait ' + CONFIG.LOGIN_CODE_MINUTES + ' minutes before requesting a new code.');
      }
      const issued = rlGet_('oi:' + email, 'oi', email);
      if (issued >= 6) {
        fail_('Too many sign-in codes requested recently. Use your newest code or wait ' + CONFIG.LOGIN_CODE_MINUTES + ' minutes.');
      }
      const code = sixDigitCode_();
      set_(U, row, 'otpHash', codeHash_(code, email));
      set_(U, row, 'otpExpiry', new Date(Date.now() + CONFIG.LOGIN_CODE_MINUTES * 60000));
      rlBump_('oi:' + email, 'oi', email, CONFIG.LOGIN_CODE_MINUTES * 60);
      rlClear_('oc:' + email, 'oc', email);
      const note = mail_([email], CONFIG.APP_NAME + ': admin sign-in code ' + code,
        'Your admin sign-in code is ' + code + '. It works for ' + CONFIG.LOGIN_CODE_MINUTES + ' minutes.\n\n' +
        'If you did not just sign in, someone knows the admin password. Change it at once.', true);
      if (note) fail_('The sign-in code could not be emailed (' + note + ').');
      return { codeRequired: true, message: 'We emailed a 6-digit sign-in code to the admin address. Enter it to continue.' };
    }
    return { token: startSession_(U, row) };
  }, true, true);
}

// Second step of the admin sign-in
function verifyLoginCode(email, code) {
  return run_(() => {
    email = lower_(email);
    code = clean_(code).replace(/\s/g, '');
    const k = 'oc:' + email;
    const tries = rlGet_(k, 'oc', email);
    const U = table_('Users');
    const row = findUser_(email);
    if (!row || tries >= 5) fail_('Too many wrong codes, or no code was requested. Sign in again to get a new code.');
    const exp = get_(U, row, 'otpExpiry');
    const ok = /^\d{6}$/.test(code) && clean_(get_(U, row, 'otpHash')) === codeHash_(code, email) && isDate_(exp) && exp >= new Date();
    if (!ok) {
      const nextTries = rlBump_(k, 'oc', email, CONFIG.LOGIN_CODE_MINUTES * 60);
      if (nextTries >= 5) { set_(U, row, 'otpHash', ''); set_(U, row, 'otpExpiry', ''); flush_(); }
      fail_('That code is not correct or has expired.');
    }
    rlClear_(k, 'oc', email);
    set_(U, row, 'otpHash', '');
    set_(U, row, 'otpExpiry', '');
    audit_(email, 'Admin sign-in', email, 'Password and emailed code accepted');
    return { token: startSession_(U, row) };
  }, true, true);
}

function logout(token) {
  return run_(() => {
    const U = table_('Users');
    const th = token ? tokenHash_(token) : '';
    const thLegacy = token ? legacyTokenHash_(token) : '';
    const row = th ? U.rows.find(r => {
      const stored = String(get_(U, r, 'token'));
      return stored === th || stored === thLegacy;
    }) : null;
    if (row) { set_(U, row, 'token', ''); set_(U, row, 'expiry', ''); }
    if (token) cacheRemove_('ap:' + th);
    return {};
  }, true);
}

function registerMember(name, email, password, phone, code, acceptTerms, acceptBylaws) {
  return run_(() => {
    if (!CONFIG.CODE_APPLICATIONS) fail_('Joining is by invitation. Ask the member who is inviting you to send you an invitation from the portal.');
    const scFails = Number(cacheGet_('sc:fail') || 0);
    if (scFails >= 10) fail_('Too many incorrect signup codes. Try again in ' + CONFIG.LOCKOUT_MINUTES + ' minutes.');
    name = text_(name, CONFIG.LIMITS.name); email = lower_(email); phone = text_(phone, CONFIG.LIMITS.phone);
    const required = signupCode_();
    if (required && lower_(code) !== lower_(required)) {
      cachePut_('sc:fail', String(scFails + 1), CONFIG.LOCKOUT_MINUTES * 60);
      fail_('The signup code is not correct. Ask the Board Admin for the current code.');
    }
    checkName_(name);
    if (!validEmail_(email)) fail_('Enter a valid email address.');
    if (!phone || !validPhone_(phone)) fail_('Enter your phone (MoMo) number using digits only, for example 0241234567.');
    phone = normPhone_(phone);
    if (acceptTerms !== true) fail_('Please read and accept the Terms and Conditions to join.');
    if (acceptBylaws !== true) fail_('Please read and accept the group bylaws to join.');
    checkNewPassword_(password);
    const n = Number(cacheGet_('su:reg:hour') || 0);
    if (n >= CONFIG.MAX_SIGNUPS_PER_HOUR) fail_('We are receiving a lot of applications right now. Please try again in an hour.');
    cachePut_('su:reg:hour', String(n + 1), 3600);

    const done = 'Thank you. We have emailed you a link to confirm your email address. After you confirm it, the Board Admin will review your application. You can sign in once it is approved.';
    const U = table_('Users');
    if (findUser_(email) || email === lower_(CONFIG.ADMIN_EMAIL)) {
      // Same reply as a new application, so the form does not reveal who is registered
      mail_([email], CONFIG.APP_NAME + ': someone tried to register with your email',
        'Someone tried to create a new account with this email address. You already have an account, so nothing was changed. ' +
        'If this was you, sign in or use "Forgot password?". If it was not you, you can ignore this email.');
      return { message: done };
    }
    const row = add_(U, { email: email, mustChange: false, name: name, podName: '', signupAt: new Date(), phone: phone,
                          role: CONFIG.REQUIRE_APPROVAL ? STATUS.ROLE_PENDING : STATUS.ROLE_MEMBER,
                          termsAt: new Date(), termsVersion: CONFIG.TERMS_VERSION, bylawsAt: new Date(),
                          bylawsVersion: BYLAWS_.version, bylawsSource: 'Signed electronically at signup (bylaws ' + BYLAWS_.version + ')' });
    setPassword_(U, row, password);
    ensureMemberIds_();                         // applicants get a Member ID when they apply
    audit_(email, 'Application submitted', email, 'Name ' + name + ', phone ' + phone + ', terms ' + CONFIG.TERMS_VERSION);
    const note = sendVerifyLink_(U, row);
    if (note) console.warn('Confirmation email not sent: ' + note);
    else c.put('vr:' + email, '1', CONFIG.RESET_COOLDOWN_MINUTES * 60);   // no second link straight away
    if (!CONFIG.REQUIRE_APPROVAL) {
      // Approval switched off: the member joins a pod straight away (after confirming the email)
      const res = assignToPod_(U, row, 'system');
      return { message: 'Welcome! You joined ' + res.pod + ' and hold slot ' + res.slot + '. Please also confirm your email address using the link we sent.' + res.extra };
    }
    return { message: done };
  }, true);
}

// Puts an approved member into the open pod and reserves the next slot. Returns { pod, slot, extra }.
// Member ID (2.4.2): a short random code such as CS-7K3P9Q, stored in the Users sheet (MemberID).
// It is not built from the member's name, email or phone, so it reveals nothing about them.
// The bylaws list members by this ID; only the member and the Board Admin can link it to a name.
const ID_CHARS_ = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newMemberId_(taken) {
  for (let n = 0; n < 50; n++) {
    const hex = uuid_().replace(/-/g, '');
    let id = 'CS-';
    for (let i = 0; i < 6; i++) id += ID_CHARS_.charAt(parseInt(hex.substr(i * 2, 2), 16) % ID_CHARS_.length);
    if (!taken[id]) { taken[id] = true; return id; }
  }
  fail_('Could not create a unique Member ID. Try again.');
}

// Gives a Member ID to every account that has none. Runs inside locked calls (sign-in, approval).
function ensureMemberIds_() {
  const U = table_('Users');
  const taken = {};
  U.rows.forEach(r => { const v = clean_(get_(U, r, 'memberId')); if (v) taken[v] = true; });
  let added = 0;
  U.rows.forEach(r => {
    if (!clean_(get_(U, r, 'email')) || clean_(get_(U, r, 'memberId'))) return;
    set_(U, r, 'memberId', newMemberId_(taken));
    added++;
  });
  return added;
}

function assignToPod_(U, row, actor) {
  const P = ensurePods_();
  const S = table_('Savings');
  const email = lower_(get_(U, row, 'email')), name = clean_(get_(U, row, 'name'));
  const podRow = openPodForSignup_();
  const podName = clean_(get_(P, podRow, 'podName'));
  const slots = podSavingsRows_(podName).map(r => num_(get_(S, r, 'cycle')));
  const countBefore = podCounts_()[podName] || 0;
  const slot = Math.max(countBefore, slots.length ? Math.max.apply(null, slots) : 0) + 1;
  set_(U, row, 'podName', podName);
  set_(U, row, 'role', STATUS.ROLE_MEMBER);
  ensureMemberIds_();                           // an approved member gets their Member ID straight away
  add_(S, { email: email, podName: podName, payoutDate: 'Pending cycle start',
            payoutAmount: num_(get_(P, podRow, 'payoutAmount')) || CONFIG.DEFAULT_PAYOUT,
            cycle: slot, notes: 'Slot reserved in approval order (a ballot may reorder it before the cycle starts)' });
  const countAfter = countBefore + 1;
  set_(P, podRow, 'memberCount', countAfter);
  let extra = '';
  if (countAfter >= CONFIG.MAX_POD_SIZE) {
    set_(P, podRow, 'status', STATUS.POD_FULL);
    const next = nextPodName_();
    createPod_(next);
    announce_(podName, podName + ' is now full',
      'All ' + CONFIG.MAX_POD_SIZE + ' slots in ' + podName + ' are taken. The Board Admin will draw the payout order by ballot and announce the start date of your savings cycle.', 'System');
    mail_([CONFIG.ADMIN_EMAIL], podName + ' is full',
      podName + ' now has ' + CONFIG.MAX_POD_SIZE + ' members. Draw the slots by ballot, then start its cycle. New members now go to ' + next + '.');
    extra = ' ' + podName + ' is now full, so new members will go to ' + next + '.';
  }
  audit_(actor, 'Member placed in pod', email, podName + ', slot ' + slot);
  return { pod: podName, slot: slot, extra: extra, name: name };
}


// ---------------------------------------------------------------------------
// 8b. SPONSOR INVITATIONS (2.5.0)
//     A member in good standing, or the Board Admin, invites a person by name and email.
//     The link is single-use, works only for that email and expires after INVITE_DAYS.
//     Opening it proves the person controls the inbox, so no separate email confirmation.
//     The person joins the open pod at once. The Board Admin is emailed and can cancel the
//     membership for REVOKE_WINDOW_DAYS (adminRevokeNewMember); nothing waits for approval.
// ---------------------------------------------------------------------------
function inviteHash_(t) { return 'i2$' + hmacHash_('invite', clean_(t)); }
function legacyInviteHash_(t) { return 'i$' + hash_(clean_(t), 'invite'); }
function newInviteToken_() { return uuid_().replace(/-/g, '') + uuid_().replace(/-/g, ''); }

// Status of an invitation, treating an unused one past its expiry as expired (read-only)
function inviteState_(I, r) {
  const st = clean_(get_(I, r, 'status')) || STATUS.INV_OPEN;
  if (st !== STATUS.INV_OPEN) return st;
  const ex = get_(I, r, 'expiresAt');
  return (isDate_(ex) && ex.getTime() > Date.now()) ? STATUS.INV_OPEN : STATUS.INV_EXPIRED;
}

function findInvite_(token) {
  token = clean_(token).replace(/[^A-Za-z0-9]/g, '');
  if (token.length < 32) return null;
  const I = table_('Invites');
  const want = inviteHash_(token);
  const wantLegacy = legacyInviteHash_(token);
  return I.rows.find(r => {
    const stored = clean_(get_(I, r, 'tokenHash'));
    return stored === want || stored === wantLegacy;
  }) || null;
}

function endInvite_(I, r, status) {
  set_(I, r, 'status', status);
  set_(I, r, 'endedAt', new Date());
  set_(I, r, 'tokenHash', '');
}

// Marks expired invitations, and erases the name and email of unused ones that ended long enough ago.
// Runs inside locked calls only (it writes).
function tidyInvites_() {
  const I = table_('Invites');
  const now = Date.now(), cutoff = now - CONFIG.ERASE_INVITES_AFTER_DAYS * 86400000;
  I.rows.forEach(r => {
    if (!clean_(get_(I, r, 'id'))) return;
    if (clean_(get_(I, r, 'status')) === STATUS.INV_OPEN && inviteState_(I, r) === STATUS.INV_EXPIRED) {
      const ex = get_(I, r, 'expiresAt');
      set_(I, r, 'status', STATUS.INV_EXPIRED);
      set_(I, r, 'endedAt', isDate_(ex) ? ex : new Date());
      set_(I, r, 'tokenHash', '');
    }
    const st = clean_(get_(I, r, 'status'));
    const end = get_(I, r, 'endedAt');
    if (st !== STATUS.INV_OPEN && st !== STATUS.INV_USED && !clean_(get_(I, r, 'erasedAt')) &&
        isDate_(end) && end.getTime() < cutoff && (clean_(get_(I, r, 'email')) || clean_(get_(I, r, 'name')))) {
      set_(I, r, 'email', '');
      set_(I, r, 'name', '');
      set_(I, r, 'erasedAt', new Date());
    }
  });
}

// Cancels the unused invitations a person sent (when they leave, or their own membership is cancelled)
function cancelInvitesFrom_(email) {
  const I = table_('Invites');
  let n = 0;
  I.rows.forEach(r => {
    if (lower_(get_(I, r, 'sponsor')) === email && inviteState_(I, r) === STATUS.INV_OPEN) { endInvite_(I, r, STATUS.INV_CANCELLED); n++; }
  });
  return n;
}

// Why this person cannot invite right now ('' when they can). Contributions are not checked here:
// the portal cannot tell reliably whether a contribution is late, so the Board Admin removes
// members in default, and removed members cannot invite.
function sponsorBlock_(me) {
  if (me.isAdmin) return '';
  if (me.inactive) return 'Only active members can invite.';
  if (!me.agreed) return 'Please accept the current Terms and Conditions and bylaws first (see the notice at the top of the page).';
  const now = new Date();
  if (me.reviewUntil && me.reviewUntil > now) {
    return 'You can invite others once your own membership is confirmed, on ' + fmt_(me.reviewUntil) + '.';
  }
  const U = table_('Users');
  const since = [get_(U, me.row, 'approvedAt'), get_(U, me.row, 'signupAt')].find(isDate_);
  if (since) {
    const from = new Date(since.getTime() + CONFIG.SPONSOR_MIN_DAYS * 86400000);
    if (from > now) return 'Members can invite others ' + CONFIG.SPONSOR_MIN_DAYS + ' days after joining. You can invite from ' + fmt_(from) + '.';
  }
  return '';
}

function createInvite(token, name, email, vouch) {
  return run_(() => {
    const me = session_(token);
    const block = sponsorBlock_(me);
    if (block) fail_(block);
    name = text_(name, CONFIG.LIMITS.name); email = lower_(email);
    if (!name) fail_('Enter the full name of the person you are inviting.');
    if (!validEmail_(email)) fail_('Enter a valid email address for the person you are inviting.');
    if (email === me.email) fail_('You cannot invite yourself.');
    if (vouch !== true) fail_('Tick the box to confirm that you know this person and vouch for them.');
    tidyInvites_();
    const I = table_('Invites');
    const now = new Date();
    const mine = I.rows.filter(r => clean_(get_(I, r, 'id')) && lower_(get_(I, r, 'sponsor')) === me.email);
    const sameOpen = mine.filter(r => inviteState_(I, r) === STATUS.INV_OPEN && lower_(get_(I, r, 'email')) === email);
    if (!me.isAdmin) {
      const openOthers = mine.filter(r => inviteState_(I, r) === STATUS.INV_OPEN && sameOpen.indexOf(r) < 0);
      if (openOthers.length >= CONFIG.MAX_OPEN_INVITES) {
        fail_('You already have ' + openOthers.length + ' unused invitation(s). Cancel one below, or wait until it is used or expires.');
      }
      const monthAgo = now.getTime() - 30 * 86400000;
      const recent = mine.filter(r => { const c = get_(I, r, 'createdAt'); return isDate_(c) && c.getTime() > monthAgo; })
        .map(r => get_(I, r, 'createdAt').getTime()).sort((a, b) => a - b);
      if (recent.length >= CONFIG.MAX_INVITES_PER_30_DAYS) {
        fail_('You can send ' + CONFIG.MAX_INVITES_PER_30_DAYS + ' invitations in any 30 days. You can invite again from ' +
          fmt_(new Date(recent[0] + 30 * 86400000)) + '.');
      }
    }
    const done = 'Invitation sent to ' + email + '. The link works for ' + CONFIG.INVITE_DAYS + ' days. ' +
      'If this person already has an account, no invitation is sent and they can simply sign in.';
    if (email === lower_(CONFIG.ADMIN_EMAIL)) {
      audit_(me.email, 'Invitation not sent (admin email)', email, '');
      return { message: done };
    }
    const existingUserRow = findUser_(email);
    if (existingUserRow) {
      const u = users_()[email];
      if (u && (u.removed || u.rejected || u.pending)) {
        audit_(me.email, 'Invitation not sent (account inactive)', email, '');
        return { message: done };
      }
      const openPodRow = openPodForSignup_();
      const P = ensurePods_();
      const openPodName = clean_(get_(P, openPodRow, 'podName'));
      const pods = getUserPodsList_(email);
      if (pods.some(p => lower_(p.name) === lower_(openPodName))) {
        audit_(me.email, 'Invitation not sent (already in ' + openPodName + ')', email, '');
        return { message: done };
      }
    }
    sameOpen.forEach(r => endInvite_(I, r, STATUS.INV_SUPERSEDED));   // a fresh link replaces my older one to the same person
    const t = newInviteToken_();
    const expires = new Date(now.getTime() + CONFIG.INVITE_DAYS * 86400000);
    const first = name.split(' ')[0];
    const note = mail_([email], me.name + ' has invited you to join the savings group',
      'Hello ' + first + ',\n\n' + me.name + (me.isAdmin ? '' : ', a member') + ' has invited you to join the savings group, a private rotating savings group (susu) run in pods of ' + CONFIG.MAX_POD_SIZE +
      ' members.\n\nTo accept, open this link within ' + CONFIG.INVITE_DAYS + ' days:\n\n' +
      portalUrl_() + '?invite=' + t + '\n\n' +
      'The link works only for this email address (' + email + ') and only once, so please do not forward it. ' +
      'When you open it you will read the Terms and Conditions and the group bylaws, choose a password and give your phone (MoMo) number. ' +
      'Nothing is paid to accept an invitation.\n\n' +
      'If you do not know ' + me.name + ', or did not expect this, ignore this email.', false, true);
    if (note) fail_('The invitation could not be emailed (' + note + ') Please try again later.');
    add_(I, { id: uuid_(), tokenHash: inviteHash_(t), email: email, name: name, sponsor: me.email, createdAt: now,
              expiresAt: expires, status: STATUS.INV_OPEN });
    audit_(me.email, 'Invitation sent', email, 'Name ' + name + ', expires ' + fmt_(expires));
    return { message: done };
  }, true, token);
}

function cancelInvite(token, inviteId) {
  return run_(() => {
    const me = session_(token);
    const I = table_('Invites');
    const r = I.rows.find(x => clean_(get_(I, x, 'id')) === clean_(inviteId));
    if (!r || (!me.isAdmin && lower_(get_(I, r, 'sponsor')) !== me.email)) fail_('Unknown invitation.');
    if (inviteState_(I, r) !== STATUS.INV_OPEN) fail_('That invitation has already been used, cancelled or has expired.');
    endInvite_(I, r, STATUS.INV_CANCELLED);
    audit_(me.email, 'Invitation cancelled', get_(I, r, 'email'), me.isAdmin && lower_(get_(I, r, 'sponsor')) !== me.email ? 'By the Board Admin' : '');
    return { message: 'Invitation cancelled. The link no longer works.' };
  }, true, token);
}

// Public (no sign-in): what the invitation page shows. Reveals details only for a valid, unused link.
function getInviteInfo(inviteToken) {
  return run_(() => {
    const I = table_('Invites');
    const r = findInvite_(inviteToken);
    if (!r || inviteState_(I, r) !== STATUS.INV_OPEN) {
      return { valid: false, text: 'This invitation link is no longer valid. It may have expired, been used or been cancelled. Ask the person who invited you to send a new one.' };
    }
    const sponsor = users_()[lower_(get_(I, r, 'sponsor'))];
    if (!sponsor || sponsor.inactive) return { valid: false, text: 'This invitation is no longer valid. Contact the Board Admin.' };
    return { valid: true, name: clean_(get_(I, r, 'name')), email: lower_(get_(I, r, 'email')),
             sponsorName: sponsor.isAdmin ? 'The Board Admin' : sponsor.name, expires: fmt_(get_(I, r, 'expiresAt')) };
  }, false);
}

function acceptInvite(inviteToken, name, password, phone, acceptTerms, acceptBylaws) {
  return run_(() => {
    tidyInvites_();
    const I = table_('Invites');
    const inv = findInvite_(inviteToken);
    if (!inv || inviteState_(I, inv) !== STATUS.INV_OPEN) {
      fail_('This invitation link is no longer valid. It may have expired, been used or been cancelled. Ask the person who invited you to send a new one.');
    }
    name = text_(name, CONFIG.LIMITS.name); phone = text_(phone, CONFIG.LIMITS.phone);
    checkName_(name);
    if (!phone || !validPhone_(phone)) fail_('Enter your phone (MoMo) number using digits only, for example 0241234567.');
    phone = normPhone_(phone);
    if (acceptTerms !== true) fail_('Please read and accept the Terms and Conditions to join.');
    if (acceptBylaws !== true) fail_('Please read and accept the group bylaws to join.');
    checkNewPassword_(password);
    const n = Number(cacheGet_('su:inv:hour') || 0);
    if (n >= CONFIG.MAX_SIGNUPS_PER_HOUR) fail_('We are receiving a lot of new members right now. Please try again in an hour.');
    cachePut_('su:inv:hour', String(n + 1), 3600);

    const email = lower_(get_(I, inv, 'email'));
    const sponsorEmail = lower_(get_(I, inv, 'sponsor'));
    const sponsor = users_()[sponsorEmail];
    if (!sponsor || sponsor.inactive) fail_('This invitation is no longer valid. Contact the Board Admin.');
    const U = table_('Users');
    if (email === lower_(CONFIG.ADMIN_EMAIL)) {
      endInvite_(I, inv, STATUS.INV_SUPERSEDED);
      flush_();
      fail_('Admin accounts cannot join pods as regular members.');
    }
    const existingUserRow = findUser_(email);
    if (existingUserRow) {
      if (isRemovedRow_(U, existingUserRow)) {
        endInvite_(I, inv, STATUS.INV_SUPERSEDED);
        flush_();
        fail_('This account has been removed from the group. Contact the Board Admin.');
      }
      if (isRejectedRow_(U, existingUserRow)) {
        endInvite_(I, inv, STATUS.INV_SUPERSEDED);
        flush_();
        fail_('Previous applications for this account were not approved. Contact the Board Admin.');
      }
      if (isPendingRow_(U, existingUserRow)) {
        fail_('An application for this email is already awaiting approval. Contact the Board Admin.');
      }
      if (isAdminRow_(U, existingUserRow)) {
        endInvite_(I, inv, STATUS.INV_SUPERSEDED);
        flush_();
        fail_('Admin accounts cannot join pods as regular members.');
      }
      if (!verifyPassword_(U, existingUserRow, password)) {
        fail_('An account already exists for ' + email + '. Enter your existing password to join this pod.');
      }
      const now = new Date();
      set_(I, inv, 'status', STATUS.INV_USED);
      set_(I, inv, 'usedAt', now);
      set_(I, inv, 'endedAt', now);
      set_(I, inv, 'tokenHash', '');
      I.rows.forEach(r => {
        if (r !== inv && lower_(get_(I, r, 'email')) === email && inviteState_(I, r) === STATUS.INV_OPEN) endInvite_(I, r, STATUS.INV_SUPERSEDED);
      });
      const res = assignToPod_(U, existingUserRow, sponsorEmail);
      audit_(email, 'Joined additional pod by invitation', email, 'Invited by ' + sponsor.name + ', joined ' + res.pod);
      return { token: startSession_(U, existingUserRow), message: 'Welcome to ' + res.pod + '! You now belong to multiple pods and can switch between them anytime from the top bar.' };
    }
    const now = new Date();
    const until = sponsor.isAdmin ? '' : new Date(now.getTime() + CONFIG.REVOKE_WINDOW_DAYS * 86400000);
    const row = add_(U, { email: email, mustChange: false, name: name, podName: '', signupAt: now, phone: phone,
                          role: STATUS.ROLE_PENDING,        // assignToPod_ makes it Member
                          termsAt: now, termsVersion: CONFIG.TERMS_VERSION, bylawsAt: now, bylawsVersion: BYLAWS_.version,
                          bylawsSource: 'Signed electronically when accepting an invitation (bylaws ' + BYLAWS_.version + ')',
                          verifiedAt: now, approvedAt: now, approvedBy: sponsorEmail, sponsor: sponsorEmail,
                          inviteId: clean_(get_(I, inv, 'id')), reviewUntil: until });
    setPassword_(U, row, password);
    set_(I, inv, 'status', STATUS.INV_USED);
    set_(I, inv, 'usedAt', now);
    set_(I, inv, 'endedAt', now);
    set_(I, inv, 'tokenHash', '');
    I.rows.forEach(r => {                        // other people's open invitations to the same address
      if (r !== inv && lower_(get_(I, r, 'email')) === email && inviteState_(I, r) === STATUS.INV_OPEN) endInvite_(I, r, STATUS.INV_SUPERSEDED);
    });
    audit_(email, 'Joined by invitation', email, 'Invited by ' + sponsor.name + ' (' + sponsorEmail + '), phone ' + phone + ', terms ' + CONFIG.TERMS_VERSION +
      (until ? ', can be cancelled until ' + fmt_(until) : ''));
    const res = assignToPod_(U, row, sponsorEmail);
    const first = name.split(' ')[0];
    mail_([email], CONFIG.APP_NAME + ': welcome to ' + res.pod,
      'Hello ' + first + ',\n\nWelcome. You joined ' + res.pod + ' on the invitation of ' + (sponsor.isAdmin ? 'the Board Admin' : sponsor.name) +
      '. You hold slot ' + res.slot + ' for now; the payout order of a new pod is drawn by ballot before its cycle starts.\n\n' +
      'Please add your next of kin details under "Next of Kin" in the portal.\n\n' +
      'The group never changes its collection number or payment details by message. If anyone asks you to pay somewhere new, call the Board Admin before paying.', true);
    if (!sponsor.isAdmin) {
      mail_([sponsorEmail], name + ' accepted your invitation',
        name + ' accepted your invitation and joined ' + res.pod + '. Thank you for vouching for them.');
      mail_([CONFIG.ADMIN_EMAIL], 'New member: ' + name + ' joined ' + res.pod + ' (invited by ' + sponsor.name + ')',
        name + ' (' + email + ', phone ' + phone + ') accepted an invitation from ' + sponsor.name + ' and joined ' + res.pod +
        ', slot ' + res.slot + '.' + res.extra + '\n\nNo action is needed. If something is wrong, you can cancel this membership until ' + fmt_(until) +
        ' in the Admin Console (New members and invitations).', true);
    }
    return { token: startSession_(U, row), message: 'Welcome! You joined ' + res.pod + '.' };
  }, true, true);
}

// Cancels a membership that started with an invitation, within the review window
function adminRevokeNewMember(token, memberKey, reason) {
  return run_(() => {
    const me = requireAdmin_(token);
    const u = resolve_(memberKey);
    if (!u || u.isAdmin || u.inactive) fail_('Choose an active member.');
    if (!u.reviewUntil || u.reviewUntil < new Date()) {
      fail_('The ' + CONFIG.REVOKE_WINDOW_DAYS + '-day window for cancelling ' + u.name + '\'s membership has ended. Use "Remove a member" instead.');
    }
    const why = text_(reason, CONFIG.LIMITS.notes);
    const U = table_('Users');
    const S = table_('Savings');
    const P = ensurePods_();
    const podName = u.pod;
    set_(U, u.row, 'role', STATUS.ROLE_REMOVED);
    set_(U, u.row, 'removedAt', new Date());
    set_(U, u.row, 'token', '');
    set_(U, u.row, 'resetToken', '');
    set_(U, u.row, 'pendingPhone', '');
    set_(U, u.row, 'reviewUntil', '');
    const srow = savingsRowFor_(u.email, podName);
    let kept = false;
    if (srow && isDate_(get_(S, srow, 'payoutDate'))) {       // the cycle already has dates: keep the slot visible, as for a removal
      set_(S, srow, 'notes', 'Membership cancelled on ' + fmt_(new Date()) + (why ? ': ' + why : ''));
      kept = true;
    } else if (srow) deleteRows_(S, [srow]);                  // no dates yet: free the slot
    const cancelled = cancelPendingSwaps_('', u.email);
    cancelInvitesFrom_(u.email);
    const pod = findPod_(podName);
    if (pod) {
      const count = podCounts_()[podName] || 0;
      set_(P, pod, 'memberCount', count);
      if (!kept && clean_(get_(P, pod, 'status')).toUpperCase() === STATUS.POD_FULL && count < CONFIG.MAX_POD_SIZE) {
        set_(P, pod, 'status', STATUS.POD_OPEN);              // the freed place is offered to the next new member
      }
    }
    audit_(me.email, 'New membership cancelled', u.email, podName + (u.sponsor ? ', invited by ' + u.sponsor : '') + (why ? ': ' + why : ''));
    if (kept) announce_(podName, u.name + ' is no longer a member of ' + podName,
      u.name + '\'s membership was cancelled by the Board Admin. Their slot stays on the schedule as "Removed" until the cycle is restarted or rotated.', me.email);
    mail_([u.email], CONFIG.APP_NAME + ': your membership',
      'Hello ' + u.name.split(' ')[0] + ',\n\nThe Board Admin has cancelled your new membership of ' + podName + '.' + (why ? '\n\nReason: ' + why : '') +
      '\n\nAny contribution you have already paid will be returned to you. If you have questions, contact the Board Admin.', true);
    const sp = u.sponsor ? users_()[u.sponsor] : null;
    if (sp && !sp.isAdmin && !sp.inactive) mail_([sp.email], 'The membership of ' + u.name + ' was cancelled',
      'The Board Admin cancelled the new membership of ' + u.name + ', whom you invited.' + (why ? '\n\nReason: ' + why : ''));
    return { message: u.name + '\'s membership was cancelled.' + (cancelled ? ' ' + cancelled + ' pending swap(s) cancelled.' : '') +
      ' If they paid any contribution, return it to them.' };
  }, true, token);
}

// What the dashboard shows about invitations. Read-only.
function invitesView_(me, everyone) {
  const I = table_('Invites');
  const nameOf = e => (everyone[e] ? everyone[e].name : e);
  const view = r => {
    const st = inviteState_(I, r);
    const used = st === STATUS.INV_USED ? everyone[lower_(get_(I, r, 'email'))] : null;
    return { id: clean_(get_(I, r, 'id')), name: clean_(get_(I, r, 'name')) || '(erased)', email: lower_(get_(I, r, 'email')),
             status: st, created: fmt_(get_(I, r, 'createdAt')), expires: fmt_(get_(I, r, 'expiresAt')),
             sponsorName: nameOf(lower_(get_(I, r, 'sponsor'))), joinedPod: used && !used.inactive ? used.pod : '' };
  };
  const rows = I.rows.filter(r => clean_(get_(I, r, 'id')));
  const mine = rows.filter(r => lower_(get_(I, r, 'sponsor')) === me.email).map(view).reverse().slice(0, 20);
  const out = { block: sponsorBlock_(me), days: CONFIG.INVITE_DAYS, maxOpen: me.isAdmin ? 0 : CONFIG.MAX_OPEN_INVITES,
                perMonth: me.isAdmin ? 0 : CONFIG.MAX_INVITES_PER_30_DAYS, windowDays: CONFIG.REVOKE_WINDOW_DAYS, mine: mine };
  if (me.isAdmin) {
    out.open = rows.filter(r => inviteState_(I, r) === STATUS.INV_OPEN).map(view).reverse();
    const U = table_('Users');
    const now = new Date();
    out.newMembers = Object.keys(everyone).map(k => everyone[k])
      .filter(u => !u.isAdmin && !u.inactive && u.reviewUntil && u.reviewUntil > now)
      .map(u => ({ key: u.key, name: u.name, memberId: u.memberId, pod: u.pod, phone: u.phone, email: u.email,
                   sponsorName: nameOf(u.sponsor), joined: fmt_(get_(U, u.row, 'approvedAt') || get_(U, u.row, 'signupAt')),
                   until: fmt_(u.reviewUntil) }));
  }
  return out;
}

function requestPasswordReset(email) {
  return run_(() => {
    email = lower_(email);
    const generic = 'If that email is registered, a reset link has been sent. Check your inbox and spam folder.';
    const U = table_('Users');
    const row = findUser_(email);
    if (!row || isRemovedRow_(U, row) || isRejectedRow_(U, row)) return { message: generic };
    if (cacheGet_('rs:' + email)) return { message: generic };        // cooldown: silently skip, same reply
    cachePut_('rs:' + email, '1', CONFIG.RESET_COOLDOWN_MINUTES * 60);
    const rt = uuid_().replace(/-/g, '') + uuid_().replace(/-/g, '');
    set_(U, row, 'resetToken', 'r2$' + hmacHash_('reset', rt));
    set_(U, row, 'resetExpiry', new Date(Date.now() + CONFIG.RESET_LINK_MINUTES * 60000));
    const url = ScriptApp.getService().getUrl() + '?resetToken=' + encodeURIComponent(rt);
    const first = clean_(get_(U, row, 'name')).split(' ')[0] || 'Member';
    const note = mail_([email], CONFIG.APP_NAME + ': password reset',
      'Hi ' + first + ',\n\nUse this link within ' + CONFIG.RESET_LINK_MINUTES + ' minutes to set a new password:\n\n' + url +
      '\n\nIf you did not ask for this, ignore this email. Your password has not changed.', true);
    if (note) console.warn('Reset email not sent: ' + note);
    return { message: generic };
  }, true);
}

function resetPasswordWithToken(resetToken, newPassword) {
  return run_(() => {
    checkNewPassword_(newPassword);
    const U = table_('Users');
    const cleanRt = clean_(resetToken);
    const wantNew = cleanRt ? 'r2$' + hmacHash_('reset', cleanRt) : '';
    const wantLegacy = cleanRt ? 'r$' + hash_(cleanRt, 'reset') : '';
    const row = wantNew ? U.rows.find(r => {
      const stored = clean_(get_(U, r, 'resetToken'));
      return stored === wantNew || stored === wantLegacy;
    }) : null;
    const exp = row ? get_(U, row, 'resetExpiry') : '';
    if (!row || !isDate_(exp) || exp < new Date() || isRemovedRow_(U, row) || isRejectedRow_(U, row)) {
      fail_('This reset link is invalid or has expired. Request a new one.');
    }
    setPassword_(U, row, newPassword);
    set_(U, row, 'resetToken', '');
    set_(U, row, 'resetExpiry', '');
    set_(U, row, 'mustChange', false);
    set_(U, row, 'tempExpiry', '');
    set_(U, row, 'token', '');
    audit_(get_(U, row, 'email'), 'Password reset by email link', get_(U, row, 'email'), '');
    cacheRemove_('lf:' + lower_(get_(U, row, 'email')));
    return { message: 'Password updated. You can now sign in.' };
  }, true);
}

function changePassword(token, newPassword, currentPassword) {
  return run_(() => {
    const me = session_(token, true);
    const U = table_('Users');
    if (!me.mustChange && !verifyPassword_(U, me.row, currentPassword || '')) fail_('Your current password is not correct.');
    checkNewPassword_(newPassword);
    setPassword_(U, me.row, newPassword);
    set_(U, me.row, 'mustChange', false);
    set_(U, me.row, 'tempExpiry', '');
    set_(U, me.row, 'resetToken', '');
    set_(U, me.row, 'resetExpiry', '');
    const sessionRow = me.sessionRow || me.row;
    const oldTh = tokenHash_(token);
    const ap = clean_(cacheGet_('ap:' + oldTh));
    cacheRemove_('ap:' + oldTh);
    const newToken = startSession_(U, sessionRow);
    if (ap) cachePut_('ap:' + tokenHash_(newToken), ap, CONFIG.SESSION_HOURS * 3600);
    audit_(me.email, me.mustChange ? 'Temporary password replaced' : 'Password changed', me.email, '');
    return { token: newToken, message: 'Password changed.' };
  }, true, true);
}

function updateProfile(token, name, phone) {
  return run_(() => {
    const me = session_(token);
    const U = table_('Users');
    name = text_(name, CONFIG.LIMITS.name); phone = text_(phone, CONFIG.LIMITS.phone);
    if (!name) fail_('Name cannot be empty.');
    if (!me.isAdmin) checkName_(name);
    if (phone && !validPhone_(phone)) fail_('Enter the phone number using digits only.');
    phone = normPhone_(phone);
    const msgs = [];
    if (name !== me.name) {
      audit_(me.email, 'Name changed', me.email, me.name + ' -> ' + name);
      set_(U, me.row, 'name', name);
      msgs.push('Name updated.');
    }
    const digits = v => normPhone_(clean_(v));
    if (!phone && me.phone && !me.isAdmin) fail_('Your phone (MoMo) number cannot be removed. Contact the Board Admin.');
    if (digits(phone) !== digits(me.phone) && digits(phone) !== digits(me.pendingPhone)) {
      if (me.isAdmin) {
        audit_(me.email, 'Phone changed', me.email, me.phone + ' -> ' + phone);
        set_(U, me.row, 'phone', phone);
        msgs.push('Phone updated.');
      } else {
        // Payout number changes wait for the admin to confirm them with the member by phone call
        set_(U, me.row, 'pendingPhone', phone);
        set_(U, me.row, 'pendingPhoneAt', new Date());
        audit_(me.email, 'Phone change requested', me.email, (me.phone || '(none)') + ' -> ' + phone);
        const body = me.name + ' asked to change their phone (MoMo) number on ' + fmtTime_(new Date()) + '.\n\n' +
          'Current number: ' + (me.phone || '(none)') + '\nRequested number: ' + phone + '\n\n' +
          'Payouts keep going to the current number until the Board Admin confirms the change with the member by phone call.';
        mail_([me.email], 'Phone number change requested on your account', body +
          '\n\nIf you did not ask for this, contact the Board Admin at once and change your password.', true);
        mail_([CONFIG.ADMIN_EMAIL], 'Confirm phone change: ' + me.name, body +
          '\n\nCall the member on their CURRENT number before approving it in the Admin Console.', true);
        msgs.push('Your new number will be used after the Board Admin confirms it with you by phone call. Until then, payouts go to your current number.');
      }
    }
    return { message: msgs.join(' ') || 'No changes to save.' };
  }, true, token);
}

// ---------------------------------------------------------------------------
// 9. PUBLIC API: DASHBOARD (one call loads everything the page needs)
// ---------------------------------------------------------------------------
function getDashboard(token) { return run_(() => dashboard_(token), false); }

// ---------------------------------------------------------------------------
// 9b. TERMS AND BYLAWS ACCEPTANCE
// ---------------------------------------------------------------------------
// Newest file in the shared folder whose name contains "bylaw"
function bylawsFile_() {
  const it = DriveApp.getFolderById(CONFIG.SHARED_FOLDER_ID).getFiles();
  let best = null;
  while (it.hasNext()) {
    const f = it.next();
    if (/bylaw/i.test(f.getName()) && (!best || f.getLastUpdated() > best.getLastUpdated())) best = f;
  }
  return best;
}

// Only member documents (CONFIG.MEMBER_DOCS) are ever switched to "anyone with the link"
function previewLink_(f) {
  if (CONFIG.DOCS_PUBLIC_LINK && CONFIG.MEMBER_DOCS.test(f.getName())) {
    try {
      if (f.getSharingAccess() !== DriveApp.Access.ANYONE_WITH_LINK) f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (e) { console.warn('Could not change sharing: ' + e.message); }
  }
  return 'https://drive.google.com/file/d/' + f.getId() + '/preview';
}

// Public (no sign-in): the terms, and the bylaws once the signup code is right or the invitation link is valid
function getJoinInfo(code, inviteToken) {
  return run_(() => {
    const required = signupCode_();
    const inv = inviteToken ? findInvite_(inviteToken) : null;
    const codeOk = (inv && inviteState_(table_('Invites'), inv) === STATUS.INV_OPEN) ||
                   (CONFIG.CODE_APPLICATIONS && (!required || (clean_(code) && lower_(code) === lower_(required))));
    let bylaws = null;
    if (codeOk) { const f = bylawsFile_(); if (f) bylaws = { name: f.getName(), src: previewLink_(f) }; }
    return { version: CONFIG.TERMS_VERSION, terms: TERMS_, bylaws: bylaws, needCode: !codeOk, bylawsLabel: bylawsLabel_(BYLAWS_.version) };
  }, false);
}

function acceptAgreements(token, acceptTerms, acceptBylaws) {
  return run_(() => {
    const me = session_(token);
    if (me.isAdmin) fail_('The Board Admin does not need to accept the member terms.');
    const U = table_('Users');
    const had = bylawsVerOf_(U, me.row);
    const bylawsDue = bylawsNeedSign_(had);       // 2.5.0: only a material bylaws change needs a new signature
    if (acceptTerms !== true || (bylawsDue && acceptBylaws !== true)) fail_('Tick both boxes to accept the Terms and Conditions and the bylaws.');
    const now = new Date();
    set_(U, me.row, 'termsAt', now);
    set_(U, me.row, 'termsVersion', CONFIG.TERMS_VERSION);
    if (bylawsDue) {                              // a new signature for the version now in force
      set_(U, me.row, 'bylawsAt', now);
      set_(U, me.row, 'bylawsVersion', BYLAWS_.version);
      set_(U, me.row, 'bylawsSource', 'Signed electronically in the portal (bylaws ' + BYLAWS_.version + ')');
    } else if (!clean_(get_(U, me.row, 'bylawsVersion'))) {
      set_(U, me.row, 'bylawsVersion', had);   // keep the earlier consent (for example the ratification vote) and its version
    }
    audit_(me.email, bylawsDue ? 'Terms and bylaws signed' : 'Terms accepted', me.email, 'Terms ' + CONFIG.TERMS_VERSION +
      (bylawsDue ? ', bylaws ' + BYLAWS_.version + (had && had !== BYLAWS_.version ? ' (previously signed ' + had + ')' : '') : ' (bylaws ' + had + ' already signed)'));
    MEMO_._users = null; MEMO_._members = null;
    return { message: 'Thank you. Your acceptance of the Terms and Conditions and the bylaws has been recorded.' };
  }, true, token);
}

// Non-material versions (section 1b) that are in force but have not been announced yet
function unannouncedChanges_() {
  let done = [];
  try { done = JSON.parse(propsGet_('CHANGE_NOTICES') || '[]'); } catch (e) { done = []; }
  const out = [];
  TERMS_ORDER_.slice(0, TERMS_ORDER_.indexOf(CONFIG.TERMS_VERSION) + 1).forEach(v => {
    if (!termsMaterial_(v) && done.indexOf('terms:' + v) < 0) out.push({ key: 'terms:' + v, what: 'Terms and Conditions', v: v, changes: (termsEntry_(v) || {}).changes || [] });
  });
  BYLAWS_.order.slice(0, BYLAWS_.order.indexOf(BYLAWS_.version) + 1).forEach(v => {
    if (!bylawsMaterial_(v) && done.indexOf('bylaws:' + v) < 0) out.push({ key: 'bylaws:' + v, what: 'Bylaws', v: v, changes: BYLAWS_.changes[v] || [] });
  });
  return { done: done, todo: out };
}

// Announces each non-material change once, to everyone. Nobody is asked to accept it.
// A version with no changes listed is not announced; the admin is warned instead.
function postChangeNotices_() {
  const x = unannouncedChanges_();
  let n = 0;
  x.todo.forEach(c => {
    if (!c.changes.length) return;
    announce_('ALL', c.what + ' updated (' + c.v + '): no action needed',
      'What has changed:\n- ' + c.changes.join('\n- ') + '\n\n' +
      'These changes do not affect your contributions, payouts, rights or personal data, so you do not need to accept anything. ' +
      'You can read the full ' + (c.what === 'Bylaws' ? 'bylaws under Documents' : 'Terms and Conditions under My Account') + '. ' +
      'If you think a change does affect your rights or your money, tell the Board Admin, and it will be treated as a change you must accept.', 'System');
    audit_('system', 'Non-material change announced', '', c.what + ' ' + c.v + ': ' + c.changes.join(' | '));
    x.done.push(c.key);
    n++;
  });
  if (n) { flush_(); propsSet_('CHANGE_NOTICES', JSON.stringify(x.done)); }   // write the notices before marking them done
  return n;
}

// Admin warnings about who can reach the data outside the portal. Cached for an hour (Drive calls are slow).
function sharingWarnings_() {
  const hit = cacheGet_('shw');
  if (hit != null) { try { return JSON.parse(hit); } catch (e) { /* recompute */ } }
  const out = [];
  try {
    const ss = getSpreadsheet_();
    const owner = ss.getOwner() ? lower_(ss.getOwner().getEmail()) : '';
    const others = ss.getEditors().map(u => lower_(u.getEmail())).filter(e => e && e !== owner);
    if (others.length) out.push('The portal spreadsheet can be edited by ' + others.join(', ') +
      '. Anyone who can edit it can read the password secret and make themselves admin. Remove them unless they must have it.');
    const access = DriveApp.getFileById(ss.getId()).getSharingAccess();
    if (access !== DriveApp.Access.PRIVATE) out.push('The portal spreadsheet is shared by link. Set its General access to Restricted.');
  } catch (e) { console.warn('Sheet sharing check failed: ' + e.message); }
  try {
    const it = DriveApp.getFolderById(CONFIG.SHARED_FOLDER_ID).getFiles();
    const open = [];
    while (it.hasNext()) {
      const f = it.next();
      if (!CONFIG.MEMBER_DOCS.test(f.getName()) && f.getSharingAccess() !== DriveApp.Access.PRIVATE) open.push(f.getName());
    }
    if (open.length) out.push('These files in the documents folder are shared by link but are not member documents: ' + open.join(', ') +
      '. Run lockPrivateDocuments from the Apps Script editor, or set them to Restricted in Drive.');
  } catch (e) { console.warn('Folder sharing check failed: ' + e.message); }
  cachePut_('shw', JSON.stringify(out), 3600);
  return out;
}

// Loaded asynchronously by the Admin browser after initial dashboard render so DriveApp/Triggers never slow login.
function getAdminHealthWarnings(token) {
  return run_(() => {
    requireAdmin_(token);
    const warnings = [];
    let reminderInstalled = cacheGet_('trg_ok');
    if (reminderInstalled == null) {
      reminderInstalled = '1';
      try { reminderInstalled = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'payoutReminders') ? '1' : '0'; } catch (e) { /* no permission yet */ }
      cachePut_('trg_ok', reminderInstalled, 3600);
    }
    if (reminderInstalled === '0') warnings.push('Payout reminders are not switched on. Run installPayoutReminders once from the Apps Script editor.');
    sharingWarnings_().forEach(w => warnings.push(w));
    return { warnings: warnings };
  }, false);
}

function dashboard_(token) {
  const me = session_(token, true);
  const cfg = { currency: CONFIG.CURRENCY, maxPod: CONFIG.MAX_POD_SIZE, frequencies: CONFIG.FREQUENCIES,
                defaultPayout: CONFIG.DEFAULT_PAYOUT, rotation: CONFIG.ROTATION, minPassword: CONFIG.MIN_PASSWORD_LENGTH,
                version: APP_VERSION };
  const meOut = { key: me.key, memberId: me.memberId, email: me.email, loginEmail: me.loginEmail || me.email,
                  name: me.name, phone: me.phone, pendingPhone: me.pendingPhone,
                  role: me.role, isAdmin: me.isAdmin, pod: me.pod, activePod: me.activePod || me.pod,
                  myPods: me.availablePods || [], linkedAccounts: me.linkedAccounts || [],
                  mustChange: me.mustChange, agreed: me.agreed };
  if (me.mustChange) {
    // Nothing else until the temporary password is replaced
    return { warnings: [], me: meOut, config: cfg, pods: [], schedule: [], announcements: [], proposals: [],
             directory: [], messages: [], swaps: [], payments: [], progress: {}, kin: null, kinDirectory: null,
             admin: null, agreements: null, payoutsToConfirm: [], invites: null };
  }
  const P = ensurePods_();
  const everyone = users_();
  const all = members_();
  const nameOf = e => (everyone[lower_(e)] ? everyone[lower_(e)].name : clean_(e));
  const counts = podCounts_();
  const visiblePods = me.isAdmin ? P.rows.map(r => clean_(get_(P, r, 'podName'))).filter(Boolean) : [me.pod];
  const canSee = pod => me.isAdmin || pod === 'ALL' || pod === me.pod;
  const today = iso_(new Date());

  // Pods
  const pods = visiblePods.map(name => {
    const r = findPod_(name);
    return {
      name: name,
      status: r ? clean_(get_(P, r, 'status')).toUpperCase() || STATUS.POD_OPEN : STATUS.POD_FULL,
      count: counts[name] || 0,
      startDate: r ? fmt_(get_(P, r, 'startDate')) : '',
      frequency: r ? clean_(get_(P, r, 'frequency')) : '',
      payoutAmount: r ? num_(get_(P, r, 'payoutAmount')) : 0,
      round: r ? (num_(get_(P, r, 'round')) || 1) : 1
    };
  });

  // Schedule: status comes from money actually delivered this round, not from the calendar
  const S = table_('Savings');
  const schedule = [];
  // Latest payout record per pod + round + recipient, for the receipt column
  const PO = table_('Payouts');
  const receipts = {};
  PO.rows.forEach(r => {
    const k = clean_(get_(PO, r, 'podName')) + '|' + (num_(get_(PO, r, 'round')) || 1) + '|' + lower_(get_(PO, r, 'recipient'));
    const others = splitsByPayout_()[clean_(get_(PO, r, 'id'))] || [];
    receipts[k] = { status: clean_(get_(PO, r, 'status')), memberShare: memberShareOf_(PO, r),
                    split: others.map(s => ({ name: s.name, amount: s.amount })) };
  });
  visiblePods.forEach(pod => {
    const podRound = podRound_(pod);
    const got = deliveredThisRound_(pod);
    const rows = podSavingsRows_(pod).map(r => {
      const d = get_(S, r, 'payoutDate');
      const email = lower_(get_(S, r, 'email'));
      const u = everyone[email];
      return { pod: pod, key: memberKey_(email), memberId: u ? u.memberId : '', email: me.isAdmin ? email : '', name: nameOf(email), slot: num_(get_(S, r, 'cycle')) || null,
               payoutDate: fmt_(d), iso: iso_(d), amount: num_(get_(S, r, 'payoutAmount')),
               notes: clean_(get_(S, r, 'notes')), removed: !!(u && u.removed), received: !!got[email],
               receipt: got[email] ? ((receipts[pod + '|' + podRound + '|' + email] || {}).status || '') : '',
               split: got[email] ? ((receipts[pod + '|' + podRound + '|' + email] || {}).split || []) : [],
               memberShare: got[email] ? ((receipts[pod + '|' + podRound + '|' + email] || {}).memberShare || 0) : 0 };
    }).sort((a, b) => (a.slot || 99) - (b.slot || 99));
    let nextMarked = false;
    rows.forEach(x => {
      if (x.removed) x.state = 'Removed';
      else if (x.received) x.state = 'Received';
      else if (!x.iso) x.state = /\d/.test(x.payoutDate) ? 'Scheduled' : 'Pending';
      else if (!nextMarked) { x.state = x.iso < today ? 'Overdue' : 'Collecting next'; nextMarked = true; }
      else x.state = x.iso < today ? 'Overdue' : 'Upcoming';
      x.isMe = x.key === me.key;
      x.canSwap = !x.removed && !x.received && (!x.iso || x.iso >= today);
    });
    schedule.push.apply(schedule, rows);
  });

  // Announcements
  const A = table_('Announcements');
  const announcements = A.rows.filter(r => clean_(get_(A, r, 'id')))
    .map(r => {
      let title = clean_(get_(A, r, 'title'));
      let body = clean_(get_(A, r, 'body'));
      const pod = recPod_(get_(A, r, 'podName'));
      // Display normalization for legacy Beta Pod typos (kept read-only inside dashboard_; adminApplyFixBetaPodPayout repairs the sheet)
      if (body.indexOf('Yaw Sample') >= 0 || title.indexOf('Yaw Sample') >= 0 || pod === 'Beta Pod') {
        if (/contribution of GHS 1(?![,\d])/.test(body) || /GHS 1(?![,\d])/.test(body)) {
          body = body.replace(/contribution of GHS 1(?![,\d])/g, 'contribution of GHS 1,000')
                     .replace(/GHS 1(?![,\d])/g, 'GHS 1,000');
        }
        if (/GHS 1(?![,\d])/.test(title)) {
          title = title.replace(/GHS 1(?![,\d])/g, 'GHS 1,000');
        }
      }
      if (body.indexOf('7,001') >= 0 || body.indexOf('7001') >= 0) {
        body = body.replace(/7,001/g, '6,000').replace(/7001/g, '6000');
      }
      return { id: clean_(get_(A, r, 'id')), date: fmt_(get_(A, r, 'date')), title: title,
               body: body, author: nameOf(get_(A, r, 'author')),
               pod: pod };
    })
    .filter(a => canSee(a.pod)).reverse().slice(0, 60);

  // Proposals (eligible voters = active pod members only)
  const Pr = table_('Proposals');
  const choiceOf = v => (v ? (typeof v === 'object' ? v.choice : String(v)) : '');
  const proposals = Pr.rows.filter(r => clean_(get_(Pr, r, 'id'))).map(r => {
    const pod = recPod_(get_(Pr, r, 'podName'));
    let votes = {};
    try { votes = JSON.parse(get_(Pr, r, 'votes') || '{}'); } catch (e) { votes = {}; }
    const eligible = all.filter(m => pod === 'ALL' || m.pod === pod);
    const scope = me.isAdmin ? eligible : eligible.filter(m => m.pod === me.pod);
    const tally = { FOR: 0, AGAINST: 0, ABSTAIN: 0, total: scope.length };
    scope.forEach(m => { const c = choiceOf(votes[m.email]); if (tally[c] != null) tally[c]++; });
    const out = {
      id: clean_(get_(Pr, r, 'id')), date: fmt_(get_(Pr, r, 'date')), title: clean_(get_(Pr, r, 'title')),
      description: clean_(get_(Pr, r, 'description')), author: nameOf(get_(Pr, r, 'author')), pod: pod,
      status: clean_(get_(Pr, r, 'status')).toUpperCase() || STATUS.PROP_OPEN, tally: tally,
      myVote: choiceOf(votes[me.email])
    };
    if (me.isAdmin) {
      out.audit = eligible.map(m => {
        const v = votes[m.email];
        return { name: m.name, pod: m.pod, choice: choiceOf(v) || 'NOT VOTED',
                 at: v && typeof v === 'object' ? (v.at || v.timestamp || '') : '' };
      });
    }
    return out;
  }).filter(p => canSee(p.pod)).reverse();

  // Directory (who you can message / swap with)
  const directory = me.isAdmin
    ? all.map(m => ({ key: m.key, memberId: m.memberId, email: m.email, name: m.name, pod: m.pod, phone: m.phone }))
    : all.filter(m => m.pod === me.pod && m.email !== me.email).map(m => ({ key: m.key, memberId: m.memberId, name: m.name, pod: m.pod }))
        .concat(admins_().map(a => ({ key: a.key, name: a.name + ' (Board Admin)', pod: 'Admin' })));

  // Messages
  const M = table_('MemberMessages');
  // Older messages may be addressed to "ALL", meaning everyone in the sender's pod
  const messages = M.rows.filter(r => clean_(get_(M, r, 'id'))).map(r => {
    const recips = clean_(get_(M, r, 'recipients')).split(',').map(lower_).filter(Boolean);
    const sender = lower_(get_(M, r, 'sender'));
    const su = everyone[sender];
    const pod = clean_(get_(M, r, 'podName')) || (su && !su.isAdmin ? su.pod : CONFIG.LEGACY_POD);
    const toAll = recips.indexOf('all') >= 0;
    return { id: clean_(get_(M, r, 'id')), date: fmtTime_(get_(M, r, 'date')), sender: sender, mine: sender === me.email,
             senderName: nameOf(sender), recipients: recips, toAll: toAll, pod: pod,
             recipientNames: recips.map(e => (e === 'all' ? 'everyone in ' + pod : nameOf(e))).join(', '),
             subject: clean_(get_(M, r, 'subject')), body: clean_(get_(M, r, 'body')) };
  }).filter(m => m.sender === me.email || m.recipients.indexOf(me.email) >= 0 ||
                 (m.toAll && (me.isAdmin || m.pod === me.pod))).reverse().slice(0, 100)
    .map(m => ({ id: m.id, date: m.date, mine: m.mine, senderName: m.senderName, recipientNames: m.recipientNames,
                 subject: m.subject, body: m.body }));   // no email addresses leave the server

  // Swaps
  const W = table_('SwapRequests');
  const swaps = W.rows.filter(r => clean_(get_(W, r, 'id'))).map(r => ({
    id: clean_(get_(W, r, 'id')), requester: lower_(get_(W, r, 'requester')), target: lower_(get_(W, r, 'target')),
    requesterName: nameOf(get_(W, r, 'requester')), targetName: nameOf(get_(W, r, 'target')),
    pod: clean_(get_(W, r, 'podName')), status: clean_(get_(W, r, 'status')).toUpperCase(), date: fmt_(get_(W, r, 'date'))
  })).filter(s => me.isAdmin || s.requester === me.email || s.target === me.email).reverse();
  swaps.forEach(s => {
    s.canRespond = s.target === me.email && s.status === STATUS.SWAP_PENDING;
    delete s.requester; delete s.target;                   // no email addresses leave the server
  });

  // Payments and pod progress in one pass
  const Pay = table_('Payments');
  const payments = [];
  const pending = {};
  Pay.rows.forEach(r => {
    const email = lower_(get_(Pay, r, 'email'));
    if (!email) return;
    const pod = payPod_(Pay, r);
    const status = clean_(get_(Pay, r, 'status')) || STATUS.PAY_PENDING;
    let amt = num_(get_(Pay, r, 'amount'));
    // Display fix for legacy Yaw Beta Pod payment if recorded as 1 (read-only)
    if ((pod === 'Beta Pod' || email.indexOf('sample') >= 0) && amt === 1) {
      amt = 1000;
    }
    if (status.indexOf('Posted') === 0) (pending[pod] = pending[pod] || {})[email] = true;
    if (!me.isAdmin && email !== me.email) return;
    payments.push({ name: nameOf(email), email: me.isAdmin ? email : '', memberId: (everyone[email] ? everyone[email].memberId : ''),
                    pod: pod, date: fmt_(get_(Pay, r, 'date')),
                    amount: amt, status: status, notes: clean_(get_(Pay, r, 'notes')),
                    round: num_(get_(Pay, r, 'round')) || null, deliveredTo: nameOf(get_(Pay, r, 'deliveredTo')) });
  });
  payments.reverse();
  const progress = {};
  visiblePods.forEach(pod => {
    const active = {};
    all.forEach(m => { if (m.pod === pod) active[m.email] = true; });
    progress[pod] = { paid: Object.keys(pending[pod] || {}).filter(e => active[e]).length, of: counts[pod] || 0 };
  });

  // Next of kin
  const K = table_('NextOfKin');
  const kinMap = {};
  K.rows.forEach(r => { const e = lower_(get_(K, r, 'email')); if (e) kinMap[e] = r; });
  const kinView = r => (r ? { name: clean_(get_(K, r, 'name')), relationship: clean_(get_(K, r, 'relationship')),
                              phone: clean_(get_(K, r, 'phone')), notes: clean_(get_(K, r, 'notes')) } : null);
  const kin = kinView(kinMap[me.email]);
  const kinDirectory = me.isAdmin ? all.map(m => Object.assign({ member: m.name, memberId: m.memberId, pod: m.pod },
    kinView(kinMap[m.email]) || { name: '', relationship: '', phone: '', notes: '' })) : null;

  // Payouts: the member's own ones to confirm, or every payout for the admin
  const poView = r => {
    const sent = get_(PO, r, 'sentAt');
    return { id: clean_(get_(PO, r, 'id')), pod: clean_(get_(PO, r, 'podName')), round: num_(get_(PO, r, 'round')) || 1,
             slot: num_(get_(PO, r, 'slot')) || null, name: nameOf(get_(PO, r, 'recipient')), amount: num_(get_(PO, r, 'amount')),
             reference: clean_(get_(PO, r, 'reference')), sentAt: fmtTime_(sent), status: clean_(get_(PO, r, 'status')),
             confirmedAt: fmtTime_(get_(PO, r, 'confirmedAt')), amountReceived: clean_(get_(PO, r, 'amountReceived')) === '' ? null : num_(get_(PO, r, 'amountReceived')),
             memberNote: clean_(get_(PO, r, 'memberNote')), resolution: clean_(get_(PO, r, 'resolution')),
             memberShare: memberShareOf_(PO, r), advanceAmount: num_(get_(PO, r, 'advanceAmount')) || 0,
             contributionOffset: num_(get_(PO, r, 'contributionOffset')) || 0,
             splits: splitsByPayout_()[clean_(get_(PO, r, 'id'))] || [],
             ageDays: isDate_(sent) ? Math.floor((Date.now() - sent.getTime()) / 86400000) : 0 };
  };
  const openPo = st => st === STATUS.PO_AWAITING || st === STATUS.PO_DISPUTED;
  const toConfirm = me.isAdmin ? [] : PO.rows.filter(r => lower_(get_(PO, r, 'recipient')) === me.email && openPo(clean_(get_(PO, r, 'status'))))
    .map(r => { const v = poView(r); return { id: v.id, amount: v.amount, reference: v.reference, sentAt: v.sentAt, status: v.status,
                                              amountReceived: v.amountReceived, memberNote: v.memberNote, phone: clean_(get_(PO, r, 'phone')) || me.phone,
                                              memberShare: v.memberShare, advanceAmount: v.advanceAmount, contributionOffset: v.contributionOffset, splits: v.splits }; });

  let myWallet = null;
  if (!me.isAdmin && me.pod) {
    const U = table_('Users');
    const podObj = pods.find(p => p.name === me.pod);
    const podPayoutAmt = (podObj && podObj.payoutAmount) || CONFIG.DEFAULT_PAYOUT;
    const podCount = (podObj && podObj.count) || CONFIG.MAX_POD_SIZE;
    const baseSingle = Math.round(podPayoutAmt / podCount) || 1000;
    const sh = isSharedMember_(me.pod, me.email);
    const myReq = sh.isShared ? sh.contribution : baseSingle;
    const extraW = me.row ? (num_(get_(U, me.row, 'walletBalance')) || num_(get_(U, me.row, 'wallet'))) : 0;
    let pendingSum = 0;
    Pay.rows.forEach(r => {
      if (payPod_(Pay, r) === me.pod && lower_(get_(Pay, r, 'email')) === me.email && clean_(get_(Pay, r, 'status')).indexOf('Posted') === 0) {
        pendingSum += num_(get_(Pay, r, 'amount'));
      }
    });
    const bal = Math.round((pendingSum + extraW) * 100) / 100;
    myWallet = {
      balance: bal,
      required: myReq,
      cyclesCovered: myReq > 0 ? Math.floor((bal + 0.001) / myReq) : 0
    };
  }

  let myPayoutInstruction = null;
  if (!me.isAdmin && me.pod) {
    const PI = table_('PayoutInstructions');
    const myRound = podRound_(me.pod);
    const myRow = PI.rows.find(r =>
      lower_(get_(PI, r, 'email')) === me.email &&
      clean_(get_(PI, r, 'podName')) === me.pod &&
      (num_(get_(PI, r, 'round')) || 1) === myRound &&
      clean_(get_(PI, r, 'status')).toUpperCase() === 'PENDING'
    );
    if (myRow) {
      myPayoutInstruction = {
        id: clean_(get_(PI, myRow, 'id')),
        advanceAmount: num_(get_(PI, myRow, 'advanceAmount')) || 0,
        notes: clean_(get_(PI, myRow, 'notes')),
        updatedAt: fmtTime_(get_(PI, myRow, 'updatedAt'))
      };
    }
  }

  const warnings = [];
  let admin = null;
  if (me.isAdmin) {
    const podNames = P.rows.map(r => lower_(get_(P, r, 'podName'))).filter(Boolean);
    const bad = legacyIssues_().length;
    if (bad) warnings.push(bad + ' record(s) written by an older version need tidying (misplaced pod names or text dates). ' +
      'Run previewLegacyRepair, then applyLegacyRepair, from the Apps Script editor.');
    const code = signupCode_();
    if (!code && CONFIG.CODE_APPLICATIONS) warnings.push('Applications are open to anyone who has the portal link (they still need your approval). Set a signup code in the Admin Console, or set CODE_APPLICATIONS: false so that joining is by invitation only.');
    unannouncedChanges_().todo.filter(c => !c.changes.length).forEach(c => warnings.push(c.what + ' ' + c.v +
      ' is marked as not material but lists no changes, so it has not been announced. Add its changes in Code.gs.'));
    const overdue = schedule.filter(x => x.state === 'Overdue').length;
    if (overdue) warnings.push(overdue + ' payout(s) are past their date and not marked delivered.');
    const pendingAg = all.filter(m => !m.agreed).map(m => ({ name: m.name, email: m.email, pod: m.pod }));
    if (pendingAg.length) warnings.push(pendingAg.length + ' member(s) have not yet accepted the Terms and Conditions and the bylaws: ' +
      pendingAg.map(p => p.name).join(', ') + '. You can email them a reminder from the Admin Console.');
    const agreementStatus = all.map(m => ({ name: m.name, key: m.key, pod: m.pod, agreed: m.agreed,
      termsAt: !termsNeedSign_(m.termsVer) ? m.termsAt : '', termsVer: m.termsVer, oldTerms: m.termsVer && termsNeedSign_(m.termsVer) ? m.termsVer : '',
      bylawsCurrent: !bylawsNeedSign_(m.bylawsVer),
      bylawsAt: m.bylawsAt, bylawsVer: m.bylawsVer, bylawsSource: m.bylawsSource, promptedAt: m.promptedAt }))
      .sort((a, b) => (a.agreed - b.agreed) || a.pod.localeCompare(b.pod) || a.name.localeCompare(b.name));
    const people = Object.keys(everyone).map(k => everyone[k]);
    const U = table_('Users');
    const applications = people.filter(u => u.pending).map(u => ({
      key: u.key, name: u.name, email: u.email, phone: u.phone, appliedAt: fmtTime_(get_(U, u.row, 'signupAt')),
      verified: !!clean_(get_(U, u.row, 'verifiedAt')) }));
    if (applications.length) warnings.push(applications.length + ' membership application(s) are waiting for your review in the Admin Console.');
    const phoneChanges = people.filter(u => u.pendingPhone && !u.isAdmin && !u.inactive)
      .map(u => ({ key: u.key, name: u.name, pod: u.pod, current: u.phone, requested: u.pendingPhone, at: u.pendingPhoneAt }));
    if (phoneChanges.length) warnings.push(phoneChanges.length + ' phone number change(s) need confirming by phone call before the next payout.');
    const legacy = people.filter(u => !u.inactive && hashKind_(get_(U, u.row, 'hash')) === 'legacy').map(u => u.name);
    if (legacy.length) warnings.push('Old-style password hashes (upgraded at next sign-in): ' + legacy.join(', ') +
      '. If any of them have not signed in for a long time, reset their password.');
    const cutoff = Date.now() - CONFIG.ERASE_REMOVED_AFTER_DAYS * 86400000;
    const toErase = people.filter(u => (u.removed || u.rejected) && !clean_(get_(U, u.row, 'erasedAt')) &&
      (u.phone || u.pendingPhone)).map(u => {
        const since = get_(U, u.row, 'removedAt') || get_(U, u.row, 'signupAt');
        return { key: u.key, name: u.name, pod: u.pod, role: u.role, since: fmt_(since), due: isDate_(since) && since.getTime() < cutoff };
      });
    const due = toErase.filter(x => x.due).length;
    if (due) warnings.push(due + ' removed or rejected member(s) left more than ' + CONFIG.ERASE_REMOVED_AFTER_DAYS +
      ' days ago. Once their accounts are settled, erase their contact details (Admin Console, Remove a member).');
    const payouts = PO.rows.filter(r => clean_(get_(PO, r, 'id'))).map(poView).reverse();
    const disputed = payouts.filter(x => x.status === STATUS.PO_DISPUTED);
    if (disputed.length) warnings.push(disputed.length + ' payout problem(s) reported by members: ' + disputed.map(x => x.name).join(', ') +
      '. See Payout confirmations in the Admin Console.');
    const stale = payouts.filter(x => x.status === STATUS.PO_AWAITING && x.ageDays >= CONFIG.PAYOUT_FLAG_DAYS);
    if (stale.length) warnings.push(stale.length + ' payout(s) not confirmed after ' + CONFIG.PAYOUT_FLAG_DAYS + ' days: ' +
      stale.map(x => x.name).join(', ') + '. Call them, then record the result under Payout confirmations.');
    const healthPending = true;
    const L = table_('AuditLog', 60);
    const auditLog = L.rows.slice(-60).reverse().map(r => ({ at: fmtTime_(get_(L, r, 'at')), actor: nameOf(get_(L, r, 'actor')),
      action: clean_(get_(L, r, 'action')), target: clean_(get_(L, r, 'target')) ? nameOf(get_(L, r, 'target')) : '',
      details: clean_(get_(L, r, 'details')) }));
    const cycleDashboard = buildCycleDashboard_(visiblePods, all, everyone, P, S, PO, Pay);
    const PI = table_('PayoutInstructions');
    const pendingInstructions = PI.rows.filter(r => clean_(get_(PI, r, 'status')).toUpperCase() === 'PENDING').map(r => ({
      id: clean_(get_(PI, r, 'id')),
      email: lower_(get_(PI, r, 'email')),
      pod: clean_(get_(PI, r, 'podName')),
      round: num_(get_(PI, r, 'round')) || 1,
      slot: num_(get_(PI, r, 'slot')) || null,
      advanceAmount: num_(get_(PI, r, 'advanceAmount')) || 0,
      notes: clean_(get_(PI, r, 'notes')),
      updatedAt: fmtTime_(get_(PI, r, 'updatedAt'))
    }));
    admin = { signupCode: code, pendingAgreements: pendingAg, agreementStatus: agreementStatus, termsVersion: CONFIG.TERMS_VERSION, bylawsVersion: BYLAWS_.version,
      removed: people.filter(u => u.removed).map(u => ({ name: u.name, pod: u.pod })),
      applications: applications, phoneChanges: phoneChanges, toErase: toErase, auditLog: auditLog,
      requireApproval: CONFIG.REQUIRE_APPROVAL, codeApplications: CONFIG.CODE_APPLICATIONS,
      termsMaterial: termsMaterial_(CONFIG.TERMS_VERSION), payouts: payouts.slice(0, 60), maxSplits: CONFIG.MAX_PAYOUT_SPLITS,
      cycleDashboard: cycleDashboard,
      payoutInstructions: pendingInstructions,
      sharedSlots: getAllSharedSlots_(),
      healthPending: healthPending };
  }

  let agreements = null;
  if (!me.isAdmin && !me.agreed) {
    let bylawsId = clean_(cacheGet_('bylaws_id'));
    if (!bylawsId) {
      try { const f = bylawsFile_(); if (f) { bylawsId = f.getId(); cachePut_('bylaws_id', bylawsId, 3600); } }
      catch (e) { console.warn('Bylaws lookup failed: ' + e.message); }
    }
    // Changes listed since the member's own version (material and non-material), so they see the whole picture
    const older = me.bylawsVer && me.bylawsVer !== BYLAWS_.version;
    const olderTerms = me.termsVer && me.termsVer !== CONFIG.TERMS_VERSION;
    agreements = { version: CONFIG.TERMS_VERSION, terms: TERMS_, bylawsId: bylawsId,
                   bylawsVersion: BYLAWS_.version, bylawsLabel: bylawsLabel_(BYLAWS_.version),
                   bylawsDone: !bylawsNeedSign_(me.bylawsVer),
                   previousBylaws: older ? bylawsLabel_(me.bylawsVer) : '', changes: older ? bylawsChangesSince_(me.bylawsVer) : [],
                   termsDone: !termsNeedSign_(me.termsVer),
                   previousTerms: olderTerms ? me.termsVer : '',
                   termsChanges: olderTerms ? termsChangesSince_(me.termsVer) : [] };
  }

  return {
    warnings: warnings,
    me: meOut,
    config: cfg,
    pods: pods, schedule: schedule, announcements: announcements, proposals: proposals,
    directory: directory, messages: messages, swaps: swaps, payments: payments,
    progress: progress, kin: kin, kinDirectory: kinDirectory, admin: admin, agreements: agreements,
    payoutsToConfirm: toConfirm,
    myPayoutInstruction: myPayoutInstruction,
    myWallet: myWallet,
    invites: invitesView_(me, everyone),
    cycleDashboard: me.isAdmin && admin ? admin.cycleDashboard : null
  };
}

// ---------------------------------------------------------------------------
// 9c. CYCLE PAYMENT & WALLET DASHBOARD (for admin)
// ---------------------------------------------------------------------------
function buildCycleDashboard_(visiblePods, all, everyone, P, S, PO, Pay) {
  const today = iso_(new Date());
  const U = table_('Users');
  const result = {};

  visiblePods.forEach(podName => {
    const podRow = findPod_(podName);
    const round = podRow ? (num_(get_(P, podRow, 'round')) || 1) : 1;
    const podStatus = podRow ? (clean_(get_(P, podRow, 'status')).toUpperCase() || STATUS.POD_OPEN) : STATUS.POD_OPEN;
    const payoutAmt = (podRow ? num_(get_(P, podRow, 'payoutAmount')) : CONFIG.DEFAULT_PAYOUT) || CONFIG.DEFAULT_PAYOUT;
    const podMembers = orderedPodMembers_(podName);
    const singleContribution = Math.round(payoutAmt / (podMembers.length || CONFIG.MAX_POD_SIZE)) || 1000;

    // 1. Calculate each member's starting wallet balance in this pod
    const memberWallets = {};
    const memberPendingPayments = {};

    podMembers.forEach(m => {
      const email = lower_(m.email);
      const u = everyone[email];
      const extraWallet = (u && u.row ? (num_(get_(U, u.row, 'walletBalance')) || num_(get_(U, u.row, 'wallet'))) : 0);

      const pendingRows = Pay.rows.filter(r =>
        payPod_(Pay, r) === podName &&
        lower_(get_(Pay, r, 'email')) === email &&
        clean_(get_(Pay, r, 'status')).indexOf('Posted') === 0
      );

      let pendingTotal = 0;
      pendingRows.forEach(r => {
        let amt = num_(get_(Pay, r, 'amount'));
        if ((podName === 'Beta Pod' || email.indexOf('sample') >= 0) && amt === 1) amt = 1000;
        pendingTotal += amt;
      });

      memberWallets[email] = pendingTotal + extraWallet;
      memberPendingPayments[email] = pendingRows.map(r => ({
        date: fmt_(get_(Pay, r, 'date')),
        amount: num_(get_(Pay, r, 'amount')),
        notes: clean_(get_(Pay, r, 'notes'))
      }));
    });

    // 2. Delivered payouts in this round
    const deliveredPayouts = {};
    PO.rows.forEach(r => {
      if (clean_(get_(PO, r, 'podName')) === podName && (num_(get_(PO, r, 'round')) || 1) === round) {
        const recip = lower_(get_(PO, r, 'recipient'));
        deliveredPayouts[recip] = {
          id: clean_(get_(PO, r, 'id')),
          slot: num_(get_(PO, r, 'slot')) || null,
          amount: num_(get_(PO, r, 'amount')),
          sentAt: fmt_(get_(PO, r, 'sentAt')),
          reference: clean_(get_(PO, r, 'reference')),
          status: clean_(get_(PO, r, 'status'))
        };
      }
    });

    // 3. Delivered payments in this round mapped by recipient email and payer email
    const deliveredMap = {};
    Pay.rows.forEach(r => {
      if (payPod_(Pay, r) === podName &&
          clean_(get_(Pay, r, 'status')) === STATUS.PAY_DELIVERED &&
          (num_(get_(Pay, r, 'round')) || 1) === round) {
        const recip = lower_(get_(Pay, r, 'deliveredTo'));
        const payer = lower_(get_(Pay, r, 'email'));
        if (recip && payer) {
          deliveredMap[recip] = deliveredMap[recip] || {};
          let amt = num_(get_(Pay, r, 'amount'));
          if ((podName === 'Beta Pod' || payer.indexOf('sample') >= 0) && amt === 1) amt = 1000;
          deliveredMap[recip][payer] = (deliveredMap[recip][payer] || 0) + amt;
        }
      }
    });

    // 4. Slots from Savings
    const sRows = podSavingsRows_(podName);
    const slots = [];
    const maxSlots = Math.max(podMembers.length, CONFIG.MAX_POD_SIZE);
    const delivThisRound = deliveredThisRound_(podName);

    for (let slotNum = 1; slotNum <= maxSlots; slotNum++) {
      const sRow = sRows.find(r => num_(get_(S, r, 'cycle')) === slotNum);
      const email = sRow ? lower_(get_(S, sRow, 'email')) : (podMembers[slotNum - 1] ? podMembers[slotNum - 1].email : '');
      const u = everyone[email];
      const pDate = sRow ? get_(S, sRow, 'payoutDate') : '';
      const isDeliv = !!(email && (deliveredPayouts[email] || delivThisRound[email]));
      
      const sharedSlotConf = getSharedSlots_(podName).find(x => num_(x.slot) === slotNum);
      let rName = u ? u.name : (email || ('Slot ' + slotNum));
      let isSlotShared = false;
      let sharedDetail = null;
      if (sharedSlotConf) {
        isSlotShared = true;
        const u1 = everyone[lower_(sharedSlotConf.primaryEmail)];
        const u2 = everyone[lower_(sharedSlotConf.partnerEmail)];
        const n1 = u1 ? u1.name : sharedSlotConf.primaryEmail;
        const n2 = u2 ? u2.name : sharedSlotConf.partnerEmail;
        rName = n1 + ' & ' + n2 + ' (Shared GHS ' + (sharedSlotConf.primaryPayout || 3000) + ' each)';
        sharedDetail = {
          primaryName: n1,
          primaryEmail: sharedSlotConf.primaryEmail,
          partnerName: n2,
          partnerEmail: sharedSlotConf.partnerEmail,
          contribution: sharedSlotConf.primaryContribution || 500,
          payout: sharedSlotConf.primaryPayout || 3000
        };
      }

      slots.push({
        slot: slotNum,
        recipientEmail: email,
        recipientName: rName,
        recipientPhone: u ? u.phone : '',
        recipientMemberId: u ? u.memberId : '',
        recipientKey: email ? memberKey_(email) : '',
        payoutDate: isDate_(pDate) ? fmt_(pDate) : (clean_(pDate) || 'Pending cycle start'),
        isoDate: iso_(pDate),
        payoutAmount: sRow ? (num_(get_(S, sRow, 'payoutAmount')) || payoutAmt) : payoutAmt,
        contributionRequired: singleContribution,
        isDelivered: isDeliv,
        deliveryInfo: deliveredPayouts[email] || null,
        isShared: isSlotShared,
        sharedDetail: sharedDetail
      });
    }

    let nextFound = false;
    slots.forEach(s => {
      if (s.isDelivered) {
        s.status = 'DELIVERED';
      } else if (!nextFound) {
        s.status = (s.isoDate && s.isoDate < today) ? 'OVERDUE' : 'CURRENT';
        nextFound = true;
      } else {
        s.status = 'UPCOMING';
      }
    });

    // 5. Build cycle details with simulated wallet deductions across undelivered cycles
    const runningWallets = Object.assign({}, memberWallets);

    const cycles = slots.map(s => {
      const cycleMembers = podMembers.map(m => {
        const email = lower_(m.email);
        const u = everyone[email];
        const sharedMemberInfo = isSharedMember_(podName, email);
        const req = sharedMemberInfo.isShared ? sharedMemberInfo.contribution : s.contributionRequired;
        const currentWallet = runningWallets[email] || 0;
        const startWallet = memberWallets[email] || 0;

        let memStatus = '';
        let paidAmt = 0;
        let shortfall = 0;
        let isCovered = false;

        if (s.isDelivered) {
          const deliveredAmt = (deliveredMap[s.recipientEmail] || {})[email] || 0;
          if (deliveredAmt >= req) {
            memStatus = 'PAID';
            paidAmt = deliveredAmt;
            isCovered = true;
            shortfall = 0;
          } else if (deliveredAmt > 0) {
            memStatus = 'PARTIAL';
            paidAmt = deliveredAmt;
            isCovered = false;
            shortfall = req - deliveredAmt;
          } else {
            memStatus = 'UNPAID';
            paidAmt = 0;
            isCovered = false;
            shortfall = req;
          }
        } else {
          // Undelivered cycle
          if (currentWallet >= req) {
            isCovered = true;
            paidAmt = req;
            shortfall = 0;
            memStatus = (s.status === 'CURRENT' || s.status === 'OVERDUE') ? 'PAID' : 'COVERED_BY_WALLET';
            runningWallets[email] = currentWallet - req;
          } else if (currentWallet > 0) {
            isCovered = false;
            paidAmt = currentWallet;
            shortfall = req - currentWallet;
            memStatus = 'INSUFFICIENT_WALLET';
            runningWallets[email] = 0;
          } else {
            isCovered = false;
            paidAmt = 0;
            shortfall = req;
            memStatus = 'UNPAID';
            runningWallets[email] = 0;
          }
        }

        return {
          key: memberKey_(email),
          name: m.name,
          email: email,
          phone: m.phone,
          memberId: u ? u.memberId : '',
          walletBalance: startWallet,
          simulatedWalletRemaining: runningWallets[email] || 0,
          required: req,
          paid: paidAmt,
          shortfall: shortfall,
          isCovered: isCovered,
          status: memStatus,
          isShared: sharedMemberInfo.isShared,
          isPrimary: sharedMemberInfo.isPrimary || false,
          isPartner: sharedMemberInfo.isPartner || false,
          hasOwnSlot: sharedMemberInfo.hasOwnSlot || false,
          partnerName: sharedMemberInfo.partnerName || '',
          partnerEmail: sharedMemberInfo.partnerEmail || '',
          primaryName: sharedMemberInfo.primaryName || '',
          primaryEmail: sharedMemberInfo.primaryEmail || '',
          shareContribution: sharedMemberInfo.partnerShare || sharedMemberInfo.contribution || 0,
          sharePayout: sharedMemberInfo.payout || 0
        };
      });

      const coveredCount = cycleMembers.filter(cm => cm.isCovered).length;
      const unpaidCount = cycleMembers.filter(cm => !cm.isCovered).length;
      const totalShortfall = cycleMembers.reduce((sum, cm) => sum + cm.shortfall, 0);
      const totalCollected = cycleMembers.reduce((sum, cm) => sum + cm.paid, 0);

      return {
        slot: s.slot,
        recipientName: s.recipientName,
        recipientEmail: s.recipientEmail,
        recipientPhone: s.recipientPhone,
        recipientMemberId: s.recipientMemberId,
        recipientKey: s.recipientKey,
        payoutDate: s.payoutDate,
        isoDate: s.isoDate,
        payoutAmount: s.payoutAmount,
        contributionRequired: s.contributionRequired,
        status: s.status,
        isDelivered: s.isDelivered,
        coveredCount: coveredCount,
        unpaidCount: unpaidCount,
        totalMembers: podMembers.length,
        totalExpected: s.payoutAmount,
        totalCollected: totalCollected,
        totalShortfall: totalShortfall,
        members: cycleMembers
      };
    });

    const currentCycle = cycles.find(c => c.status === 'CURRENT' || c.status === 'OVERDUE') || cycles[0] || null;
    const totalPodShortfall = cycles.reduce((sum, c) => sum + (c.isDelivered ? 0 : c.totalShortfall), 0);
    const activeUnpaidCount = currentCycle ? currentCycle.unpaidCount : 0;

    result[podName] = {
      podName: podName,
      status: podStatus,
      round: round,
      payoutAmount: payoutAmt,
      memberCount: podMembers.length,
      singleContribution: singleContribution,
      activeUnpaidCount: activeUnpaidCount,
      totalPodShortfall: totalPodShortfall,
      currentCycleSlot: currentCycle ? currentCycle.slot : 1,
      sharedSlots: getSharedSlots_(podName),
      cycles: cycles,
      members: podMembers.map(m => {
        const sh = isSharedMember_(podName, m.email);
        return {
          key: memberKey_(m.email),
          name: m.name,
          email: m.email,
          phone: m.phone,
          memberId: (everyone[lower_(m.email)] || {}).memberId || '',
          walletBalance: memberWallets[lower_(m.email)] || 0,
          isShared: sh.isShared,
          isPrimary: sh.isPrimary || false,
          isPartner: sh.isPartner || false,
          hasOwnSlot: sh.hasOwnSlot || false,
          requiredContribution: sh.isShared ? sh.contribution : singleContribution
        };
      })
    };
  });

  return result;
}

// ---------------------------------------------------------------------------
// 10. PUBLIC API: DOCUMENTS
// ---------------------------------------------------------------------------
function listDocuments(token) {
  return run_(() => {
    const me = session_(token);
    const it = DriveApp.getFolderById(CONFIG.SHARED_FOLDER_ID).getFiles();
    const files = [];
    while (it.hasNext()) {
      const f = it.next();
      const memberDoc = CONFIG.MEMBER_DOCS.test(f.getName());
      if (!memberDoc && !me.isAdmin) continue;           // members only see member documents
      files.push({ id: f.getId(), name: f.getName(), mimeType: f.getMimeType(), updated: fmt_(f.getLastUpdated()),
                   privateDoc: !memberDoc });
    }
    files.sort((a, b) => a.name.localeCompare(b.name));
    return { files: files };
  }, false);
}

function openDocument(token, fileId) {
  return run_(() => {
    const me = session_(token);
    if (!/^[\w-]{10,100}$/.test(String(fileId || ''))) fail_('Unknown document.');
    const f = DriveApp.getFileById(fileId);
    let inFolder = false;
    const parents = f.getParents();
    while (parents.hasNext()) { if (parents.next().getId() === CONFIG.SHARED_FOLDER_ID) inFolder = true; }
    if (!inFolder) fail_('That document is not in the shared group folder.');
    const memberDoc = CONFIG.MEMBER_DOCS.test(f.getName());
    if (!memberDoc && !me.isAdmin) fail_('That document is not available to members.');
    const mime = f.getMimeType();
    if (mime.indexOf('image/') === 0 && f.getSize() < 4 * 1024 * 1024) {
      return { name: f.getName(), kind: 'image', src: 'data:' + mime + ';base64,' + Utilities.base64Encode(f.getBlob().getBytes()) };
    }
    if (!memberDoc) {
      // Admin-only file: never shared by link. Opens in Drive, where the admin must be signed in as a Google account with access.
      return { name: f.getName(), kind: 'link', src: 'https://drive.google.com/file/d/' + fileId + '/view' };
    }
    return { name: f.getName(), kind: 'embed', src: previewLink_(f) };
  }, false);
}

// ---------------------------------------------------------------------------
// 11. PUBLIC API: SWAPS, VOTING, MESSAGES, NEXT OF KIN  (members)
// ---------------------------------------------------------------------------

// A slot can move only if its payout has not happened: not delivered this round and date not passed
function swapBlocker_(email, podName, self, name) {
  const S = table_('Savings');
  const row = savingsRowFor_(email, podName);
  if (!row) return self ? 'You do not have a payout slot yet.' : name + ' does not have a payout slot yet.';
  if (deliveredThisRound_(podName)[email]) {
    return (self ? 'You have' : name + ' has') + ' already received this round\'s payout, so that slot cannot be swapped.';
  }
  const d = get_(S, row, 'payoutDate');
  if (isDate_(d) && iso_(d) < iso_(new Date())) {
    return (self ? 'Your' : name + '\'s') + ' payout date has passed, so that slot cannot be swapped.';
  }
  return '';
}

function requestSwap(token, targetKey) {
  return run_(() => {
    const me = requireMember_(token);
    const t = resolve_(targetKey);
    if (!t || t.isAdmin || t.inactive || t.pod !== me.pod) fail_('You can only swap with a member of your own pod.');
    if (t.email === me.email) fail_('You cannot swap with yourself.');
    const block = swapBlocker_(me.email, me.pod, true) || swapBlocker_(t.email, me.pod, false, t.name);
    if (block) fail_(block);
    const W = table_('SwapRequests');
    const pair = [me.email, t.email].sort().join('|');
    const dup = W.rows.some(r => clean_(get_(W, r, 'status')).toUpperCase() === STATUS.SWAP_PENDING &&
      [lower_(get_(W, r, 'requester')), lower_(get_(W, r, 'target'))].sort().join('|') === pair);
    if (dup) fail_('There is already a pending swap between you and ' + t.name + '.');
    add_(W, { id: uuid_(), requester: me.email, target: t.email, podName: me.pod, status: STATUS.SWAP_PENDING, date: new Date() });
    mail_([t.email], 'Slot swap request from ' + me.name,
      me.name + ' has asked to swap payout slots with you. Sign in to the portal (Slot Swaps tab) to accept or decline.');
    return { message: 'Swap request sent to ' + t.name + '.' };
  }, true, token);
}

function respondSwap(token, swapId, accept) {
  return run_(() => {
    const me = requireMember_(token);
    const W = table_('SwapRequests');
    const row = W.rows.find(r => clean_(get_(W, r, 'id')) === clean_(swapId));
    if (!row) fail_('Swap request not found.');
    if (lower_(get_(W, row, 'target')) !== me.email) fail_('Only the member who received this request can answer it.');
    if (clean_(get_(W, row, 'status')).toUpperCase() !== STATUS.SWAP_PENDING) fail_('This request is no longer pending.');
    const requester = users_()[lower_(get_(W, row, 'requester'))];
    const pod = clean_(get_(W, row, 'podName')) || me.pod;
    set_(W, row, 'resolvedAt', new Date());
    if (!accept) { set_(W, row, 'status', STATUS.SWAP_DECLINED); return { message: 'Swap declined.' }; }
    if (!requester || requester.inactive || requester.pod !== pod || me.pod !== pod) {
      set_(W, row, 'status', STATUS.SWAP_CANCELLED);
      return { message: 'This swap can no longer go ahead because the other member is not in the pod.' };
    }
    // Re-check at acceptance time: a payout may have happened since the request
    const block = swapBlocker_(requester.email, pod, false, requester.name) || swapBlocker_(me.email, pod, true);
    if (block) { set_(W, row, 'status', STATUS.SWAP_CANCELLED); return { message: 'Swap cancelled. ' + block, cancelled: true }; }

    const S = table_('Savings');
    const a = savingsRowFor_(requester.email, pod), b = savingsRowFor_(me.email, pod);
    ['cycle', 'payoutDate'].forEach(k => { const tmp = get_(S, a, k); set_(S, a, k, get_(S, b, k)); set_(S, b, k, tmp); });
    const stamp = fmt_(new Date());
    set_(S, a, 'notes', 'Swapped with ' + me.name + ' on ' + stamp);
    set_(S, b, 'notes', 'Swapped with ' + requester.name + ' on ' + stamp);
    set_(W, row, 'status', STATUS.SWAP_ACCEPTED);
    audit_(me.email, 'Slot swap accepted', requester.email, pod + ': ' + requester.name + ' <-> ' + me.name);
    announce_(pod, 'Slot swap approved', requester.name + ' and ' + me.name + ' have swapped payout slots by mutual agreement.', me.email);
    return { message: 'Swap accepted. Your new slot and date are on the Home tab.' };
  }, true, token);
}

function castVote(token, proposalId, choice) {
  return run_(() => {
    const me = requireMember_(token);
    choice = clean_(choice).toUpperCase();
    if (['FOR', 'AGAINST', 'ABSTAIN'].indexOf(choice) < 0) fail_('Invalid vote.');
    const Pr = table_('Proposals');
    const row = Pr.rows.find(r => clean_(get_(Pr, r, 'id')) === clean_(proposalId));
    if (!row) fail_('Proposal not found.');
    const pod = recPod_(get_(Pr, row, 'podName'));
    if (pod !== 'ALL' && pod !== me.pod) fail_('This proposal is not for your pod.');
    if (clean_(get_(Pr, row, 'status')).toUpperCase() === STATUS.PROP_CLOSED) fail_('Voting on this proposal has closed.');
    let votes = {};
    try { votes = JSON.parse(get_(Pr, row, 'votes') || '{}'); } catch (e) { votes = {}; }
    votes[me.email] = { choice: choice, at: fmtTime_(new Date()) };
    set_(Pr, row, 'votes', JSON.stringify(votes));
    return { message: 'Your vote (' + choice + ') is recorded.' };
  }, true, token);
}

function sendMessage(token, recipients, subject, body, notifyByEmail) {
  return run_(() => {
    const me = session_(token);
    subject = text_(subject, CONFIG.LIMITS.title).replace(/[\r\n]+/g, ' ').trim(); body = text_(body, CONFIG.LIMITS.body);
    const keys = (Array.isArray(recipients) ? recipients : []).map(lower_).filter(Boolean)
      .filter((e, i, a) => a.indexOf(e) === i).slice(0, 50);
    if (!keys.length) fail_('Choose at least one recipient.');
    if (!subject || !body) fail_('Add a subject and a message.');
    const allowed = {};
    members_().forEach(m => { if (me.isAdmin || m.pod === me.pod) allowed[m.email] = true; });
    admins_().forEach(a => { allowed[a.email] = true; });
    const list = keys.map(k => { const u = resolve_(k); return u ? u.email : ''; });
    list.forEach(e => { if (!e || !allowed[e]) fail_('You can only message members of your pod or the Board Admin.'); });
    const M = table_('MemberMessages');
    let note = '', emailed = false;
    if (notifyByEmail) {
      const since = Date.now() - 24 * 3600 * 1000;
      const sentToday = M.rows.filter(r => lower_(get_(M, r, 'sender')) === me.email && String(get_(M, r, 'emailed')).toUpperCase() === 'TRUE' &&
        isDate_(get_(M, r, 'date')) && get_(M, r, 'date').getTime() > since).length;
      if (!me.isAdmin && sentToday >= CONFIG.MEMBER_EMAILS_PER_DAY) {
        note = 'Saved in the portal, but not emailed: members can email at most ' + CONFIG.MEMBER_EMAILS_PER_DAY + ' messages a day.';
      } else {
        const footer = me.isAdmin ? '\n\nReply in the member portal.'
          : '\n\n--\nThis message was written by ' + me.name + ', a member of ' + me.pod + '. It is not a notice from the Board.' +
            '\nThe group never changes its collection number or payment details by message. If any message asks you to pay somewhere new, call the Board Admin before paying.' +
            '\nReply in the member portal.';
        note = mail_(list, (me.isAdmin ? '' : 'Member message: ') + subject + ' (from ' + me.name + ')', body + footer);
        emailed = !note;
      }
    }
    add_(M, { id: uuid_(), date: new Date(), sender: me.email, recipients: list.join(','),
              subject: subject, body: body, podName: me.pod || 'Admin', emailed: emailed });
    return { message: 'Message sent.' + (note ? ' ' + note : '') };
  }, true, token);
}

function saveNextOfKin(token, kin) {
  return run_(() => {
    const me = session_(token);
    kin = kin || {};
    const v = { name: text_(kin.name, CONFIG.LIMITS.name), relationship: text_(kin.relationship, CONFIG.LIMITS.name),
                phone: text_(kin.phone, CONFIG.LIMITS.phone), notes: text_(kin.notes, CONFIG.LIMITS.notes) };
    if (!v.name || !v.phone) fail_('Next of kin name and phone number are required.');
    if (!/^\+?[0-9 ]{7,20}$/.test(v.phone)) fail_('Enter the next of kin phone number using digits only.');
    v.phone = normPhone_(v.phone);
    const K = table_('NextOfKin');
    let row = K.rows.find(r => lower_(get_(K, r, 'email')) === me.email);
    if (!row) row = add_(K, { email: me.email });
    Object.keys(v).forEach(k => set_(K, row, k, v[k]));
    audit_(me.email, 'Next of kin updated', me.email, '');
    return { message: 'Next of kin saved.' };
  }, true, token);
}

function savePayoutInstruction(token, advanceAmount, notes) {
  return run_(() => {
    const me = requireMember_(token);
    if (!me.pod) fail_('You must be an active member of a pod to set payout instructions.');
    const round = podRound_(me.pod);
    const { P, row: podRow } = podFor_(me.pod);
    const podPayout = (podRow ? num_(get_(P, podRow, 'payoutAmount')) : CONFIG.DEFAULT_PAYOUT) || CONFIG.DEFAULT_PAYOUT;
    const amt = Math.max(0, Math.round(num_(advanceAmount) * 100) / 100);
    if (amt > podPayout) fail_('The advance contribution (' + money_(amt) + ') cannot exceed the scheduled payout of ' + money_(podPayout) + '.');
    const cleanNotes = text_(notes, CONFIG.LIMITS.notes);

    const srow = savingsRowFor_(me.email, me.pod);
    const slot = srow ? num_(get_(table_('Savings'), srow, 'cycle')) || '' : '';

    const PI = table_('PayoutInstructions');
    const existingRow = PI.rows.find(r =>
      lower_(get_(PI, r, 'email')) === me.email &&
      clean_(get_(PI, r, 'podName')) === me.pod &&
      (num_(get_(PI, r, 'round')) || 1) === round &&
      clean_(get_(PI, r, 'status')).toUpperCase() === 'PENDING'
    );
    const now = new Date();
    if (existingRow) {
      set_(PI, existingRow, 'advanceAmount', amt);
      set_(PI, existingRow, 'notes', cleanNotes);
      set_(PI, existingRow, 'updatedAt', now);
      if (slot) set_(PI, existingRow, 'slot', slot);
    } else {
      add_(PI, {
        id: 'PI-' + uuid_().replace(/-/g, '').slice(0, 10).toUpperCase(),
        email: me.email,
        podName: me.pod,
        round: round,
        slot: slot,
        advanceAmount: amt,
        notes: cleanNotes,
        status: 'PENDING',
        createdAt: now,
        updatedAt: now
      });
    }

    audit_(me.email, 'Payout preference updated', me.email, me.pod + ', round ' + round + (slot ? ', slot ' + slot : '') +
      ', advance requested: ' + money_(amt) + (cleanNotes ? ', notes: ' + cleanNotes : ''));

    return {
      message: amt > 0
        ? 'Your payout instruction has been saved: ' + money_(amt) + ' will be retained as an advance contribution towards upcoming cycles.'
        : 'Your payout instruction has been saved: Full payout will be disbursed with no advance contribution retained.'
    };
  }, true, token);
}

// ---------------------------------------------------------------------------
// 11b. PUBLIC API: MULTI-POD SWITCHER AND ACCOUNT LINKING
// ---------------------------------------------------------------------------
function switchPod(token, targetPod) {
  return run_(() => {
    targetPod = clean_(targetPod);
    if (!targetPod) fail_('Select a pod to switch to.');
    const me = session_(token, true);
    if (me.isAdmin) {
      return { message: 'Switched to ' + targetPod };
    }
    const pods = me.availablePods || [];
    const hasPod = pods.some(p => lower_(p.name) === lower_(targetPod));
    if (!hasPod) fail_('You do not belong to ' + targetPod + '.');
    const U = table_('Users');
    const sessionRow = me.sessionRow || me.row;
    set_(U, sessionRow, 'activePod', targetPod);
    cachePut_('ap:' + tokenHash_(token), targetPod, CONFIG.SESSION_HOURS * 3600);
    return { message: 'Switched to ' + targetPod };
  }, true, token);
}

function linkAccount(token, otherEmail, otherPassword) {
  return run_(() => {
    const me = session_(token);
    otherEmail = lower_(clean_(otherEmail));
    otherPassword = clean_(otherPassword);
    if (!otherEmail || !otherPassword) fail_('Enter both the email address and password of the account you want to link.');
    if (!validEmail_(otherEmail)) fail_('Enter a valid email address.');

    const myEmail = lower_(me.loginEmail || me.email);
    if (otherEmail === myEmail) fail_('You cannot link an account to itself.');
    if (loginLocked_(otherEmail)) {
      fail_('Too many failed password attempts for ' + otherEmail + '. Try again in ' + CONFIG.LOCKOUT_MINUTES + ' minutes.');
    }

    const U = table_('Users');
    const otherRow = findUser_(otherEmail);
    if (!otherRow) fail_('No account found for ' + otherEmail + '. Check the email address or register first.');

    if (isRemovedRow_(U, otherRow)) fail_('The account for ' + otherEmail + ' has been removed from the group.');
    if (isPendingRow_(U, otherRow) || isRejectedRow_(U, otherRow)) fail_('The account for ' + otherEmail + ' is not an active member account.');
    if (isAdminRow_(U, otherRow) || me.isAdmin) fail_('Admin accounts cannot be linked to member accounts.');

    if (!verifyPassword_(U, otherRow, otherPassword)) {
      loginFailed_(otherEmail);
      audit_(myEmail, 'Failed account link attempt', otherEmail, 'Incorrect password');
      fail_('Incorrect password for ' + otherEmail + '.');
    }
    cacheRemove_('lf:' + otherEmail);

    const existing = getLinkedEmailsCluster_(myEmail);
    if (existing.indexOf(otherEmail) >= 0) {
      fail_('These accounts are already linked.');
    }

    const otherCluster = getLinkedEmailsCluster_(otherEmail);
    const combined = {};
    existing.forEach(e => { combined[e] = true; });
    otherCluster.forEach(e => { combined[e] = true; });
    combined[myEmail] = true;
    combined[otherEmail] = true;
    const allEmails = Object.keys(combined);

    allEmails.forEach(e => {
      const r = findUser_(e);
      if (r) {
        const others = allEmails.filter(x => x !== e);
        set_(U, r, 'linkedEmails', others.join(','));
      }
    });

    try {
      const L = table_('LinkedAccounts');
      add_(L, { id: uuid_(), email1: myEmail, email2: otherEmail, linkedAt: new Date(), linkedBy: myEmail });
    } catch (e) {
      console.warn('Could not write to LinkedAccounts sheet: ' + e.message);
    }

    audit_(myEmail, 'Accounts linked', otherEmail, 'Linked ' + myEmail + ' and ' + otherEmail);
    mail_([otherEmail], CONFIG.APP_NAME + ': account linked',
      'Hello,\n\nYour account (' + otherEmail + ') was just linked to ' + myEmail + ' so both pods can be viewed from one login.\n\n' +
      'If you did not authorize this, sign in to the portal immediately, change your password, unlink the account under My Account, and notify the Board Admin.', true);
    invalidate_('Users');
    return { message: 'Successfully linked ' + otherEmail + '! You can now switch between pods anytime.' };
  }, true, token);
}

function unlinkAccount(token, emailToUnlink) {
  return run_(() => {
    const me = session_(token);
    emailToUnlink = lower_(clean_(emailToUnlink));
    const myEmail = lower_(me.loginEmail || me.email);
    if (!emailToUnlink) fail_('Specify an account to unlink.');
    if (emailToUnlink === myEmail) fail_('You cannot unlink your currently signed-in account.');

    const U = table_('Users');
    const cluster = getLinkedEmailsCluster_(myEmail);
    const otherRow = findUser_(emailToUnlink);

    // Strip emailToUnlink from every member in the cluster to sever transitive links cleanly
    cluster.forEach(e => {
      if (e === emailToUnlink) return;
      const r = findUser_(e);
      if (r) {
        const cur = clean_(get_(U, r, 'linkedEmails')).split(',').map(lower_).filter(Boolean);
        const upd = cur.filter(x => x !== emailToUnlink);
        set_(U, r, 'linkedEmails', upd.join(','));
      }
    });
    if (otherRow) {
      const cur = clean_(get_(U, otherRow, 'linkedEmails')).split(',').map(lower_).filter(Boolean);
      const upd = cur.filter(e => cluster.indexOf(e) < 0 && e !== myEmail);
      set_(U, otherRow, 'linkedEmails', upd.join(','));
    }

    const myRow = findUser_(myEmail);
    audit_(myEmail, 'Accounts unlinked', emailToUnlink, 'Unlinked ' + myEmail + ' and ' + emailToUnlink);
    invalidate_('Users');
    cacheRemove_('ap:' + tokenHash_(token));
    if (myRow) set_(U, myRow, 'activePod', '');

    return { message: 'Successfully unlinked ' + emailToUnlink + '.' };
  }, true, token);
}

// ---------------------------------------------------------------------------
// 12. PUBLIC API: ADMIN
//     Functions with a `force` argument return { needsConfirm, warnings } first
//     when something looks risky; the page asks, then calls again with force.
// ---------------------------------------------------------------------------
function podFor_(podName) {
  const P = ensurePods_();
  const pod = findPod_(podName);
  if (!pod) fail_('Pod not found.');
  return { P: P, row: pod, name: clean_(get_(P, pod, 'podName')) };
}

function adminStartCycle(token, podName, startIso, frequency, amount, force) {
  return run_(() => {
    const me = requireAdmin_(token);
    const { P, row: pod, name } = podFor_(podName);
    if (CONFIG.FREQUENCIES.indexOf(frequency) < 0) fail_('Choose a valid payout frequency.');
    const amt = num_(amount);
    if (amt <= 0) fail_('Enter a payout amount above zero.');
    const start = parseDay_(startIso);
    const order = orderedPodMembers_(name);
    if (!order.length) fail_(name + ' has no members yet.');

    const S = table_('Savings');
    const warnings = [];
    if (order.length < CONFIG.MAX_POD_SIZE) warnings.push(name + ' has only ' + order.length + ' of ' + CONFIG.MAX_POD_SIZE + ' members.');
    const hasDates = podSavingsRows_(name).some(r => isDate_(get_(S, r, 'payoutDate')) || /\d/.test(String(get_(S, r, 'payoutDate'))));
    if (clean_(get_(P, pod, 'status')).toUpperCase() === STATUS.POD_ACTIVE || hasDates) {
      warnings.push(name + ' already has payout dates. Starting again will REPLACE them (slot order is kept).');
    }
    if (Object.keys(deliveredThisRound_(name)).length) {
      warnings.push('Some members of ' + name + ' already received a payout this round. Use "Start next round" instead if the round is finished.');
    }
    if (iso_(start) < iso_(new Date())) warnings.push('The first payout date is in the past.');
    if (warnings.length && !force) return { needsConfirm: true, warnings: warnings };

    const dates = writeSchedule_(name, order.map(m => m.email), start, frequency, amt, 'Cycle started (' + frequency + ')');
    const cancelled = cancelPendingSwaps_(name);
    set_(P, pod, 'status', STATUS.POD_ACTIVE);
    set_(P, pod, 'startDate', start);
    set_(P, pod, 'frequency', frequency);
    set_(P, pod, 'payoutAmount', amt);
    set_(P, pod, 'memberCount', order.length);
    if (!num_(get_(P, pod, 'round'))) set_(P, pod, 'round', 1);

    const lines = order.map((m, i) => 'Slot ' + (i + 1) + ': ' + m.name + ' - ' + fmt_(dates[i])).join('\n');
    const body = 'The savings cycle for ' + name + ' has started.\n\nFrequency: ' + frequency +
      '\nPayout per slot: ' + money_(amt) + '\n\n' + lines + '\n\nSlots follow signup order. Check the Home tab for your date.' +
      (cancelled ? '\n\nPending slot swap requests were cancelled because the schedule changed.' : '');
    announce_(name, name + ' savings cycle is live', body, me.email);
    audit_(me.email, 'Cycle started', '', name + ', ' + frequency + ', ' + money_(amt) + ', first payout ' + fmt_(start));
    const note = mail_(podEmails_(name), name + ' savings cycle is live', body);
    return { message: name + ' started with ' + order.length + ' members.' + (note ? ' ' + note : '') };
  }, true, token);
}

function adminRotatePod(token, podName, startIso, force) {
  return run_(() => {
    const me = requireAdmin_(token);
    const { P, row: pod, name } = podFor_(podName);
    const members = orderedPodMembers_(name);
    if (members.length < 2) fail_('A pod needs at least two members to rotate.');
    const start = parseDay_(startIso);
    const got = deliveredThisRound_(name);
    const unpaid = members.filter(m => !got[m.email]).map(m => m.name);
    const warnings = [];
    if (unpaid.length) warnings.push('Not yet marked as paid out this round: ' + unpaid.join(', ') + '. They will lose their place in this round.');
    if (iso_(start) < iso_(new Date())) warnings.push('The first payout date is in the past.');
    if (warnings.length && !force) return { needsConfirm: true, warnings: warnings };

    const order = members.map(m => m.email);
    if (CONFIG.ROTATION === 'FIRST_TO_LAST') order.push(order.shift()); else order.unshift(order.pop());
    const S = table_('Savings');
    const freq = CONFIG.FREQUENCIES.indexOf(clean_(get_(P, pod, 'frequency'))) >= 0 ? clean_(get_(P, pod, 'frequency')) : 'Semi-monthly';
    const firstRow = podSavingsRows_(name)[0];
    const amt = num_(get_(P, pod, 'payoutAmount')) || num_(get_(S, firstRow, 'payoutAmount')) || CONFIG.DEFAULT_PAYOUT;
    const round = (num_(get_(P, pod, 'round')) || 1) + 1;
    const dates = writeSchedule_(name, order, start, freq, amt, 'Round ' + round + ' (rotated)');
    cancelPendingSwaps_(name);
    set_(P, pod, 'round', round);
    set_(P, pod, 'startDate', start);
    set_(P, pod, 'status', STATUS.POD_ACTIVE);
    const lines = order.map((e, i) => 'Slot ' + (i + 1) + ': ' + users_()[e].name + ' - ' + fmt_(dates[i])).join('\n');
    const body = 'Round ' + round + ' of ' + name + ' begins with the rotated slot order:\n\n' + lines;
    announce_(name, name + ': round ' + round + ' schedule', body, me.email);
    audit_(me.email, 'Round rotated', '', name + ', round ' + round + ', first payout ' + fmt_(start));
    const note = mail_(podEmails_(name), name + ': round ' + round + ' schedule', body);
    return { message: name + ' rotated. Round ' + round + ' starts ' + fmt_(start) + '.' + (note ? ' ' + note : '') };
  }, true, token);
}

function parseInputDate_(val) {
  if (!val) return new Date();
  if (isDate_(val)) return val;
  const s = String(val).trim();
  const mIso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (mIso) {
    const yr = Number(mIso[1]), mon = Number(mIso[2]) - 1, day = Number(mIso[3]);
    const hr = mIso[4] ? Number(mIso[4]) : 12;
    const min = mIso[5] ? Number(mIso[5]) : 0;
    return new Date(yr, mon, day, hr, min);
  }
  const mFmt = s.match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})/i);
  if (mFmt) {
    const mi = MONTHS_.findIndex(x => x.indexOf(mFmt[2].toLowerCase()) === 0);
    if (mi >= 0) return new Date(Number(mFmt[3]), mi, Number(mFmt[1]), 12, 0);
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? new Date() : d;
}

function adminLogPayment(token, memberKey, amount, reference, force, paymentDate) {
  return run_(() => {
    const me = requireAdmin_(token);
    const m = resolve_(memberKey);
    if (!m || m.isAdmin || m.inactive) fail_('Choose an active pod member.');
    const amt = Math.round(num_(amount) * 100) / 100;
    if (amt <= 0) fail_('Enter an amount above zero.');

    const { P, row: podRow } = podFor_(m.pod);
    const podPayout = (podRow ? num_(get_(P, podRow, 'payoutAmount')) : CONFIG.DEFAULT_PAYOUT) || CONFIG.DEFAULT_PAYOUT;
    const podMembers = orderedPodMembers_(m.pod);
    const activeCount = podMembers.length || CONFIG.MAX_POD_SIZE;
    const baseSingle = Math.round(podPayout / activeCount) || 1000;
    const sharedInfo = isSharedMember_(m.pod, m.email);
    const single = sharedInfo.isShared ? sharedInfo.contribution : baseSingle;
    const maxCycles = Math.max(activeCount, CONFIG.MAX_POD_SIZE);
    const refClean = clean_(reference);

    // Allow single-cycle payments, clean multi-cycle lump sums (e.g. 2,000, 3,000, ... up to 2 rounds),
    // and shared-slot partner combinations without requiring an explanatory note.
    const cyclesRatio = single > 0 ? (amt / single) : 0;
    const isCleanMultiple = single > 0 && Math.abs(cyclesRatio - Math.round(cyclesRatio)) < 0.001 &&
      Math.round(cyclesRatio) >= 1 && Math.round(cyclesRatio) <= maxCycles * 2;
    const isPartnerCombo = sharedInfo.hasOwnSlot && [500, 1000, 1500, 2000, 3000].indexOf(amt) >= 0;
    const isStandard = isCleanMultiple || isPartnerCombo;
    if (!isStandard && (!refClean || refClean.length < 3)) {
      fail_('The payment amount (' + money_(amt) + ') is not a standard cycle multiple of ' + money_(single) + '. Please add a comment or explanatory note in the reference field to explain this amount.');
    }

    const Pay = table_('Payments');
    let existingPendingTotal = 0;
    Pay.rows.forEach(r => {
      if (payPod_(Pay, r) === m.pod && lower_(get_(Pay, r, 'email')) === m.email && clean_(get_(Pay, r, 'status')).indexOf('Posted') === 0) {
        existingPendingTotal += num_(get_(Pay, r, 'amount'));
      }
    });
    existingPendingTotal = Math.round(existingPendingTotal * 100) / 100;

    if (!force) {
      const warnings = [];
      if (pendingPaymentExists_(m.email, m.pod)) {
        warnings.push(m.name + ' already has ' + money_(existingPendingTotal) + ' awaiting delivery in ' + m.pod + '. Log this ' + money_(amt) + ' payment anyway (excess will stay in their wallet for upcoming cycles)?');
      }
      if (!isStandard) {
        warnings.push('The logged amount (' + money_(amt) + ') is not an exact multiple of ' + money_(single) + '. Reason provided: "' + refClean + '". Log this amount anyway?');
      }
      if (warnings.length) return { needsConfirm: true, warnings: warnings };
    }

    const round = podRound_(m.pod);
    const payDate = paymentDate ? parseInputDate_(paymentDate) : new Date();

    // Split any lump-sum payment cleanly across cycle boundaries so each cycle consumes up to `single`
    // and advances remain in the member's wallet for future cycles.
    const chunks = [];
    const mod = single > 0 ? Math.round((existingPendingTotal % single) * 100) / 100 : 0;
    const firstCap = mod > 0.001 ? Math.round((single - mod) * 100) / 100 : single;
    const firstIsAdvance = existingPendingTotal >= single - 0.001;
    let rem = amt;
    while (rem > 0.001) {
      const cap = chunks.length === 0 ? firstCap : single;
      const chunkAmt = Math.round(Math.min(rem, cap) * 100) / 100;
      const isAdvance = chunks.length > 0 || firstIsAdvance;
      const isCompletion = chunks.length === 0 && mod > 0.001;
      const isPartial = chunkAmt < cap - 0.001;
      chunks.push({ amount: chunkAmt, isAdvance: isAdvance, isCompletion: isCompletion, isPartial: isPartial });
      rem = Math.round((rem - chunkAmt) * 100) / 100;
    }

    const totalChunks = chunks.length;
    const refTrim = text_(reference, CONFIG.LIMITS.ref);
    chunks.forEach((ch, idx) => {
      let note = '';
      if (totalChunks > 1) {
        const label = ch.isAdvance
          ? (ch.isPartial ? 'Partial advance for upcoming cycle' : 'Advance for upcoming cycle')
          : (ch.isCompletion ? 'Cycle balance completion' : 'Cycle contribution');
        note = (refTrim ? refTrim + ' - ' : '') + label + ' (' + (idx + 1) + ' of ' + totalChunks + ')' +
          (sharedInfo.isShared ? ' [Shared ' + money_(single) + ']' : '');
      } else if (ch.isAdvance) {
        const label = ch.isPartial ? 'Partial advance for upcoming cycle' : 'Advance for upcoming cycle';
        note = (refTrim ? refTrim + ' - ' : '') + label + (sharedInfo.isShared ? ' [Shared ' + money_(single) + ']' : '');
      } else {
        note = refTrim || (sharedInfo.isShared && amt === single ? 'Shared cycle contribution' : (ch.isCompletion ? 'Cycle balance completion' : ''));
      }
      add_(Pay, { email: m.email, date: payDate, amount: ch.amount, status: STATUS.PAY_PENDING,
                  notes: note, podName: m.pod, round: round, loggedBy: me.email });
    });

    const approxCycles = single > 0 ? Math.round((amt / single) * 100) / 100 : 1;
    const cycleDesc = totalChunks > 1
      ? ' (split into ' + totalChunks + ' entries across cycles)'
      : (chunks[0] && chunks[0].isAdvance ? ' (credited to wallet as advance)' : '');

    if (totalChunks > 1) {
      audit_(me.email, 'Lump-sum payment logged (' + approxCycles + ' cycles)', m.email,
        money_(amt) + ' split into ' + chunks.map(c => money_(c.amount)).join(' + ') + (refTrim ? ', ref: ' + refTrim : '') + ' on ' + fmt_(payDate));
    } else {
      audit_(me.email, 'Payment logged', m.email, money_(amt) + (refTrim ? ', ref ' + refTrim : '') + ' on ' + fmt_(payDate));
    }

    const paid = {};
    Pay.rows.forEach(r => {
      if (payPod_(Pay, r) === m.pod && clean_(get_(Pay, r, 'status')).indexOf('Posted') === 0) paid[lower_(get_(Pay, r, 'email'))] = true;
    });
    const k = podMembers.filter(x => paid[x.email]).length;
    const total = activeCount;
    const coverText = amt > single
      ? (isCleanMultiple ? ' (covers ' + Math.round(cyclesRatio) + ' cycles)' : ' (includes advance balance)')
      : '';
    announce_(m.pod, '\uD83C\uDF89 Payment Received: ' + m.name,
      'Great news team! ' + m.name + ' has successfully made a contribution of ' + money_(amt) + coverText + '. ' +
      'Payment status: Posted & awaiting final delivery to this cycle\'s payout recipient. Keep up the strong momentum! \uD83D\uDCAA', me.email);
    const note = mail_([m.email], 'Payment received: ' + money_(amt),
      'Hi ' + m.name.split(' ')[0] + ',\n\nYour payment of ' + money_(amt) + coverText +
      ' has been posted to your account' + (totalChunks > 1 ? ' across ' + totalChunks + ' cycle entries' : '') +
      ' and will be applied automatically to your cycle contributions.' +
      (refTrim ? '\nReference: ' + refTrim : ''));
    return { message: 'Payment of ' + money_(amt) + ' logged for ' + m.name + cycleDesc + '. ' + k + ' of ' + total + ' paid in ' + m.pod + '.' + (note ? ' ' + note : '') };
  }, true, token);
}

function adminMarkDelivered(token, podName, recipientKey, reference, force, splits, advanceAmount, offsetContribution) {
  return run_(() => {
    const me = requireAdmin_(token);
    const { P, row: podRow, name } = podFor_(podName);
    const r = resolve_(recipientKey);
    if (!r || r.isAdmin || r.pending || r.rejected) fail_('Choose the member who received the payout.');
    if (r.removed) fail_(r.name + ' has been removed from the group and cannot receive a payout.');
    if (r.pod !== name) fail_(r.name + ' is not in ' + name + '.');
    const ref = text_(reference, CONFIG.LIMITS.ref);
    const hasSplits = Array.isArray(splits) ? splits.length > 0 : !!clean_(splits) && clean_(splits) !== '[]';
    const advAmt = Math.max(0, Math.round(num_(advanceAmount) * 100) / 100);

    const got = deliveredThisRound_(name);
    if (got[r.email]) fail_(r.name + ' has already received a payout in this round. A second payout is not allowed.');

    const Pay = table_('Payments');
    const allPending = Pay.rows.filter(row => payPod_(Pay, row) === name && clean_(get_(Pay, row, 'status')).indexOf('Posted') === 0);
    const expectedPayout = (podRow ? num_(get_(P, podRow, 'payoutAmount')) : CONFIG.DEFAULT_PAYOUT) || CONFIG.DEFAULT_PAYOUT;
    const isAdv_ = row => /advance/i.test(clean_(get_(Pay, row, 'notes')));
    const sortedPending = allPending.slice().sort((a, b) => (isAdv_(a) ? 1 : 0) - (isAdv_(b) ? 1 : 0));

    // Each pod member contributes up to their required contribution for this payout cycle.
    // Additional payments (or excess portions of unsplit lump-sum rows) stay pending for future cycles.
    const podMembers = orderedPodMembers_(name);
    const singleContribution = Math.round(expectedPayout / (podMembers.length || CONFIG.MAX_POD_SIZE)) || 1000;
    const memberPaid = {};
    const rows = [];
    const splitRowEdits = [];
    const splitRemainderAdds = [];
    sortedPending.forEach(row => {
      const email = lower_(get_(Pay, row, 'email'));
      const amt = num_(get_(Pay, row, 'amount'));
      const sh = isSharedMember_(name, email);
      const maxReq = sh.isShared ? sh.contribution : singleContribution;
      const curMemberPaid = memberPaid[email] || 0;
      const needed = Math.round((maxReq - curMemberPaid) * 100) / 100;
      if (needed <= 0.001) return;
      const currentSum = rows.reduce((a, x) => a + x.amt, 0);
      if (amt <= needed + 0.001) {
        if (!expectedPayout || currentSum + amt <= expectedPayout || !rows.length) {
          memberPaid[email] = Math.round((curMemberPaid + amt) * 100) / 100;
          rows.push({ row: row, amt: amt });
        }
      } else {
        // Pre-existing unsplit lump-sum row: consume `needed` for this cycle and keep remainder as pending advance
        if (!expectedPayout || currentSum + needed <= expectedPayout || !rows.length) {
          memberPaid[email] = Math.round((curMemberPaid + needed) * 100) / 100;
          rows.push({ row: row, amt: needed });
          splitRowEdits.push({ row: row, takeAmt: needed, origAmt: amt, origNotes: clean_(get_(Pay, row, 'notes')) });
          splitRemainderAdds.push({
            email: email,
            date: get_(Pay, row, 'date') || new Date(),
            amount: Math.round((amt - needed) * 100) / 100,
            origNotes: clean_(get_(Pay, row, 'notes'))
          });
        }
      }
    });
    const cashTotal = Math.round(rows.reduce((a, x) => a + x.amt, 0) * 100) / 100;

    // Collector Self-Contribution Offset: if the recipient did not send their cycle contribution
    // because they are collecting this cycle, settle their shortfall by offsetting it from the payout.
    const sharedInfo = isSharedMember_(name, r.email);
    const rMaxReq = sharedInfo.isShared ? sharedInfo.contribution : singleContribution;
    const rPaid = memberPaid[r.email] || 0;
    const rShortfall = Math.max(0, Math.round((rMaxReq - rPaid) * 100) / 100);
    let selfOffset = 0;
    if (offsetContribution) {
      if (rShortfall <= 0.001) {
        fail_(r.name + ' has already covered their ' + money_(rMaxReq) + ' contribution for this cycle. Uncheck the contribution offset option.');
      }
      selfOffset = (typeof offsetContribution === 'number' && offsetContribution > 0)
        ? Math.min(rShortfall, Math.round(offsetContribution * 100) / 100)
        : rShortfall;
    }

    const total = Math.round((cashTotal + selfOffset) * 100) / 100;
    if (!rows.length && selfOffset <= 0) fail_('There are no pending payments in ' + name + '.');

    if (advAmt > cashTotal) {
      fail_('The advance contribution (' + money_(advAmt) + ') cannot exceed the cash collected (' + money_(cashTotal) + ')' +
        (selfOffset > 0 ? ' after the ' + money_(selfOffset) + ' cycle contribution offset' : '') + '.');
    }
    const availableForDisbursement = Math.round((cashTotal - advAmt) * 100) / 100;

    if (!ref && !hasSplits && availableForDisbursement > 0) {
      fail_('Enter the MoMo / GhanaPay transaction reference for this payout. It is the record the recipient confirms against.');
    }

    if (sharedInfo.isShared && sharedInfo.isPrimary && (!splits || splits === '[]' || (Array.isArray(splits) && !splits.length))) {
      const partnerUser = users_()[lower_(sharedInfo.partnerEmail)];
      if (partnerUser) {
        splits = [{
          name: partnerUser.name,
          phone: partnerUser.phone,
          amount: sharedInfo.payout || Math.round((total - advAmt) / 2),
          reference: ref || 'Shared Payout'
        }];
      }
    }
    const split = readSplits_(splits, availableForDisbursement, ref);
    if (!force) {
      const warnings = [];
      if (expectedPayout && total !== expectedPayout) {
        warnings.push('The ' + rows.length + ' contributions' + (selfOffset > 0 ? ' plus ' + money_(selfOffset) + ' offset' : '') +
          ' total ' + money_(total) + ', but the scheduled payout for ' + name + ' is ' + money_(expectedPayout) + '. Please check the logged payments in Payments before continuing.');
      }
      if (selfOffset > 0) {
        warnings.push('Contribution offset: ' + money_(selfOffset) + ' will be deducted from ' + r.name + '\'s payout and recorded as their settled contribution for this cycle.\n' +
          'Cash collected: ' + money_(cashTotal) + ' | Gross pot: ' + money_(total) +
          (advAmt > 0 ? ' | Advance retained: ' + money_(advAmt) : '') +
          ' | Net cash transfer to ' + r.name + ': ' + money_(split.memberShare) + (split.memberShare > 0 ? ' (' + r.phone + ', ref ' + ref + ')' : ' (no direct cash transfer to member)'));
      } else if (advAmt > 0) {
        warnings.push('Advance deduction: ' + money_(advAmt) + ' will be retained from the payout and posted as an advance payment for ' + r.name + ' towards upcoming cycles.\n' +
          'Net transfer to ' + r.name + ': ' + money_(split.memberShare) + (split.memberShare > 0 ? ' (' + r.phone + ', ref ' + ref + ')' : ' (no direct cash transfer to member)'));
      }
      if (split.list.length) {
        warnings.push('Check the split before continuing. Available for payout ' + money_(availableForDisbursement) + ':\n' +
          split.list.map(s => '  ' + money_(s.amount) + ' to ' + s.name + ', ' + s.phone + ', ref ' + s.reference).join('\n') +
          '\n  ' + money_(split.memberShare) + ' to ' + r.name + (split.memberShare > 0 ? ', ' + r.phone + ', ref ' + ref : ' (nothing to the member)'));
      }
      const next = orderedPodMembers_(name).find(m => !got[m.email]);
      if (next && next.email !== r.email) warnings.push('By the schedule, ' + next.name + ' is next to collect, not ' + r.name + '.');
      const payers = {};
      rows.forEach(x => { payers[lower_(get_(Pay, x.row, 'email'))] = true; });
      const missing = members_().filter(m => m.pod === name && !payers[m.email] && !(selfOffset >= rShortfall && m.email === r.email)).map(m => m.name);
      if (missing.length) {
        const recMissing = !payers[r.email] && selfOffset === 0;
        warnings.push('No pending contribution logged yet for: ' + missing.join(', ') + '.' +
          (recMissing ? ' (If ' + r.name + ' did not send cash because they are collecting this cycle, tick the Contribution Offset option instead.)' : ''));
      }
      if (r.pendingPhone) warnings.push(r.name + ' has an unconfirmed phone number change. Pay to the CURRENT number ' + r.phone + ' unless you have confirmed the new one by phone call.');
      if (warnings.length) return { needsConfirm: true, warnings: warnings };
    }
    const round = podRound_(name);
    const now = new Date();
    splitRowEdits.forEach(ed => {
      set_(Pay, ed.row, 'amount', ed.takeAmt);
      set_(Pay, ed.row, 'notes', (ed.origNotes ? ed.origNotes + ' - ' : '') + 'Cycle portion of ' + money_(ed.origAmt) + ' lump sum');
    });
    splitRemainderAdds.forEach(rem => {
      add_(Pay, {
        email: rem.email,
        date: rem.date,
        amount: rem.amount,
        status: STATUS.PAY_PENDING,
        notes: (rem.origNotes ? rem.origNotes + ' - ' : '') + 'Advance balance from lump-sum payment',
        podName: name,
        round: round,
        loggedBy: me.email
      });
    });
    rows.forEach(x => {
      set_(Pay, x.row, 'status', STATUS.PAY_DELIVERED);
      set_(Pay, x.row, 'deliveredTo', r.email);
      set_(Pay, x.row, 'deliveredAt', now);
      set_(Pay, x.row, 'round', round);
    });
    const srow = savingsRowFor_(r.email, name);
    const slot = srow ? num_(get_(table_('Savings'), srow, 'cycle')) || '' : '';

    if (selfOffset > 0) {
      add_(Pay, {
        email: r.email,
        date: now,
        amount: selfOffset,
        status: STATUS.PAY_DELIVERED,
        notes: 'Payout self-contribution offset (netted from round ' + round + ' slot ' + slot + ' payout' + (ref ? ', ref ' + ref : '') + ')',
        podName: name,
        round: round,
        loggedBy: me.email,
        deliveredTo: r.email,
        deliveredAt: now
      });
    }

    if (advAmt > 0) {
      const existingAdv = Pay.rows.find(row =>
        payPod_(Pay, row) === name &&
        lower_(get_(Pay, row, 'email')) === r.email &&
        clean_(get_(Pay, row, 'status')).indexOf('Posted') === 0 &&
        /retained from.*slot/i.test(clean_(get_(Pay, row, 'notes')))
      );
      if (existingAdv) {
        set_(Pay, existingAdv, 'amount', advAmt);
        set_(Pay, existingAdv, 'notes', 'Advance for next cycle (retained from round ' + round + ' slot ' + slot + ' payout' + (ref ? ', ref ' + ref : '') + ')');
        set_(Pay, existingAdv, 'date', now);
      } else {
        add_(Pay, {
          email: r.email,
          date: now,
          amount: advAmt,
          status: STATUS.PAY_PENDING,
          notes: 'Advance for next cycle (retained from round ' + round + ' slot ' + slot + ' payout' + (ref ? ', ref ' + ref : '') + ')',
          podName: name,
          round: round,
          loggedBy: me.email
        });
      }
    }

    const payoutId = 'PO-' + uuid_().replace(/-/g, '').slice(0, 10).toUpperCase();
    add_(table_('Payouts'), {
      id: payoutId,
      podName: name,
      round: round,
      slot: slot,
      recipient: r.email,
      amount: total,
      reference: ref,
      phone: r.phone,
      sentAt: now,
      sentBy: me.email,
      status: STATUS.PO_AWAITING,
      memberShare: split.memberShare,
      advanceAmount: advAmt,
      contributionOffset: selfOffset
    });

    const PI = table_('PayoutInstructions');
    const piRow = PI.rows.find(row =>
      lower_(get_(PI, row, 'email')) === r.email &&
      clean_(get_(PI, row, 'podName')) === name &&
      (num_(get_(PI, row, 'round')) || 1) === round &&
      clean_(get_(PI, row, 'status')).toUpperCase() === 'PENDING'
    );
    if (piRow) {
      set_(PI, piRow, 'status', 'APPLIED');
      set_(PI, piRow, 'appliedAt', now);
      set_(PI, piRow, 'payoutId', payoutId);
    }

    const ST = split.list.length ? table_('PayoutSplits') : null;
    split.list.forEach(s => add_(ST, { id: uuid_(), payoutId: payoutId, podName: name, round: round, recipient: r.email, name: s.name,
                                       phone: s.phone, amount: s.amount, reference: s.reference, recordedAt: now, recordedBy: me.email }));
    const offsetNote = selfOffset > 0 ? ' ' + money_(selfOffset) + ' was offset to settle ' + r.name + '\'s own contribution for this cycle.' : '';
    const advNote = advAmt > 0 ? ' ' + money_(advAmt) + ' was retained as an advance contribution towards upcoming cycles.' : '';
    const splitNote = split.list.length ? ' At ' + r.name + '\'s request, ' + splitText_(split.list) + ' was sent to other people, and ' +
      money_(split.memberShare) + ' went to ' + r.name + '.' : '';
    const totalSettledRows = rows.length + (selfOffset > 0 ? 1 : 0);
    audit_(me.email, 'Payout marked delivered', r.email, name + ', ' + money_(total) + ' (' + rows.length + ' cash contributions' +
      (selfOffset > 0 ? ' + ' + money_(selfOffset) + ' contribution offset' : '') + '), payout ' + payoutId +
      (advAmt > 0 ? '. Advance retained: ' + money_(advAmt) : '') +
      (split.memberShare > 0 ? '. To member ' + money_(split.memberShare) + ' at ' + r.phone + ', ref ' + ref : '. Nothing to the member') +
      split.list.map(s => '. To ' + s.name + ' ' + money_(s.amount) + ' at ' + s.phone + ', ref ' + s.reference).join(''));

    // Progress in this round, counting this payout
    const active = members_().filter(m => m.pod === name);
    const paidOut = active.filter(m => got[m.email] || m.email === r.email).length;
    const progress = paidOut + ' of ' + active.length + ' members of ' + name + ' have now been paid in round ' + round + '.';
    announce_(name, 'Payout sent to ' + r.name,
      money_(total) + ' from ' + totalSettledRows + ' contributions has been processed for ' + r.name + (slot ? ' (slot ' + slot + ')' : '') +
      '.' + offsetNote + advNote + splitNote + ' ' + progress + ' ' + r.name.split(' ')[0] + ' will confirm receipt in the portal. Thank you all for paying on time, ' +
      'which is what makes every payout possible.', me.email);

    const first = r.name.split(' ')[0];
    const notes = [];
    const emailBreakdown = (selfOffset > 0 ? 'Cycle contribution offset: -' + money_(selfOffset) + ' (settled for this cycle)\n' : '') +
      (advAmt > 0 ? 'Advance retained: -' + money_(advAmt) + ' (credited to your portal wallet for upcoming cycle contributions)\n' : '') +
      (split.list.length
        ? 'Direct transfer to you: ' + money_(split.memberShare) + (split.memberShare > 0 ? ' to ' + r.phone + ', reference ' + ref : '') +
          '\n\nSent to other people at your request:\n' + split.list.map(s => '  ' + s.name + ': ' + money_(s.amount) + ' to ' + s.phone + ', reference ' + s.reference).join('\n') +
          '\n\nDate: ' + fmtTime_(now) + '\n\nYour pod is told the names and amounts above, not the phone numbers or references.\n\n'
        : (split.memberShare > 0 ? 'Net transfer sent to: ' + r.phone + ' (' + money_(split.memberShare) + ')\nTransaction reference: ' + ref + '\nDate: ' + fmtTime_(now) + '\n\n' : 'Date: ' + fmtTime_(now) + '\n\n'));

    const n1 = mail_([r.email], 'Your payout has been processed: ' + money_(total) + ' (please confirm receipt)',
      'Hi ' + first + ',\n\nYour ' + name + ' payout for round ' + round + (slot ? ', slot ' + slot : '') + ' has been processed.\n\n' +
      'Total payout pot: ' + money_(total) + '\n' +
      emailBreakdown +
      'Please sign in to the portal within ' + CONFIG.PAYOUT_REMINDER_HOURS + ' hours and confirm that you received it' + (split.list.length ? ' and that the split is as you asked' : '') + (advAmt > 0 ? ' and that your advance credit appears in your account' : '') + ', ' +
      'or report a problem if the amount is wrong or has not arrived. Your confirmation is kept as the group\'s record of this payout.');
    if (n1) notes.push(n1);
    if (CONFIG.EMAIL_POD_ON_PAYOUT) {
      const others = podEmails_(name).filter(e => e !== r.email);
      if (others.length) {
        const n2 = mail_(others, name + ': ' + r.name + ' has received this cycle\'s payout',
          'Hello ' + name + ',\n\n' + r.name + (slot ? ' (slot ' + slot + ')' : '') + ' has been processed this cycle\'s payout of ' + money_(total) + '.' + offsetNote + advNote + splitNote + '\n\n' +
          progress + '\n\nEvery payout depends on everyone\'s contribution arriving on time. Thank you for keeping the circle strong. ' +
          'You can see the full schedule and who has confirmed receipt on the portal home page.\n\n' +
          'Reminder: contributions go only to the official collection number. It is never changed by message.');
        if (n2) notes.push(n2);
      }
    }
    return { message: rows.length + ' cash payment(s)' + (selfOffset > 0 ? ' + ' + money_(selfOffset) + ' contribution offset' : '') + ' marked delivered to ' + r.name + (advAmt > 0 ? ' (' + money_(advAmt) + ' advance retained)' : '') + (split.list.length ? ', split with ' + split.list.length + ' other ' + (split.list.length === 1 ? 'person' : 'people') : '') + '. ' + first + ' has been asked to confirm receipt.' +
      (notes.length ? ' ' + notes.join(' ') : '') };
  }, true, token);
}

// ---------------------------------------------------------------------------
//  PAYOUT RECEIPT CONFIRMATION (2.4.0)
// ---------------------------------------------------------------------------
// Split payouts (2.4.4). Checks the people paid from a member's payout. splits: [{ name, phone, amount, reference }]
function readSplits_(splits, total, mainRef) {
  if (typeof splits === 'string') { try { splits = JSON.parse(splits || '[]'); } catch (e) { fail_('The split details could not be read. Refresh the page and try again.'); } }
  if (!Array.isArray(splits)) splits = [];
  splits = splits.filter(s => s && (clean_(s.name) || clean_(s.phone) || clean_(s.amount) || clean_(s.reference)));
  if (splits.length > CONFIG.MAX_PAYOUT_SPLITS) fail_('A payout can be split with at most ' + CONFIG.MAX_PAYOUT_SPLITS + ' other people.');
  const refs = mainRef ? [lower_(mainRef)] : [];
  const out = splits.map((s, i) => {
    const n = i + 1;
    const name = text_(s.name, CONFIG.LIMITS.name);
    const phone = text_(s.phone, CONFIG.LIMITS.phone);
    const amount = Math.round(num_(s.amount) * 100) / 100;
    const reference = text_(s.reference, CONFIG.LIMITS.ref);
    if (!name) fail_('Split person ' + n + ': enter the name of the person paid.');
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 9 || digits.length > 13 || !/^\+?[0-9 ()-]+$/.test(phone)) fail_('Split person ' + n + ' (' + name + '): enter the MoMo number the money was sent to.');
    if (!(amount > 0)) fail_('Split person ' + n + ' (' + name + '): enter the amount sent.');
    if (!reference) fail_('Split person ' + n + ' (' + name + '): enter the transaction reference of that transfer.');
    if (refs.indexOf(lower_(reference)) >= 0) fail_('Split person ' + n + ' (' + name + '): the transaction reference ' + reference + ' is already used for another transfer in this payout.');
    refs.push(lower_(reference));
    return { name: name, phone: phone, amount: amount, reference: reference };
  });
  const toOthers = out.reduce((a, s) => a + s.amount, 0);
  if (toOthers > total + 0.001) fail_('The amounts sent to other people (' + money_(toOthers) + ') are more than the payout of ' + money_(total) + '.');
  const memberShare = Math.round((total - toOthers) * 100) / 100;
  if (memberShare > 0 && !mainRef) fail_('Enter the MoMo / GhanaPay transaction reference for the transfer to the member. It is the record the recipient confirms against.');
  return { list: out, toOthers: toOthers, memberShare: memberShare };
}

// "GHS 1,000 to Ama Sample and GHS 500 to Kofi Boateng" (names and amounts only: this text is shown to the pod)
function splitText_(list) {
  const parts = list.map(s => money_(s.amount) + ' to ' + s.name);
  return parts.length < 2 ? parts.join('') : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
}

// { payoutId -> [ { name, phone, amount, reference } ] }
function splitsByPayout_() {
  if (!MEMO_._splits) {
    const T = table_('PayoutSplits');
    const map = {};
    T.rows.forEach(r => {
      const id = clean_(get_(T, r, 'payoutId'));
      if (!id) return;
      (map[id] = map[id] || []).push({ name: clean_(get_(T, r, 'name')), phone: clean_(get_(T, r, 'phone')),
        amount: num_(get_(T, r, 'amount')), reference: clean_(get_(T, r, 'reference')) });
    });
    MEMO_._splits = map;
  }
  return MEMO_._splits;
}

// Amount that went to the member. Payouts recorded before 2.4.4 have a blank AmountToMember: all of it.
function memberShareOf_(T, row) {
  const v = clean_(get_(T, row, 'memberShare'));
  return v === '' ? num_(get_(T, row, 'amount')) : num_(v);
}

function findPayout_(id) {
  const T = table_('Payouts');
  const row = T.rows.find(r => clean_(get_(T, r, 'id')) === clean_(id));
  if (!row) fail_('That payout record was not found. Refresh the page and try again.');
  return { T: T, row: row };
}

// The recipient confirms receipt (received = true) or reports a problem (received = false)
function confirmPayout(token, payoutId, received, amountReceived, note) {
  return run_(() => {
    const me = requireMember_(token);
    const { T, row } = findPayout_(payoutId);
    if (lower_(get_(T, row, 'recipient')) !== me.email) fail_('Only the member who received this payout can confirm it.');
    const status = clean_(get_(T, row, 'status'));
    if (status !== STATUS.PO_AWAITING && status !== STATUS.PO_DISPUTED) fail_('This payout has already been ' + status.toLowerCase() + '.');
    const amount = num_(get_(T, row, 'amount'));
    const share = memberShareOf_(T, row);
    const offsetAmt = num_(get_(T, row, 'contributionOffset')) || 0;
    const advAmt = num_(get_(T, row, 'advanceAmount')) || 0;
    const others = splitsByPayout_()[clean_(get_(T, row, 'id'))] || [];
    const pod = clean_(get_(T, row, 'podName'));
    const ref = clean_(get_(T, row, 'reference'));
    const now = new Date();
    const msg = text_(note, CONFIG.LIMITS.notes);
    if (received) {
      set_(T, row, 'status', STATUS.PO_CONFIRMED);
      set_(T, row, 'confirmedAt', now);
      set_(T, row, 'amountReceived', share);
      if (msg) set_(T, row, 'memberNote', msg);
      audit_(me.email, 'Payout receipt confirmed', me.email, clean_(payoutId) + ', ' + money_(amount) + (ref ? ', ref ' + ref : '') +
        (offsetAmt > 0 ? ', contribution offset ' + money_(offsetAmt) : '') +
        (advAmt > 0 ? ', advance retained ' + money_(advAmt) : '') +
        (others.length ? ', split confirmed: ' + money_(share) + ' to the member, ' + splitText_(others) : ''));
      const title = me.name + ' confirmed receiving their payout';
      const hasBreakdown = others.length || offsetAmt > 0 || advAmt > 0;
      const body = hasBreakdown
        ? me.name + ' has confirmed the payout of ' + money_(amount) + ': ' + money_(share) + ' received personally' +
          (offsetAmt > 0 ? ', ' + money_(offsetAmt) + ' cycle contribution offset' : '') +
          (advAmt > 0 ? ', ' + money_(advAmt) + ' advance retained' : '') +
          (others.length ? ', ' + splitText_(others) : '') +
          (ref ? ' (ref ' + ref + ')' : '') + '. The payout is complete and on record.'
        : me.name + ' has confirmed receiving ' + money_(amount) + ' (ref ' + ref + '). The payout is complete and on record.';
      announce_(pod, title, body, 'System');
      const notes = [];
      const a = mail_([CONFIG.ADMIN_EMAIL], 'Payout confirmed: ' + me.name + ', ' + money_(amount), body + (msg ? '\n\nNote from the member: ' + msg : ''));
      if (a) notes.push(a);
      if (CONFIG.EMAIL_POD_ON_CONFIRM) {
        const others = podEmails_(pod).filter(e => e !== me.email);
        const b = others.length ? mail_(others, pod + ': ' + title, body) : '';
        if (b) notes.push(b);
      }
      return { message: others.length ? 'Thank you. Your payout of ' + money_(amount) + ' and its split are confirmed and recorded.'
                                      : 'Thank you. Your receipt of ' + money_(amount) + ' is confirmed and recorded.' };
    }
    const got = num_(amountReceived);
    if (!msg) fail_('Please describe the problem, for example "nothing has arrived" or "only part of it arrived".');
    if (got < 0 || got > amount * 10) fail_('Enter the amount you actually received (0 if nothing arrived).');
    set_(T, row, 'status', STATUS.PO_DISPUTED);
    set_(T, row, 'confirmedAt', now);
    set_(T, row, 'amountReceived', got);
    set_(T, row, 'memberNote', msg);
    audit_(me.email, 'Payout problem reported', me.email, clean_(payoutId) + ', expected ' + money_(share) + ', received ' + money_(got) + ': ' + msg);
    const warn = mail_([CONFIG.ADMIN_EMAIL], 'ACTION NEEDED: payout problem reported by ' + me.name,
      me.name + ' (' + pod + ') reports a problem with payout ' + clean_(payoutId) + '.\n\n' +
      'Sent: ' + money_(share) + ' to ' + clean_(get_(T, row, 'phone')) + (ref ? ', ref ' + ref : '') +
      (others.length ? '\nAlso sent at the member\'s request: ' + others.map(s => s.name + ' ' + money_(s.amount) + ' to ' + s.phone + ', ref ' + s.reference).join('; ') : '') +
      '\nReported received: ' + money_(got) +
      '\nMember\'s note: ' + msg + '\n\nCheck the transaction with the provider, then record the outcome in the Admin Console.', true);
    return { message: 'Your report has been sent to the Board Admin, who will look into it and contact you.' + (warn ? ' ' + warn : '') };
  }, true, token);
}

// Admin closes an unconfirmed or disputed payout: 'call' = the member confirmed receipt on a phone call,
// 'resolved' = a reported problem has been settled. A note is always required and goes to the audit log.
function adminResolvePayout(token, payoutId, outcome, note) {
  return run_(() => {
    const me = requireAdmin_(token);
    const { T, row } = findPayout_(payoutId);
    const status = clean_(get_(T, row, 'status'));
    if (status !== STATUS.PO_AWAITING && status !== STATUS.PO_DISPUTED) fail_('This payout is already closed (' + status + ').');
    const msg = text_(note, CONFIG.LIMITS.notes);
    if (!msg) fail_('Add a short note saying what was checked, for example "Called Ama on 0244..., she confirmed receipt".');
    if (outcome !== 'call' && outcome !== 'resolved') fail_('Choose an outcome.');
    if (outcome === 'resolved' && status !== STATUS.PO_DISPUTED) fail_('Only a payout with a reported problem can be marked resolved. Use "Confirmed by call" instead.');
    const email = lower_(get_(T, row, 'recipient'));
    const u = users_()[email];
    const who = u ? u.name : email;
    const amount = num_(get_(T, row, 'amount'));
    set_(T, row, 'status', outcome === 'call' ? STATUS.PO_ADMIN_CONFIRMED : STATUS.PO_RESOLVED);
    set_(T, row, 'resolvedAt', new Date());
    set_(T, row, 'resolvedBy', me.email);
    set_(T, row, 'resolution', msg);
    if (outcome === 'call' && !num_(get_(T, row, 'amountReceived'))) set_(T, row, 'amountReceived', memberShareOf_(T, row));
    audit_(me.email, outcome === 'call' ? 'Payout receipt confirmed by call' : 'Payout problem resolved', email, clean_(payoutId) + ': ' + msg);
    if (outcome === 'call') {
      announce_(clean_(get_(T, row, 'podName')), who + '\'s payout is confirmed',
        'The Board Admin has confirmed with ' + who + ' by phone that the payout of ' + money_(amount) + ' was received.', me.email);
    }
    const n = mail_([email], 'Your payout record has been updated',
      'Hi ' + who.split(' ')[0] + ',\n\nThe Board Admin has recorded the following on your payout of ' + money_(amount) +
      (clean_(get_(T, row, 'reference')) ? ' (ref ' + clean_(get_(T, row, 'reference')) + ')' : '') + ':\n\n' + msg + '\n\nIf this is not correct, reply to this email or call the Board Admin.');
    return { message: 'Payout for ' + who + ' updated.' + (n ? ' ' + n : '') };
  }, true, token);
}

function adminAdjustPayoutAdvance(token, payoutId, advanceAmount) {
  return run_(() => {
    const me = requireAdmin_(token);
    const { T: PO, row: poRow } = findPayout_(payoutId);
    const advAmt = Math.max(0, Math.round(num_(advanceAmount) * 100) / 100);
    const currentAdv = num_(get_(PO, poRow, 'advanceAmount')) || 0;
    const offsetAmt = num_(get_(PO, poRow, 'contributionOffset')) || 0;
    const total = num_(get_(PO, poRow, 'amount'));
    const recipEmail = lower_(get_(PO, poRow, 'recipient'));
    const pod = clean_(get_(PO, poRow, 'podName'));
    const round = num_(get_(PO, poRow, 'round')) || 1;
    const slot = num_(get_(PO, poRow, 'slot')) || '';
    const ref = clean_(get_(PO, poRow, 'reference'));
    const splits = splitsByPayout_()[clean_(get_(PO, poRow, 'id'))] || [];
    const splitsTotal = splits.reduce((sum, s) => sum + num_(s.amount), 0);

    if (offsetAmt + advAmt + splitsTotal > total) {
      fail_('Offset (' + money_(offsetAmt) + ') plus advance (' + money_(advAmt) + ') plus splits (' + money_(splitsTotal) + ') exceeds total payout of ' + money_(total) + '.');
    }

    const newMemberShare = Math.round((total - offsetAmt - advAmt - splitsTotal) * 100) / 100;
    set_(PO, poRow, 'advanceAmount', advAmt);
    set_(PO, poRow, 'memberShare', newMemberShare);

    const Pay = table_('Payments');
    const existingAdvPay = Pay.rows.find(r =>
      payPod_(Pay, r) === pod &&
      lower_(get_(Pay, r, 'email')) === recipEmail &&
      clean_(get_(Pay, r, 'status')).indexOf('Posted') === 0 &&
      /advance/i.test(clean_(get_(Pay, r, 'notes')))
    );

    const now = new Date();
    if (advAmt > 0) {
      if (existingAdvPay) {
        set_(Pay, existingAdvPay, 'amount', advAmt);
        set_(Pay, existingAdvPay, 'notes', 'Advance for next cycle (retained from round ' + round + ' slot ' + slot + ' payout' + (ref ? ', ref ' + ref : '') + ')');
      } else {
        add_(Pay, {
          email: recipEmail,
          date: now,
          amount: advAmt,
          status: STATUS.PAY_PENDING,
          notes: 'Advance for next cycle (retained from round ' + round + ' slot ' + slot + ' payout' + (ref ? ', ref ' + ref : '') + ')',
          podName: pod,
          round: round,
          loggedBy: me.email
        });
      }
    } else if (existingAdvPay && currentAdv > 0) {
      set_(Pay, existingAdvPay, 'status', 'Cancelled');
    }

    audit_(me.email, 'Payout advance adjusted', recipEmail, pod + ', payout ' + payoutId + ', advance: ' + money_(advAmt) + ', member share: ' + money_(newMemberShare));
    return { message: 'Payout ' + payoutId + ' updated. Advance of ' + money_(advAmt) + ' recorded for ' + recipEmail + ' and wallet balance updated.' };
  }, true, token);
}

// Reminds recipients once after PAYOUT_REMINDER_HOURS and emails the admin once after PAYOUT_FLAG_DAYS.
function payoutFollowUp_() {
  const T = table_('Payouts');
  const now = Date.now();
  let reminded = 0, flagged = 0;
  const late = [];
  T.rows.forEach(r => {
    if (clean_(get_(T, r, 'status')) !== STATUS.PO_AWAITING) return;
    const sent = get_(T, r, 'sentAt');
    if (!isDate_(sent)) return;
    const age = now - sent.getTime();
    const email = lower_(get_(T, r, 'recipient'));
    const u = users_()[email];
    if (!u || u.inactive) return;
    if (age >= CONFIG.PAYOUT_REMINDER_HOURS * 3600000 && !clean_(get_(T, r, 'remindedAt'))) {
      const n = mail_([email], 'Reminder: please confirm your payout of ' + money_(get_(T, r, 'amount')),
        'Hi ' + u.name.split(' ')[0] + ',\n\nYour payout of ' + money_(get_(T, r, 'amount')) + (clean_(get_(T, r, 'reference')) ? ' (ref ' + clean_(get_(T, r, 'reference')) + ')' : '') +
        ' was sent on ' + fmtTime_(sent) + '. Please sign in to the portal and confirm that you received it, or report a problem.');
      if (!n) { set_(T, r, 'remindedAt', new Date()); reminded++; }
    }
    if (age >= CONFIG.PAYOUT_FLAG_DAYS * 86400000 && !clean_(get_(T, r, 'flaggedAt'))) {
      late.push(u.name + ' (' + clean_(get_(T, r, 'podName')) + '), ' + money_(get_(T, r, 'amount')) + ', ref ' +
        clean_(get_(T, r, 'reference')) + ', sent ' + fmtTime_(sent));
      set_(T, r, 'flaggedAt', new Date());
      flagged++;
    }
  });
  if (late.length) {
    mail_([CONFIG.ADMIN_EMAIL], 'Payouts not confirmed after ' + CONFIG.PAYOUT_FLAG_DAYS + ' days',
      'These payouts have not been confirmed by the recipient:\n\n' + late.join('\n') +
      '\n\nCall each member, then record the result in the Admin Console (Payout confirmations).', true);
    audit_('system', 'Unconfirmed payouts flagged', '', late.length + ' payout(s)');
  }
  return { reminded: reminded, flagged: flagged };
}

/** Installs a daily check (about 09:00) that sends payout reminders. Run once from the editor. */
function installPayoutReminders() {
  return editorOnly_(() => {
    ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'payoutReminders').forEach(t => ScriptApp.deleteTrigger(t));
    ScriptApp.newTrigger('payoutReminders').timeBased().everyDays(1).atHour(9).create();
    cacheRemove_('trg_ok');
    console.log('Daily payout reminders installed (about 09:00).');
  });
}

/** Runs the payout follow-up once, now. Editor only. */
function runPayoutRemindersNow() { return editorOnly_(() => console.log(JSON.stringify(run_(payoutFollowUp_, true)))); }

// Trigger handler. Like weeklyBackup, it only runs when called by this project's own trigger.
function payoutReminders(e) {
  try {
    const uid = e && e.triggerUid;
    if (!uid || !ScriptApp.getProjectTriggers().some(t => t.getUniqueId() === uid)) return { ok: false };
    if (cache_().get('por')) return { ok: false };
    cache_().put('por', '1', 6 * 3600);
    console.log(JSON.stringify(run_(payoutFollowUp_, true)));
  } catch (err) { console.error('Payout reminders failed: ' + err.message); }
  return { ok: true };
}

function adminRemoveMember(token, memberKey, reason) {
  return run_(() => {
    const me = requireAdmin_(token);
    const m = resolve_(memberKey);
    if (!m || m.isAdmin || m.pending || m.rejected) fail_('Choose a pod member.');
    if (m.removed) fail_(m.name + ' has already been removed.');
    const U = table_('Users');
    set_(U, m.row, 'role', STATUS.ROLE_REMOVED);
    set_(U, m.row, 'token', '');
    set_(U, m.row, 'resetToken', '');
    set_(U, m.row, 'removedAt', new Date());
    set_(U, m.row, 'pendingPhone', '');
    const S = table_('Savings');
    const srow = savingsRowFor_(m.email, m.pod);
    const why = text_(reason, CONFIG.LIMITS.notes);
    if (srow) set_(S, srow, 'notes', 'Removed on ' + fmt_(new Date()) + (why ? ': ' + why : ''));
    const cancelled = cancelPendingSwaps_('', m.email);
    cancelInvitesFrom_(m.email);                // their unused invitations stop working
    const P = ensurePods_();
    const pod = findPod_(m.pod);
    if (pod) set_(P, pod, 'memberCount', podCounts_()[m.pod] || 0);
    audit_(me.email, 'Member removed', m.email, m.pod + (why ? ': ' + why : ''));
    announce_(m.pod, m.name + ' is no longer a member of ' + m.pod,
      m.name + ' has been removed from ' + m.pod + ' under the group bylaws. Their slot stays on the schedule as "Removed" until the Board Admin restarts or rotates the cycle.', me.email);
    return { message: m.name + ' removed.' + (cancelled ? ' ' + cancelled + ' pending swap(s) cancelled.' : '') };
  }, true, token);
}

function adminSetSignupCode(token, code) {
  return run_(() => {
    const me = requireAdmin_(token);
    code = clean_(code);
    if (code && !/^[A-Za-z0-9-]{4,30}$/.test(code)) fail_('Use 4 to 30 letters, digits or dashes for the signup code.');
    if (code) propsSet_('SIGNUP_CODE', code); else propsDelete_('SIGNUP_CODE');
    audit_(me.email, code ? 'Signup code changed' : 'Signup code removed', '', '');
    return { message: code ? 'Signup code set. Share it only with people you invite.' : 'Signup code removed. Anyone with the link can now sign up.' };
  }, true, token);
}

// Sends the terms-and-bylaws prompt by email to one member (email given) or to everyone who has not accepted
// Records bylaws consent from FOR votes on a bylaw ratification proposal (title mentions "ratif" and "bylaw").
// Uses each vote's own time. Never overwrites a consent already recorded. Terms are not touched.
function previewBylawsFromVote() { return editorOnly_(() => console.log(bylawsFromVote_(false))); }
function applyBylawsFromVote() { return editorOnly_(() => console.log(bylawsFromVote_(true))); }

function parseVoteTime_(s) {
  if (isDate_(s)) return s;
  const t = clean_(s);
  const m = /^(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4}),? (\d{1,2}):(\d{2})/.exec(t);
  if (m) {
    const mi = MONTHS_.findIndex(x => x.indexOf(m[2].toLowerCase()) === 0);
    if (mi >= 0) return new Date(Number(m[3]), mi, Number(m[1]), Number(m[4]), Number(m[5]));
  }
  const d = new Date(t);
  return isNaN(d.getTime()) ? null : d;
}

function bylawsFromVote_(apply) {
  const res = run_(() => {
    const Pr = table_('Proposals');
    const U = table_('Users');
    const everyone = users_();
    const props = Pr.rows.filter(r => /ratif/i.test(clean_(get_(Pr, r, 'title'))) && /bylaw/i.test(clean_(get_(Pr, r, 'title'))));
    if (!props.length) fail_('No bylaw ratification proposal found (title must mention ratification and bylaw).');
    const lines = [];
    let count = 0;
    props.forEach(row => {
      const title = clean_(get_(Pr, row, 'title'));
      let votes = {};
      try { votes = JSON.parse(get_(Pr, row, 'votes') || '{}'); } catch (e) { lines.push('Could not read the votes on "' + title + '"'); return; }
      Object.keys(votes).forEach(email => {
        const vote = votes[email] || {};
        const u = everyone[lower_(email)];
        const who = u ? u.name + ' (' + u.pod + ')' : email;
        if (clean_(vote.choice).toUpperCase() !== 'FOR') { lines.push(who + ': voted ' + clean_(vote.choice) + ', not recorded'); return; }
        if (!u || u.isAdmin || u.removed) { lines.push(who + ': no active member account, skipped'); return; }
        if (clean_(get_(U, u.row, 'bylawsAt'))) { lines.push(who + ': bylaws consent already recorded, left as is'); return; }
        const rawAt = vote.at || vote.timestamp || '';
        const at = parseVoteTime_(rawAt);
        count++;
        lines.push(who + ': bylaws consent ' + (at ? fmtTime_(at) : clean_(rawAt)) + ' from the vote on "' + title + '"');
        if (apply) { set_(U, u.row, 'bylawsAt', at || clean_(rawAt)); set_(U, u.row, 'bylawsSource', 'Ratification vote: ' + title); }
      });
    });
    return { text: (apply ? 'Recorded ' : 'Would record ') + count + ' bylaws consent(s):\n' + lines.join('\n') };
  }, true);
  return res.ok ? res.text : res.error;
}

function adminRemindAgreements(token, memberKey) {
  return run_(() => {
    requireAdmin_(token);
    let pending = members_().filter(m => !m.agreed);
    if (memberKey) {
      const who = resolve_(memberKey);
      pending = pending.filter(m => who && m.email === who.email);
      if (!pending.length) fail_('That member has already accepted, or is not an active member.');
    }
    if (!pending.length) return { message: 'Every member has already accepted.' };
    const note = mail_(pending.map(m => m.email), 'Action needed: accept the Terms and Conditions and the bylaws',
      'Hello,\n\nPlease sign in to the member portal and accept the group Terms and Conditions and the bylaws. ' +
      'A notice at the top of the portal takes you through it. It only takes a minute.\n\nThank you.');
    if (note) return { message: note };
    const U = table_('Users');
    const now = new Date();
    pending.forEach(m => set_(U, m.row, 'agReminderAt', now));
    MEMO_._users = null; MEMO_._members = null;
    return { message: 'Prompt emailed to ' + pending.length + ' member(s): ' + pending.map(m => m.name).join(', ') + '.' };
  }, true, token);
}

function adminRemindContribution(token, memberKey, cycleSlot, podName) {
  return run_(() => {
    const me = requireAdmin_(token);
    const m = resolve_(memberKey);
    if (!m) fail_('Member not found.');
    const pod = podName || m.pod;
    const { P, row: podRow } = podFor_(pod);
    const payoutAmt = (podRow ? num_(get_(P, podRow, 'payoutAmount')) : CONFIG.DEFAULT_PAYOUT) || CONFIG.DEFAULT_PAYOUT;
    const active = members_().filter(x => x.pod === pod);
    const single = Math.round(payoutAmt / (active.length || CONFIG.MAX_POD_SIZE)) || 1000;

    const S = table_('Savings');
    const sRows = podSavingsRows_(pod);
    const cycleRow = sRows.find(r => num_(get_(S, r, 'cycle')) === num_(cycleSlot));
    const recipient = cycleRow ? users_()[lower_(get_(S, cycleRow, 'email'))] : null;
    const payoutDate = cycleRow ? fmt_(get_(S, cycleRow, 'payoutDate')) : '';

    const subject = pod + ' contribution reminder: Cycle ' + (cycleSlot || '') + ' (' + money_(single) + ')';
    const body = 'Hi ' + m.name.split(' ')[0] + ',\n\n' +
      'This is a friendly reminder from the Board Admin that your contribution of ' + money_(single) +
      ' for ' + pod + (cycleSlot ? ' (Cycle ' + cycleSlot + ')' : '') +
      (payoutDate ? ' due on ' + payoutDate : '') +
      (recipient ? ' (payout recipient: ' + recipient.name + ')' : '') +
      ' is pending, and your wallet balance does not currently cover this cycle.\n\n' +
      'Please make your contribution to the official group collection number at your earliest convenience.\n\n' +
      'Thank you,\nBoard Admin';

    const note = mail_([m.email], subject, body);
    audit_(me.email, 'Payment reminder sent', m.email, pod + ', Cycle ' + cycleSlot + ', ' + money_(single));
    return { message: 'Contribution reminder sent to ' + m.name + ' (' + m.email + ').' + (note ? ' ' + note : '') };
  }, true, token);
}

function adminRemindAllCycleUnpaid(token, podName, cycleSlot) {
  return run_(() => {
    const me = requireAdmin_(token);
    const dash = buildCycleDashboard_([podName], members_(), users_(), ensurePods_(), table_('Savings'), table_('Payouts'), table_('Payments'));
    const podData = dash[podName];
    if (!podData) fail_('Pod not found.');
    const cycle = podData.cycles.find(c => c.slot === num_(cycleSlot));
    if (!cycle) fail_('Cycle not found.');
    const unpaid = cycle.members.filter(m => !m.isCovered);
    if (!unpaid.length) return { message: 'All members are already paid or covered by wallet for Cycle ' + cycleSlot + '.' };

    const emails = unpaid.map(m => m.email);
    const subject = podName + ' contribution reminder: Cycle ' + cycleSlot + ' (' + money_(cycle.contributionRequired) + ')';
    const body = 'Hello,\n\n' +
      'This is a friendly reminder from the Board Admin that your contribution of ' + money_(cycle.contributionRequired) +
      ' for ' + podName + ' (Cycle ' + cycleSlot + ')' +
      (cycle.payoutDate ? ' due on ' + cycle.payoutDate : '') +
      (cycle.recipientName ? ' (payout recipient: ' + cycle.recipientName + ')' : '') +
      ' is pending, and your account wallet balance does not currently cover this cycle.\n\n' +
      'Please make your payment to the official group collection number at your earliest convenience.\n\n' +
      'Thank you,\nBoard Admin';

    const note = mail_(emails, subject, body);
    audit_(me.email, 'Batch payment reminder sent', podName, 'Cycle ' + cycleSlot + ', ' + unpaid.length + ' members: ' + unpaid.map(m => m.name).join(', '));
    return { message: 'Reminder emailed to ' + unpaid.length + ' member(s): ' + unpaid.map(m => m.name).join(', ') + '.' + (note ? ' ' + note : '') };
  }, true, token);
}

function adminSaveSharedSlot(token, podName, slot, primaryKey, partnerKey, contribution, payout) {
  return run_(() => {
    const me = requireAdmin_(token);
    const p1 = resolve_(primaryKey);
    const p2 = resolve_(partnerKey);
    if (!p1) fail_('Choose the primary member.');
    if (!p2) fail_('Choose the sharing partner.');
    if (p1.email === p2.email) fail_('Primary member and partner cannot be the same person.');
    const pod = podName || p1.pod;
    const slotNum = num_(slot) || 1;
    const contrib = num_(contribution) || 500;
    const pay = num_(payout) || 3000;

    let store = {};
    try {
      const prop = propsGet_('SHARED_SLOTS');
      if (prop) store = JSON.parse(prop) || {};
    } catch (e) { store = {}; }

    store[pod] = (store[pod] || []).filter(s => num_(s.slot) !== slotNum && lower_(s.primaryEmail) !== lower_(p1.email) && lower_(s.partnerEmail) !== lower_(p2.email));
    store[pod].push({
      slot: slotNum,
      primaryEmail: lower_(p1.email),
      partnerEmail: lower_(p2.email),
      primaryContribution: contrib,
      partnerContribution: contrib,
      primaryPayout: pay,
      partnerPayout: pay
    });

    propsSet_('SHARED_SLOTS', JSON.stringify(store));
    delete MEMO_._sharedSlots;
    audit_(me.email, 'Shared slot configured', pod, 'Slot ' + slotNum + ': ' + p1.name + ' & ' + p2.name + ' (GHS ' + contrib + ' contrib, GHS ' + pay + ' payout)');
    return { message: 'Shared slot configured for ' + p1.name + ' and ' + p2.name + ' in ' + pod + '.' };
  }, true, token);
}

function adminRemoveSharedSlot(token, podName, slot) {
  return run_(() => {
    const me = requireAdmin_(token);
    const slotNum = num_(slot);
    let store = {};
    try {
      const prop = propsGet_('SHARED_SLOTS');
      if (prop) store = JSON.parse(prop) || {};
    } catch (e) { store = {}; }

    if (store[podName]) {
      store[podName] = store[podName].filter(s => num_(s.slot) !== slotNum);
      propsSet_('SHARED_SLOTS', JSON.stringify(store));
    delete MEMO_._sharedSlots;
    }
    audit_(me.email, 'Shared slot removed', podName, 'Slot ' + slotNum);
    return { message: 'Shared slot configuration removed for ' + podName + ' slot ' + slotNum + '.' };
  }, true, token);
}

function adminPostAnnouncement(token, podName, title, body, notifyByEmail) {
  return run_(() => {
    const me = requireAdmin_(token);
    title = text_(title, CONFIG.LIMITS.title); body = text_(body, CONFIG.LIMITS.body);
    if (!title || !body) fail_('Add a title and message.');
    const target = podName === 'ALL' ? 'ALL' : podFor_(podName).name;
    announce_(target, title, body, me.email);
    const note = notifyByEmail ? mail_(podEmails_(target), title, body) : '';
    return { message: 'Announcement published.' + (note ? ' ' + note : '') };
  }, true, token);
}

function adminCreateProposal(token, podName, title, description, notifyByEmail) {
  return run_(() => {
    const me = requireAdmin_(token);
    title = text_(title, CONFIG.LIMITS.title); description = text_(description, CONFIG.LIMITS.body);
    if (!title || !description) fail_('Add a title and details for the proposal.');
    const target = podName === 'ALL' ? 'ALL' : podFor_(podName).name;
    add_(table_('Proposals'), { id: uuid_(), date: new Date(), title: title, description: description,
                                author: me.email, votes: '{}', podName: target, status: STATUS.PROP_OPEN });
    announce_(target, 'New proposal for your vote: ' + title, description + '\n\nCast your vote in the Voting tab.', me.email);
    const note = notifyByEmail ? mail_(podEmails_(target), 'Vote needed: ' + title, description + '\n\nSign in to the portal to vote.') : '';
    return { message: 'Proposal published.' + (note ? ' ' + note : '') };
  }, true, token);
}

function adminCloseProposal(token, proposalId) {
  return run_(() => {
    const me = requireAdmin_(token);
    const Pr = table_('Proposals');
    const row = Pr.rows.find(r => clean_(get_(Pr, r, 'id')) === clean_(proposalId));
    if (!row) fail_('Proposal not found.');
    if (clean_(get_(Pr, row, 'status')).toUpperCase() === STATUS.PROP_CLOSED) fail_('Voting is already closed.');
    set_(Pr, row, 'status', STATUS.PROP_CLOSED);
    audit_(me.email, 'Vote closed', '', clean_(get_(Pr, row, 'title')));
    // Publish the final count; the group's bylaws decide what counts as passing
    const pod = recPod_(get_(Pr, row, 'podName'));
    let votes = {};
    try { votes = JSON.parse(get_(Pr, row, 'votes') || '{}'); } catch (e) { votes = {}; }
    const eligible = members_().filter(m => pod === 'ALL' || m.pod === pod);
    const t = { FOR: 0, AGAINST: 0, ABSTAIN: 0 };
    eligible.forEach(m => { const v = votes[m.email]; const c = v ? (typeof v === 'object' ? v.choice : String(v)) : ''; if (t[c] != null) t[c]++; });
    const title = clean_(get_(Pr, row, 'title'));
    announce_(pod, 'Voting closed: ' + title, 'Final count: For ' + t.FOR + ', Against ' + t.AGAINST + ', Abstain ' + t.ABSTAIN +
      ', not voted ' + (eligible.length - t.FOR - t.AGAINST - t.ABSTAIN) + ' (of ' + eligible.length + ' eligible members).', me.email);
    return { message: 'Voting closed and the final count was announced.' };
  }, true, token);
}

function adminResetMemberPassword(token, memberKey) {
  return run_(() => {
    const me = requireAdmin_(token);
    const U = table_('Users');
    const u = resolve_(memberKey);
    if (!u || u.inactive || u.isAdmin) fail_('Member not found.');
    const temp = randomPassword_();
    setPassword_(U, u.row, temp);
    set_(U, u.row, 'mustChange', true);
    set_(U, u.row, 'tempExpiry', new Date(Date.now() + CONFIG.TEMP_PASSWORD_HOURS * 3600 * 1000));
    set_(U, u.row, 'token', '');
    cacheRemove_('lf:' + u.email);
    audit_(me.email, 'Temporary password issued', u.email, 'Expires in ' + CONFIG.TEMP_PASSWORD_HOURS + ' hours');
    return { tempPassword: temp, message: 'Temporary password created. Share it privately (a call or a direct message, not the group chat). ' +
             'It stops working after ' + CONFIG.TEMP_PASSWORD_HOURS + ' hours, and the member must change it at sign-in.' };
  }, true, token);
}

// Approve or reject a membership application (role Pending)
function adminReviewApplication(token, memberKey, approve, reason) {
  return run_(() => {
    const me = requireAdmin_(token);
    const u = resolve_(memberKey);
    if (!u || !u.pending) fail_('That application is no longer waiting for review.');
    const U = table_('Users');
    const why = text_(reason, CONFIG.LIMITS.notes);
    if (!approve) {
      set_(U, u.row, 'role', STATUS.ROLE_REJECTED);
      set_(U, u.row, 'removedAt', new Date());
      audit_(me.email, 'Application rejected', u.email, why);
      mail_([u.email], CONFIG.APP_NAME + ': your application',
        'Hello ' + u.name.split(' ')[0] + ',\n\nThank you for your interest. Your application to join the savings group was not approved.' +
        (why ? '\n\nReason: ' + why : '') + '\n\nIf you have questions, contact the person who invited you.', true);
      return { message: u.name + '\'s application was rejected.' };
    }
    if (!clean_(get_(U, u.row, 'verifiedAt'))) fail_(u.name + ' has not confirmed their email address yet. Approve after they do.');
    set_(U, u.row, 'approvedAt', new Date());
    set_(U, u.row, 'approvedBy', me.email);
    audit_(me.email, 'Application approved', u.email, why || 'Identity checked by the Board Admin');
    const res = assignToPod_(U, u.row, me.email);
    mail_([u.email], CONFIG.APP_NAME + ': welcome to ' + res.pod,
      'Hello ' + u.name.split(' ')[0] + ',\n\nYour application has been approved. You are now a member of ' + res.pod +
      '. You can sign in to the portal with your email and password.\n\n' +
      'Please add your next of kin details under "Next of Kin" after you sign in.', true);
    return { message: u.name + ' approved and placed in ' + res.pod + ' (slot ' + res.slot + ').' + res.extra };
  }, true, token);
}

// Confirm or refuse a member's requested phone (MoMo) number, after calling them on the CURRENT number
function adminDecidePhone(token, memberKey, approve) {
  return run_(() => {
    const me = requireAdmin_(token);
    const u = resolve_(memberKey);
    if (!u || !u.pendingPhone) fail_('There is no phone change waiting for that member.');
    const U = table_('Users');
    const from = u.phone, to = u.pendingPhone;
    if (approve) set_(U, u.row, 'phone', to);
    set_(U, u.row, 'pendingPhone', '');
    set_(U, u.row, 'pendingPhoneAt', '');
    audit_(me.email, approve ? 'Phone change confirmed' : 'Phone change refused', u.email, from + ' -> ' + to);
    mail_([u.email], approve ? 'Your new phone number is confirmed' : 'Your phone number change was not made',
      approve ? 'Your phone (MoMo) number on the portal is now ' + to + '. Payouts will go to this number.'
              : 'The request to change your phone (MoMo) number to ' + to + ' was not approved. Payouts stay on ' + from +
                '. If you did not ask for this change, change your password now.', true);
    return { message: approve ? u.name + '\'s phone is now ' + to + '.' : 'Change refused. ' + u.name + ' keeps ' + from + '.' };
  }, true, token);
}

// Draws the payout order of a pod by ballot (bylaws Article 3.3). Only before the pod's cycle has dates.
function adminBallotSlots(token, podName) {
  return run_(() => {
    const me = requireAdmin_(token);
    const { P, row: pod, name } = podFor_(podName);
    const S = table_('Savings');
    if (clean_(get_(P, pod, 'status')).toUpperCase() === STATUS.POD_ACTIVE ||
        podSavingsRows_(name).some(r => isDate_(get_(S, r, 'payoutDate')))) {
      fail_(name + '\'s cycle has already started. Slots can then only change by agreed swaps or rotation.');
    }
    const members = orderedPodMembers_(name);
    if (members.length < 2) fail_(name + ' needs at least two members for a ballot.');
    // Fisher-Yates shuffle using random bytes from UUIDs
    const order = members.slice();
    for (let i = order.length - 1; i > 0; i--) {
      const j = parseInt(uuid_().replace(/-/g, '').slice(0, 8), 16) % (i + 1);
      const t = order[i]; order[i] = order[j]; order[j] = t;
    }
    const stamp = fmtTime_(new Date());
    order.forEach((m, i) => {
      let row = savingsRowFor_(m.email, name);
      if (!row) row = add_(S, { email: m.email, podName: name, payoutDate: 'Pending cycle start',
                                payoutAmount: num_(get_(P, pod, 'payoutAmount')) || CONFIG.DEFAULT_PAYOUT });
      set_(S, row, 'cycle', i + 1);
      set_(S, row, 'notes', 'Slot drawn by ballot on ' + stamp);
    });
    const cancelled = cancelPendingSwaps_(name);
    const lines = order.map((m, i) => 'Slot ' + (i + 1) + ': ' + m.name).join('\n');
    const body = 'The payout order for ' + name + ' was drawn by ballot in the portal on ' + stamp + ':\n\n' + lines +
      '\n\nPayout dates follow when the Board Admin starts the cycle. Members may still swap slots by mutual agreement.' +
      (cancelled ? '\n\nPending swap requests were cancelled because the order changed.' : '');
    announce_(name, name + ': payout order drawn by ballot', body, me.email);
    audit_(me.email, 'Slots drawn by ballot', '', name + ': ' + order.map((m, i) => (i + 1) + '=' + m.name).join(', '));
    const note = mail_(podEmails_(name), name + ': payout order drawn by ballot', body);
    return { message: 'Ballot done for ' + name + '.' + (note ? ' ' + note : '') };
  }, true, token);
}

// Erases the contact details of a removed or rejected member. Contribution and payout records are kept.
function adminEraseContactDetails(token, memberKey) {
  return run_(() => {
    const me = requireAdmin_(token);
    const u = resolve_(memberKey);
    if (!u || !(u.removed || u.rejected)) fail_('Only removed members or rejected applicants can be erased.');
    const U = table_('Users');
    ['phone', 'pendingPhone', 'pendingPhoneAt', 'salt', 'hash', 'token', 'expiry', 'resetToken', 'resetExpiry',
     'verifyToken', 'verifyExpiry', 'otpHash', 'otpExpiry'].forEach(k => set_(U, u.row, k, ''));
    set_(U, u.row, 'erasedAt', new Date());
    const K = table_('NextOfKin');
    deleteRows_(K, K.rows.filter(r => lower_(get_(K, r, 'email')) === u.email));
    audit_(me.email, 'Contact details erased', u.email, 'Phone, next of kin and sign-in data erased; payment records kept');
    return { message: u.name + '\'s phone number, next of kin and sign-in data were erased. Payment records are kept.' };
  }, true, token);
}

// Allows Board Admin to add an active member to an additional pod
function adminAddMemberToPod(token, memberKey, targetPod) {
  return run_(() => {
    requireAdmin_(token);
    const u = resolve_(memberKey);
    if (!u) fail_('Member not found.');
    if (u.isAdmin || u.inactive) fail_('Only active members can be added to a pod.');
    targetPod = clean_(targetPod);
    if (!targetPod) fail_('Choose a pod.');
    const P = ensurePods_();
    const podRow = findPod_(targetPod);
    if (!podRow) fail_('Pod ' + targetPod + ' not found.');

    const S = table_('Savings');
    const existing = savingsRowFor_(u.email, targetPod);
    if (existing) fail_(u.name + ' is already a member of ' + targetPod + '.');

    const countBefore = (podCounts_()[targetPod] || 0);
    if (countBefore >= CONFIG.MAX_POD_SIZE) fail_(targetPod + ' is full (' + CONFIG.MAX_POD_SIZE + ' members).');

    const slots = podSavingsRows_(targetPod).map(r => num_(get_(S, r, 'cycle')));
    const slot = Math.max(countBefore, slots.length ? Math.max.apply(null, slots) : 0) + 1;

    add_(S, {
      email: u.email, podName: targetPod, payoutDate: 'Pending cycle start',
      payoutAmount: num_(get_(P, podRow, 'payoutAmount')) || CONFIG.DEFAULT_PAYOUT,
      cycle: slot, notes: 'Added to pod by Board Admin'
    });

    const countAfter = countBefore + 1;
    set_(P, podRow, 'memberCount', countAfter);
    if (countAfter >= CONFIG.MAX_POD_SIZE) {
      set_(P, podRow, 'status', STATUS.POD_FULL);
    }

    audit_(CONFIG.ADMIN_EMAIL, 'Member added to pod', u.email, targetPod + ', slot ' + slot);
    invalidate_('Savings');
    return { message: u.name + ' has been added to ' + targetPod + ' (Slot ' + slot + ').' };
  }, true, token);
}

// ---------------------------------------------------------------------------
// 13. MAINTENANCE  (run from the Apps Script editor: pick the function in the
//     toolbar dropdown, click Run, then read the Execution log)
//     Every function here starts with editorOnly_, so a portal visitor who calls
//     it through google.script.run is refused. Temporary passwords are emailed
//     to CONFIG.ADMIN_EMAIL, not written to the log.
// ---------------------------------------------------------------------------

/** Makes CONFIG.ADMIN_EMAIL an Admin. Creates the account with a temporary password if missing. */
function setupAdminAccount() { return editorOnly_(setupAdminAccount_); }
function setupAdminAccount_() {
  const res = run_(() => {
    const U = table_('Users');
    let row = findUser_(CONFIG.ADMIN_EMAIL);
    let temp = '';
    if (!row) row = add_(U, { email: lower_(CONFIG.ADMIN_EMAIL), name: 'Board Admin', signupAt: new Date() });
    set_(U, row, 'role', STATUS.ROLE_ADMIN);
    set_(U, row, 'podName', '');
    if (!clean_(get_(U, row, 'hash'))) {
      temp = randomPassword_();
      setPassword_(U, row, temp);
      set_(U, row, 'mustChange', true);
      set_(U, row, 'tempExpiry', new Date(Date.now() + 24 * 3600 * 1000));
    }
    ensurePods_();
    Object.keys(SCHEMAS).forEach(table_);
    audit_(CONFIG.ADMIN_EMAIL, 'Admin account set up (editor)', CONFIG.ADMIN_EMAIL, temp ? 'Temporary password emailed' : 'Existing password kept');
    return { sent: temp ? mailTemp_(temp) : '' };
  }, true);
  console.log(res.ok ? ('Admin ready: ' + CONFIG.ADMIN_EMAIL + (res.sent ? '. ' + res.sent : ' (existing password kept)')) : res.error);
}

// Emails a temporary admin password to the admin address. Returns a line for the log (never the password).
function mailTemp_(temp) {
  const note = mail_([CONFIG.ADMIN_EMAIL], CONFIG.APP_NAME + ': temporary admin password',
    'A temporary admin password was created from the Apps Script editor:\n\n' + temp +
    '\n\nIt works for 24 hours. Sign in, and you will be asked to choose a new password.', true);
  return note ? 'The email could not be sent (' + note + '). Run the function again later.' : 'Temporary password emailed to ' + CONFIG.ADMIN_EMAIL + '.';
}

/** If the admin is locked out, sets a new temporary admin password and prints it in the log. */
function emergencyResetAdminPassword() { return editorOnly_(emergencyResetAdminPassword_); }
function emergencyResetAdminPassword_() {
  const res = run_(() => {
    const U = table_('Users');
    const row = findUser_(CONFIG.ADMIN_EMAIL);
    if (!row) fail_('Admin account not found. Run setupAdminAccount first.');
    const temp = randomPassword_();
    setPassword_(U, row, temp);
    set_(U, row, 'mustChange', true);
    set_(U, row, 'tempExpiry', new Date(Date.now() + 24 * 3600 * 1000));
    set_(U, row, 'token', '');
    cacheRemove_('lf:' + lower_(CONFIG.ADMIN_EMAIL));
    cacheRemove_('oc:' + lower_(CONFIG.ADMIN_EMAIL));
    audit_(CONFIG.ADMIN_EMAIL, 'Emergency admin password reset (editor)', CONFIG.ADMIN_EMAIL, '');
    return { sent: mailTemp_(temp) };
  }, true);
  console.log(res.ok ? res.sent : res.error);
}

/** Logs how each sheet's headers were mapped. Run once after upgrading. */
function auditSchemas() { return editorOnly_(auditSchemas_); }
function auditSchemas_() {
  run_(() => {
    Object.keys(SCHEMAS).forEach(name => {
      const t = table_(name);
      const colName = i => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26));
      console.log(name + ' (' + t.rows.length + ' rows): ' + SCHEMAS[name].map(([k, label]) =>
        label + ' -> column ' + colName(t.col[k]) + ' ("' + t.headers[t.col[k]] + '")').join('; '));
    });
    return {};
  }, true);
}

/** Lists records that earlier versions wrote in the wrong place, and what the repair would do. Changes nothing. */
function previewLegacyRepair() { return editorOnly_(() => console.log(repairLegacy_(false))); }

/** Applies those fixes. Run previewLegacyRepair first and read its log. */
function applyLegacyRepair() { return editorOnly_(() => console.log(repairLegacy_(true))); }

/** Lists every file in the documents folder with its sharing, and whether members can see it. */
function auditDocumentSharing() { return editorOnly_(() => console.log(documentSharing_(false))); }

/** Sets every file in the documents folder that is NOT a member document back to Restricted. */
function lockPrivateDocuments() { return editorOnly_(() => console.log(documentSharing_(true))); }

function documentSharing_(lock) {
  const it = DriveApp.getFolderById(CONFIG.SHARED_FOLDER_ID).getFiles();
  const lines = [];
  let changed = 0;
  while (it.hasNext()) {
    const f = it.next();
    const member = CONFIG.MEMBER_DOCS.test(f.getName());
    let access = String(f.getSharingAccess());
    if (lock && !member && f.getSharingAccess() !== DriveApp.Access.PRIVATE) {
      f.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
      access += ' -> PRIVATE';
      changed++;
    }
    lines.push((member ? '[member document] ' : '[admin only]      ') + f.getName() + ': ' + access);
  }
  if (lock) cacheRemove_('shw');
  return (lock ? 'Locked ' + changed + ' file(s).\n' : '') + lines.join('\n');
}

/** Times one password hash, to choose CONFIG.HASH_ROUNDS. Aim for well under a second. */
function timePasswordHashing() {
  return editorOnly_(() => {
    MEMO_ = {};
    const t0 = Date.now();
    hashV3_('timing-test', 'salt', CONFIG.HASH_ROUNDS);
    console.log(CONFIG.HASH_ROUNDS + ' rounds took ' + (Date.now() - t0) + ' ms');
  });
}

/** Copies the portal spreadsheet into a private "Member Portal backups" folder now. */
function backupNow() { return editorOnly_(() => console.log(backup_())); }

/** Installs a weekly backup (Sundays, about 02:00). Run once from the editor. */
function installWeeklyBackup() {
  return editorOnly_(() => {
    ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'weeklyBackup').forEach(t => ScriptApp.deleteTrigger(t));
    ScriptApp.newTrigger('weeklyBackup').timeBased().everyWeeks(1).onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(2).create();
    console.log('Weekly backup installed. The first copy is made next Sunday; run backupNow for one today.');
  });
}

// Trigger handler. Also reachable through google.script.run, so it checks the call came from this
// project's own trigger and never runs more than once in 6 hours. The worst a caller can do is nothing.
function weeklyBackup(e) {
  try {
    const uid = e && e.triggerUid;
    if (!uid || !ScriptApp.getProjectTriggers().some(t => t.getUniqueId() === uid)) return { ok: false };
    if (cache_().get('bk')) return { ok: false };
    cache_().put('bk', '1', 6 * 3600);
    console.log(backup_());
  } catch (err) { console.error('Backup failed: ' + err.message); }
  return { ok: true };
}

function backup_() {
  const name = 'Member Portal backups';
  const it = DriveApp.getFoldersByName(name);
  const folder = it.hasNext() ? it.next() : DriveApp.createFolder(name);
  const ss = getSpreadsheet_();
  const stamp = Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd HHmm');
  DriveApp.getFileById(ss.getId()).makeCopy(ss.getName() + ' backup ' + stamp, folder);
  // keep the 8 newest copies
  const copies = [];
  const files = folder.getFiles();
  while (files.hasNext()) copies.push(files.next());
  copies.sort((a, b) => b.getDateCreated() - a.getDateCreated()).slice(8).forEach(f => f.setTrashed(true));
  return 'Backup made in Drive folder "' + name + '" (' + stamp + '). Copies are private to the owner account.';
}

// Older names kept so earlier instructions still work
function previewSavingsRepair() { return previewLegacyRepair(); }
function applySavingsRepair() { return applyLegacyRepair(); }

const MONTHS_ = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
                 'september', 'october', 'november', 'december'];

// "30 September 2026", "30th September 2026" -> Date at noon; anything else -> null
function parseTextDate_(v) {
  if (typeof v !== 'string') return null;
  const m = /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+),?\s+(\d{4})$/.exec(v.trim());
  if (!m) return null;
  const mi = MONTHS_.findIndex(x => x.indexOf(m[2].toLowerCase()) === 0 && m[2].length >= 3);
  if (mi < 0) return null;
  const d = new Date(Number(m[3]), mi, Number(m[1]), 12, 0, 0);
  return d.getMonth() === mi ? d : null;
}

// Finds every legacy problem; each item carries a description and a fix function
function legacyIssues_() {
  const issues = [];
  const P = ensurePods_();
  const U = table_('Users');
  const S = table_('Savings');
  const podNames = {};
  P.rows.forEach(r => { const n = clean_(get_(P, r, 'podName')); if (n) podNames[n.toLowerCase()] = n; });
  const schemaCols = c => Object.keys(c).map(k => c[k]);

  // 1. Users whose pod name was written into another column (for example OTPCode)
  const uCols = schemaCols(U.col);
  U.rows.forEach(row => {
    if (!clean_(get_(U, row, 'email')) || isAdminRow_(U, row) || clean_(get_(U, row, 'podName'))) return;
    for (let i = 0; i < row.v.length; i++) {
      if (uCols.indexOf(i) >= 0) continue;
      const pod = podNames[lower_(row.v[i])];
      if (pod && lower_(pod) !== lower_(CONFIG.LEGACY_POD)) {
        issues.push({ text: 'Users row ' + row.r + ': ' + get_(U, row, 'email') + ' belongs to ' + pod +
                            ' (found in column "' + (U.headers[i] || i) + '"), set PodName', fix: () => {
          set_(U, row, 'podName', pod); row.v[i] = '';
        } });
        break;
      }
    }
  });

  // 2. Savings rows with a pod name in the Payout Date column
  const sCols = schemaCols(S.col);
  const needSlot = [];
  S.rows.forEach(row => {
    const pod = podNames[lower_(get_(S, row, 'payoutDate'))];
    if (!pod) return;
    const podRow = findPod_(pod);
    const active = podRow && clean_(get_(P, podRow, 'status')).toUpperCase() === STATUS.POD_ACTIVE;
    // Read every other cell of the row: a small whole number is the slot, a large one the amount
    let slot = 0, amount = 0;
    const notes = [];
    row.v.forEach((v, i) => {
      if (i === S.col.email || i === S.col.payoutDate) return;
      const n = (typeof v === 'number' || /^\d+(\.\d+)?$/.test(clean_(v))) ? Number(v) : NaN;
      if (!isNaN(n)) { if (n >= 1 && n <= CONFIG.MAX_POD_SIZE && !slot) slot = n; else if (n > CONFIG.MAX_POD_SIZE && !amount) amount = n; }
      else if (clean_(v) && lower_(v) !== lower_(pod) && sCols.indexOf(i) < 0 || (i === S.col.notes && clean_(v))) notes.push(clean_(v));
    });
    const payAmt = amount || (podRow && num_(get_(P, podRow, 'payoutAmount'))) || CONFIG.DEFAULT_PAYOUT;
    const item = { row: row, pod: pod, slot: slot };
    if (!slot) needSlot.push(item);
    issues.push({ text: 'Savings row ' + row.r + ': ' + get_(S, row, 'email') + ' -> pod ' + pod + ', slot ' +
                        (slot || '(next free)') + ', amount ' + payAmt + ', date ' + (active ? 'kept' : '"Pending cycle start"'), fix: () => {
      const v = row.v.map((x, i) => (sCols.indexOf(i) < 0 ? '' : x));
      row.v = v;
      set_(S, row, 'podName', pod);
      set_(S, row, 'payoutAmount', payAmt);
      set_(S, row, 'cycle', item.slot || '');
      if (!active) set_(S, row, 'payoutDate', 'Pending cycle start');
      set_(S, row, 'notes', 'Tidied by legacy repair' + (notes.length ? ' (was: ' + notes.join(', ') + ')' : ''));
    } });
  });
  // Rows with no readable slot get the next free slot in their pod, in sheet order
  needSlot.forEach(item => {
    const used = podSavingsRows_(item.pod).concat(S.rows.filter(r => podNames[lower_(get_(S, r, 'payoutDate'))] === item.pod))
      .map(r => num_(get_(S, r, 'cycle'))).filter(n => n >= 1 && n <= CONFIG.MAX_POD_SIZE);
    needSlot.filter(x => x.pod === item.pod && x.slot).forEach(x => used.push(x.slot));
    let n = 1; while (used.indexOf(n) >= 0) n++;
    item.slot = n;
  });

  // 3. Payout dates stored as text ("30 September 2026") become real dates
  S.rows.forEach(row => {
    const d = parseTextDate_(get_(S, row, 'payoutDate'));
    if (!d) return;
    issues.push({ text: 'Savings row ' + row.r + ': ' + get_(S, row, 'email') + ' payout date "' + get_(S, row, 'payoutDate') +
                        '" stored as a real date', fix: () => { set_(S, row, 'payoutDate', d); } });
  });
  return issues;
}

function repairLegacy_(apply) {
  const res = run_(() => {
    const issues = legacyIssues_();
    const lines = issues.map(x => x.text);
    if (apply) {
      issues.forEach(x => x.fix());
      // A pod whose members all have real payout dates is running: mark it ACTIVE
      const P = ensurePods_();
      const S = table_('Savings');
      P.rows.forEach(pr => {
        const name = clean_(get_(P, pr, 'podName'));
        const rows = podSavingsRows_(name);
        if (!rows.length || !rows.every(r => isDate_(get_(S, r, 'payoutDate')))) return;
        if (clean_(get_(P, pr, 'status')).toUpperCase() !== STATUS.POD_ACTIVE) {
          set_(P, pr, 'status', STATUS.POD_ACTIVE);
          lines.push('Pods: ' + name + ' marked ACTIVE (all members have payout dates)');
        }
        if (!num_(get_(P, pr, 'payoutAmount'))) set_(P, pr, 'payoutAmount', num_(get_(S, rows[0], 'payoutAmount')) || CONFIG.DEFAULT_PAYOUT);
        if (!num_(get_(P, pr, 'round'))) set_(P, pr, 'round', 1);
        if (!clean_(get_(P, pr, 'frequency'))) {
          const days = rows.map(r => get_(S, r, 'payoutDate')).map(d => d.getDate());
          if (days.every(d => d === 15 || d >= 28)) set_(P, pr, 'frequency', 'Semi-monthly');
        }
        if (!isDate_(get_(P, pr, 'startDate'))) {
          const first = rows.map(r => get_(S, r, 'payoutDate')).sort((a, b) => a - b)[0];
          set_(P, pr, 'startDate', first);
        }
      });
      const counts = podCounts_();
      P.rows.forEach(pr => { const n = clean_(get_(P, pr, 'podName')); if (n) set_(P, pr, 'memberCount', counts[n] || 0); });
    }
    return { text: lines.length ? (apply ? 'Applied ' : 'Would apply ') + lines.length + ' fix(es):\n' + lines.join('\n')
                                : 'Nothing to repair.' };
  }, true);
  return res.ok ? res.text : res.error;
}

/** Admin utility: check which Google Sheet the portal is currently connected to. */
function getActiveSheetId() {
  return editorOnly_(() => {
    try {
      const ss = getSpreadsheet_();
      const id = ss.getId();
      const name = ss.getName();
      const out = 'Connected to Sheet: "' + name + '" (ID: ' + id + ')';
      console.log(out);
      return out;
    } catch (e) {
      const err = 'Error connecting to Sheet: ' + e.message;
      console.error(err);
      return err;
    }
  });
}

/** Admin utility: bind the portal to a specific Google Sheet by ID without modifying code. */
function setSpreadsheetId(id) {
  return editorOnly_(() => {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new Error('Provide a valid Google Sheet ID.');
    propsSet_('SPREADSHEET_ID', cleanId);
    const out = 'Script Property SPREADSHEET_ID set to: ' + cleanId;
    console.log(out);
    return out;
  });
}
