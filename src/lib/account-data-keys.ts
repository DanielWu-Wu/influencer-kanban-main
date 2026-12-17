export const USER_DATA_KEYS = {
  INFLUENCERS: 'influencers',
  TEMPLATES: 'email_templates',
  REMINDERS: 'reminders',
  EMAILS: 'email_records',
  COLLABORATIONS: 'collaborations',
  TODOS: 'todos',
  CALENDAR_EVENTS: 'calendar_events',
  GMAIL_THREADS: 'gmail_threads',
  GMAIL_TRANSLATIONS: 'gmail_translations',
  GMAIL_DRAFTS: 'gmail_drafts',
  GMAIL_AI_SUGGESTIONS: 'gmail_ai_suggestions',
  DAILY_GMAIL_SUMMARIES: 'daily_gmail_summaries',
  DAILY_GMAIL_COMPLETIONS: 'daily_gmail_completions',
  DAILY_GMAIL_TASKS: 'daily_gmail_tasks',
  DAILY_MAIL_TASKS_V3: 'daily_mail_tasks_v3',
  OUTREACH_DRAFTS: 'outreach_drafts',
  EMAIL_GENERATION_TASKS: 'email_generation_tasks',
  MAIL_ACCOUNTS: 'mail_accounts',
  MAIL_ACCOUNT_BINDINGS: 'mail_account_bindings',
  DELETED_CREATOR_PROSPECTS: 'deleted_creator_prospects',
  LEGACY_BACKUP: '_legacy_backup_v1',
} as const;

export type UserDataKey = typeof USER_DATA_KEYS[keyof typeof USER_DATA_KEYS];

// These collections have stable record IDs and can be rebased on other devices' edits.
export const VERSIONED_COLLECTIONS = new Set<UserDataKey>([
  USER_DATA_KEYS.TODOS, USER_DATA_KEYS.CALENDAR_EVENTS, USER_DATA_KEYS.REMINDERS,
  USER_DATA_KEYS.DAILY_MAIL_TASKS_V3, USER_DATA_KEYS.MAIL_ACCOUNT_BINDINGS,
]);

export const PUBLIC_USER_DATA_KEYS = new Set<UserDataKey>([
  USER_DATA_KEYS.INFLUENCERS,
  USER_DATA_KEYS.TEMPLATES,
  USER_DATA_KEYS.REMINDERS,
  USER_DATA_KEYS.EMAILS,
  USER_DATA_KEYS.COLLABORATIONS,
  USER_DATA_KEYS.TODOS,
  USER_DATA_KEYS.CALENDAR_EVENTS,
  USER_DATA_KEYS.GMAIL_THREADS,
  USER_DATA_KEYS.GMAIL_TRANSLATIONS,
  USER_DATA_KEYS.GMAIL_DRAFTS,
  USER_DATA_KEYS.GMAIL_AI_SUGGESTIONS,
  USER_DATA_KEYS.DAILY_GMAIL_SUMMARIES,
  USER_DATA_KEYS.DAILY_GMAIL_COMPLETIONS,
  USER_DATA_KEYS.DAILY_GMAIL_TASKS,
  USER_DATA_KEYS.DAILY_MAIL_TASKS_V3,
  USER_DATA_KEYS.OUTREACH_DRAFTS,
  USER_DATA_KEYS.EMAIL_GENERATION_TASKS,
  USER_DATA_KEYS.MAIL_ACCOUNTS,
  USER_DATA_KEYS.MAIL_ACCOUNT_BINDINGS,
  USER_DATA_KEYS.DELETED_CREATOR_PROSPECTS,
]);

// Load all versioned keys together with their merge bases. Legacy collections
// without a workspace reader stay available through the unfiltered endpoint.
export const ACCOUNT_SECTIONS = {
  startup: [
    ...VERSIONED_COLLECTIONS, USER_DATA_KEYS.TEMPLATES, USER_DATA_KEYS.GMAIL_TRANSLATIONS,
    USER_DATA_KEYS.DAILY_GMAIL_SUMMARIES, USER_DATA_KEYS.DAILY_GMAIL_COMPLETIONS,
    USER_DATA_KEYS.DAILY_GMAIL_TASKS, USER_DATA_KEYS.EMAIL_GENERATION_TASKS,
    USER_DATA_KEYS.DELETED_CREATOR_PROSPECTS,
  ],
  mail: [USER_DATA_KEYS.GMAIL_DRAFTS, USER_DATA_KEYS.GMAIL_AI_SUGGESTIONS],
  reminders: [USER_DATA_KEYS.INFLUENCERS],
} satisfies Record<string, UserDataKey[]>;

export type DeferredSection = Exclude<keyof typeof ACCOUNT_SECTIONS, 'startup'>;
