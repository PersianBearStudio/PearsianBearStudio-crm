/**
 * Row mappers: PostgREST snake_case rows -> the camelCase models of
 * src/types/models.ts. The shapes must stay identical to the ones the
 * client-side repository contract promises, so no view changes (INTEGRATION_ARCHITECTURE.md section 5).
 *
 * `internalNotes` is not a column: inquiry_notes is canonical and the
 * newest note body is projected onto it at read time.
 */

import type {
  ActivityLog,
  ActivityType,
  AdminUser,
  Communication,
  CommunicationChannel,
  CommunicationDirection,
  CommunicationStatus,
  CRMSettings,
  Customer,
  DensityPreference,
  EmailTemplate,
  GeneralSettings,
  Inquiry,
  InquiryStatus,
  NotificationSettings,
  Role,
  TemplateCategory,
  ThemePreference,
} from '../types/models.ts';

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function nullableStr(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function iso(value: unknown): string {
  return typeof value === 'string' && value !== '' ? value : new Date(0).toISOString();
}

export interface InquiryRow {
  id?: unknown;
  customer_id?: unknown;
  full_name?: unknown;
  email?: unknown;
  company_name?: unknown;
  project_type?: unknown;
  project_description?: unknown;
  target_audience?: unknown;
  current_website_url?: unknown;
  customer_problem?: unknown;
  expected_timeline?: unknown;
  budget?: unknown;
  additional_details?: unknown;
  status?: unknown;
  submitted_at?: unknown;
  updated_at?: unknown;
}

export function mapInquiry(row: InquiryRow, internalNotes = ''): Inquiry {
  return {
    id: str(row.id),
    fullName: str(row.full_name),
    email: str(row.email),
    companyName: nullableStr(row.company_name),
    projectType: str(row.project_type),
    projectDescription: str(row.project_description),
    targetAudience: str(row.target_audience),
    currentWebsiteUrl: nullableStr(row.current_website_url),
    customerProblem: str(row.customer_problem),
    expectedTimeline: str(row.expected_timeline),
    budget: str(row.budget),
    additionalDetails: nullableStr(row.additional_details),
    status: str(row.status, 'pending_review') as InquiryStatus,
    internalNotes,
    submittedAt: iso(row.submitted_at),
    updatedAt: iso(row.updated_at),
    customerId: nullableStr(row.customer_id),
  };
}

export interface CustomerRow {
  id?: unknown;
  full_name?: unknown;
  email?: unknown;
  phone?: unknown;
  company_name?: unknown;
  website?: unknown;
  location?: unknown;
  notes?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
}

export function mapCustomer(row: CustomerRow): Customer {
  return {
    id: str(row.id),
    fullName: str(row.full_name),
    email: str(row.email),
    phone: nullableStr(row.phone),
    companyName: nullableStr(row.company_name),
    website: nullableStr(row.website),
    location: nullableStr(row.location),
    notes: str(row.notes),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export interface TemplateRow {
  id?: unknown;
  name?: unknown;
  category?: unknown;
  subject?: unknown;
  body?: unknown;
  is_system?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
}

export function mapTemplate(row: TemplateRow): EmailTemplate {
  return {
    id: str(row.id),
    name: str(row.name),
    category: str(row.category, 'general') as TemplateCategory,
    subject: str(row.subject),
    body: str(row.body),
    isSystem: row.is_system === true,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export interface CommunicationRow {
  id?: unknown;
  inquiry_id?: unknown;
  customer_id?: unknown;
  channel?: unknown;
  direction?: unknown;
  recipient_email?: unknown;
  subject?: unknown;
  body?: unknown;
  template_id?: unknown;
  status?: unknown;
  sent_at?: unknown;
  created_at?: unknown;
}

export function mapCommunication(row: CommunicationRow): Communication {
  return {
    id: str(row.id),
    inquiryId: str(row.inquiry_id),
    customerId: nullableStr(row.customer_id),
    channel: str(row.channel, 'email') as CommunicationChannel,
    direction: str(row.direction, 'outbound') as CommunicationDirection,
    recipientEmail: str(row.recipient_email),
    subject: str(row.subject),
    body: str(row.body),
    templateId: nullableStr(row.template_id),
    status: str(row.status, 'queued') as CommunicationStatus,
    sentAt: nullableStr(row.sent_at),
    createdAt: iso(row.created_at),
  };
}

export interface ActivityRow {
  id?: unknown;
  type?: unknown;
  actor_id?: unknown;
  inquiry_id?: unknown;
  customer_id?: unknown;
  summary?: unknown;
  created_at?: unknown;
}

export function mapActivity(row: ActivityRow): ActivityLog {
  return {
    id: str(row.id),
    type: str(row.type, 'inquiry_updated') as ActivityType,
    actorId: str(row.actor_id),
    inquiryId: nullableStr(row.inquiry_id),
    customerId: nullableStr(row.customer_id),
    summary: str(row.summary),
    createdAt: iso(row.created_at),
  };
}

export interface ProfileRow {
  id?: unknown;
  email?: unknown;
  display_name?: unknown;
  role?: unknown;
  avatar_initials?: unknown;
  created_at?: unknown;
  last_login_at?: unknown;
}

export function mapAdminUser(row: ProfileRow): AdminUser {
  const email = str(row.email);
  const initialsSource = (email.split('@')[0] || 'ad').replace(/[^a-z0-9]/gi, '');
  return {
    id: str(row.id),
    name: str(row.display_name, initialsSource || 'Administrator'),
    email,
    role: str(row.role, 'viewer') as Role,
    avatarInitials: str(row.avatar_initials, (initialsSource.slice(0, 2) || 'AD').toUpperCase()),
    createdAt: iso(row.created_at),
    lastLoginAt: nullableStr(row.last_login_at),
  };
}

interface SettingsRow {
  general?: unknown;
  appearance?: unknown;
  notifications?: unknown;
}

const DEFAULT_GENERAL: GeneralSettings = {
  studioName: 'PersianBearStudio',
  contactEmail: 'studio@persianbearstudio.com',
  timezone: 'Europe/Warsaw',
  dateFormat: 'D MMM YYYY',
};

const DEFAULT_APPEARANCE: { theme: ThemePreference; density: DensityPreference } = {
  theme: 'dark',
  density: 'comfortable',
};

const DEFAULT_NOTIFICATIONS: NotificationSettings = {
  emailOnNewInquiry: true,
  dailyDigest: true,
  telegramAlerts: false,
};

function pick<T extends object>(value: unknown, fallback: T): T {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ...fallback };
  return { ...fallback, ...(value as Partial<T>) };
}

export function mapSettings(row: SettingsRow | null): {
  general: GeneralSettings;
  appearance: { theme: ThemePreference; density: DensityPreference };
  notifications: NotificationSettings;
} {
  if (!row) {
    return {
      general: { ...DEFAULT_GENERAL },
      appearance: { ...DEFAULT_APPEARANCE },
      notifications: { ...DEFAULT_NOTIFICATIONS },
    };
  }
  return {
    general: pick(row.general, DEFAULT_GENERAL),
    appearance: pick(row.appearance, DEFAULT_APPEARANCE),
    notifications: pick(row.notifications, DEFAULT_NOTIFICATIONS),
  };
}

/**
 * Builds a full CRMSettings with the INTEGRATIONS PROBED, never stored
 * (review note 3). `probe.verified` is false when the status view itself
 * could not be read, in which case the Website API status says so instead
 * of guessing either way.
 */
export function withIntegrations(
  base: ReturnType<typeof mapSettings>,
  probe: { websiteSyncInstalled: boolean; syncFailureCount: number; verified?: boolean },
): CRMSettings {
  const verified = probe.verified !== false;
  return {
    ...base,
    integrations: {
      supabase: {
        status: 'connected',
        note: 'Connected - this CRM reads and writes through the Supabase API with row-level security.',
      },
      websiteApi: !verified
        ? {
            status: 'not_connected',
            note: 'Not connected - the website sync status could not be verified on the server.',
          }
        : probe.websiteSyncInstalled
          ? {
              status: 'connected',
              note: `Connected - new website inquiries are imported automatically (${probe.syncFailureCount} sync failure(s) logged).`,
            }
          : {
              status: 'not_connected',
              note: 'Not connected - the database sync trigger is not installed, so website inquiries are not imported yet.',
            },
      gmail: {
        status: 'not_connected',
        note: 'Not connected - composed emails are saved to history only and are never sent.',
      },
      telegram: {
        status: 'not_connected',
        note: 'Not connected - no bot token is configured, so no alerts are pushed.',
      },
    },
  };
}
