// Words shown after a form, and the small cookie that carries them. No server imports: client forms use it too.

/** Short, plain messages for the error codes the services raise. Unknown codes get a generic line. */
const TEXT: Record<string, string> = {
  invalid_credentials: 'Email or password is not right.',
  too_many_attempts: 'Too many attempts. Wait a few minutes and try again.',
  invalid_code: 'That code is not right.',
  browser_key_missing:
    'This browser did not send its sign-in key. Try again. If it stays like this, allow this site to store data.',
  code_expired: 'That code has expired. Sign in again to get a new one.',
  link_invalid: 'This link has expired or was already used.',
  plate_in_use: 'This plate is already registered in the building.',
  plate_invalid_characters: 'The plate has characters that are not A to Z or 0 to 9.',
  plate_too_short: 'The plate is too short.',
  plate_too_long: 'The plate is too long.',
  plate_empty: 'Enter a plate.',
  company_required: 'Choose a company.',
  invalid_vehicle: 'Check the vehicle details.',
  invalid_company: 'Check the company name and bay limit.',
  invalid_invite: 'Check the name and email address.',
  invalid_label: 'Enter a device name of 1 to 60 characters.',
  import_unavailable: 'This check has expired or was already applied. Check the file again.',
  forbidden: 'You are not allowed to do that.',
  csrf: 'The page was out of date. Try again.',
  mfa_required: 'Sign in with an emailed code to use this role.',
  not_found: 'That item was not found.',
  password_same_as_email: 'Choose a password that is not your email address.',
  password_mismatch: 'The two passwords are different.',
  csv_too_large: 'That file is larger than 1 MB.',
  csv_too_many_rows: 'That file has more than 2000 rows.',
  email_in_use: 'That email address already has an account.',
  company_suspended: 'This company is suspended. Ask the building manager.',
  request_closed: 'That was already answered or has ended.',
  token_expired: 'This link has expired.',
  invalid_pass: 'Check the visitor name, the plate and the time window.',
  company_unavailable: 'That company is not available.',
  code_unavailable: 'Could not make a code just now. Try again.',
  blocklisted: 'That plate is on the blocklist.',
  already_inside: 'That vehicle is already inside.',
  invalid_settings: 'Check the numbers. The timeout must be longer than the escalation time.',
  settings_bays: 'Total bays is a whole number from 0 to 100000.',
  settings_escalation: 'Escalate after is a whole number of minutes from 1 to 30.',
  settings_sms: 'Send SMS after is a whole number of minutes from 0 to 30.',
  settings_timeout: 'Expire request after is a whole number of minutes from 5 to 120.',
  settings_auto_close: 'Close open entries after is a whole number of hours from 6 to 48.',
  settings_window: 'Approval stays valid for is a whole number of minutes from 15 to 1440.',
  settings_pass_hours: 'New passes last is a whole number of hours from 1 to 168.',
  settings_pass_entries: 'Entries on a new pass is a whole number from 1 to 50.',
  settings_photos: 'Keep plate photos for is a whole number of days from 1 to 90.',
  settings_events: 'Keep the gate log for is a whole number of months from 1 to 36.',
  invalid_gate_name: 'Enter a gate name of 1 to 60 characters.',
  gate_name_in_use: 'A gate with that name already exists.',
  already_blocked: 'That plate is already on the blocklist.',
  reason_too_long: 'The reason can be at most 200 characters.',
  email_unavailable: 'That email address cannot be invited. It may already have an account.',
  never_accepted: 'This person never set a password. Invite them again to give them access.',
  invite_in_demo: 'Invitations are switched off in the demo.',
  invalid_email: 'Enter a valid email address.',
  invalid_name: 'Enter a name of 1 to 100 characters.',
  invalid_building: 'Check the names and the email address.',
  invalid_organisation_name: 'Enter an organisation name of 1 to 120 characters.',
  invalid_building_name: 'Enter a building name of 1 to 120 characters.',
  invalid_manager_name: 'Enter a manager name of 1 to 80 characters.',
  building_required: 'Sign in to a building first.',
  csv_missing_plate_column:
    'The first line must name the columns, and one must be called plate. Example: plate,owner,type,valid_until',
  csv_unreadable:
    'The file could not be read. Save it as CSV (UTF-8) and check that every quote is closed.',
  csv_empty: 'Paste some rows or choose a file.',
  company_name_in_use: 'A company with that name already exists.',
  invalid_company_name: 'Enter a company name of 1 to 80 characters.',
  invalid_bay_limit: 'The bay limit is a whole number from 0 to 100000.',
  plain_name_only:
    "In the demo a name can use only letters, digits, spaces and & ' ( ) - (up to 60 characters).",
  owner_too_long: 'The owner name can be at most 80 characters.',
  invalid_valid_until: 'Valid until must be a real date (YYYY-MM-DD).',
  invalid_pass_name: 'Enter a visitor name of 1 to 60 characters.',
  invalid_pass_email: 'The email address is not valid.',
  pass_bad_start: 'The start is not a real date and time.',
  pass_bad_end: 'The end is not a real date and time.',
  pass_bad_hours: 'Valid for is a whole number of hours from 1 to 744.',
  pass_start_past: 'The start is in the past. Leave it empty to start now.',
  pass_start_far: 'A pass can start at most 90 days from now.',
  pass_end_order: 'The pass must end after it starts, and in the future.',
  pass_too_long: 'A pass can last at most 31 days.',
  company_changed:
    'Someone else changed this company in the meantime. Check the values and save again.',
  invalid_member: 'Check the role and the company.',
  member_changed: 'Someone else changed this person in the meantime. Check the list and try again.',
  invalid_pass_phone: 'The phone number can be at most 20 characters.',
  invalid_pass_entries: 'Entries is a whole number from 1 to 50.',
  purpose_too_long: 'The purpose can be at most 80 characters.',
  too_many_passes: 'Too many passes were made in the last hour. Try again later.',
  too_many_requests: 'Too many requests. Wait a minute and try again.',
};
export function errorText(code: string | undefined): string | null {
  if (!code) return null;
  if (TEXT[code]) return TEXT[code];
  if (code.startsWith('password_'))
    return 'Choose a password of 12 to 128 characters that is not a common one.';
  return 'Something went wrong. Try again.';
}

/** Fixed success messages, so nothing typed into a URL is ever shown back. */
const OK: Record<string, string> = {
  saved: 'Saved.',
  added: 'Added.',
  imported: 'Imported.',
  invited: 'Invitation sent. In this demo it appears in the development outbox.',
  enabled: 'Person enabled.',
  member_changed: 'Changed. They are signed out and sign in again with the new access.',
  disabled: 'Person disabled. Their sessions stop working.',
  revoked: 'Revoked.',
  reset_sent: 'If that address has an account, a reset link is on its way.',
  password_set: 'Password set. You can sign in now.',
  removed: 'Removed.',
  resolved: 'Marked as resolved.',
  approved: 'Approved. The guard sees it within seconds.',
  declined: 'Declined.',
  created: 'Pass created.',
};
export function okText(key: string | undefined): string | null {
  return key ? (OK[key] ?? null) : null;
}

/** The field a service or check objected to, turned into a message of its own. */
const FIELD: Record<string, string> = {
  'invalid_invite.email': 'invalid_email',
  'invalid_invite.displayName': 'invalid_name',
  'invalid_company.name': 'invalid_company_name',
  'invalid_company.bayLimit': 'invalid_bay_limit',
  'invalid_building.organisation': 'invalid_organisation_name',
  'invalid_building.building': 'invalid_building_name',
  'invalid_building.gate': 'invalid_gate_name',
  'invalid_building.managerName': 'invalid_manager_name',
  'invalid_building.email': 'invalid_email',
  'invalid_vehicle.ownerName': 'owner_too_long',
  'invalid_vehicle.validUntil': 'invalid_valid_until',
  'invalid_pass.visitorName': 'invalid_pass_name',
  'invalid_pass.email': 'invalid_pass_email',
  'invalid_pass.phone': 'invalid_pass_phone',
  'invalid_pass.maxEntries': 'invalid_pass_entries',
  'invalid_pass.starts': 'pass_bad_start',
  'invalid_pass.ends': 'pass_bad_end',
  'invalid_pass.hours': 'pass_bad_hours',
  'invalid_pass.past': 'pass_start_past',
  'invalid_pass.ahead': 'pass_start_far',
  'invalid_pass.validTo': 'pass_end_order',
  'invalid_pass.length': 'pass_too_long',
  'invalid_settings.totalBays': 'settings_bays',
  'invalid_settings.escalationMinutes': 'settings_escalation',
  'invalid_settings.smsAfterMinutes': 'settings_sms',
  'invalid_settings.hardTimeoutMinutes': 'settings_timeout',
  'invalid_settings.autoCloseHours': 'settings_auto_close',
  'invalid_settings.approvalWindowMinutes': 'settings_window',
  'invalid_settings.passDefaultHours': 'settings_pass_hours',
  'invalid_settings.passDefaultEntries': 'settings_pass_entries',
  'invalid_settings.photoRetentionDays': 'settings_photos',
  'invalid_settings.eventRetentionMonths': 'settings_events',
};
export function problemCode(e: { code: string; details?: unknown }): string {
  const first = Array.isArray(e.details) ? String(e.details[0]) : '';
  return FIELD[`${e.code}.${first}`] ?? e.code;
}

/** What one form answer says. It travels in a short-lived cookie, never in the address. */
export interface Notice {
  nonce: string;
  ok?: string;
  e?: string;
  /** Which form was refused, and what was typed into it. Never passwords. */
  form?: string;
  values?: Record<string, string>;
  /** The visitor pass the message is about. */
  ref?: string;
}

const COOKIE_MAX = 3500;

/** Keeps the cookie inside the browser's size limit: the typed values are dropped before the message is. */
export function encodeNotice(n: Notice): string {
  const full = JSON.stringify(n);
  if (encodeURIComponent(full).length <= COOKIE_MAX) return full;
  const rest: Notice = { ...n };
  delete rest.values;
  return JSON.stringify(rest);
}

/** The notice, only if the address names the same one-time value as the cookie. A link alone shows nothing. */
export function matchNotice(cookie: string | undefined, m: string | undefined): Notice | null {
  if (!cookie || !m) return null;
  try {
    const n = JSON.parse(cookie) as Notice | null;
    return n && n.nonce === m ? n : null;
  } catch {
    return null;
  }
}

/** An approval link reports success only when this link's answer is the one that was recorded (AC-LINK-4). */
export function recordedAnswer(
  page: { status: string; tokenUsed: boolean } | null,
  done: string | undefined,
): 'approved' | 'declined' | null {
  if (!page?.tokenUsed) return null;
  if (done === 'approved' && page.status === 'APPROVED') return 'approved';
  if (done === 'declined' && page.status === 'DECLINED') return 'declined';
  return null;
}
