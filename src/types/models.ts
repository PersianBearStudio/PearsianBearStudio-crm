/**
 * PersianBearStudio CRM - data models (ARCHITECTURE.md §3).
 *
 * Single source of truth for every record shape. Views and business logic
 * import from here and never re-declare shapes locally.
 *
 * Conventions: human-readable stable IDs (`INQ-2026-0001`, `CUS-0001`,
 * `TPL-001`, `COM-0001`, `ACT-0001`, `USR-001`); dates are ISO-8601 UTC
 * strings; all date rendering goes through `lib/format.ts` (Phase 3).
 */

/** The five canonical inquiry statuses. No other identifiers without approval. */
export type InquiryStatus =
  | 'pending_review'
  | 'in_progress'
  | 'awaiting_customer'
  | 'resolved'
  | 'closed';

export type ThemePreference = 'dark' | 'light' | 'system';

export type DensityPreference = 'comfortable' | 'compact';

export type Role = 'owner' | 'admin' | 'viewer';

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  avatarInitials: string;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface Customer {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  companyName: string | null;
  website: string | null;
  location: string | null;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface Inquiry {
  id: string;
  fullName: string;
  email: string;
  companyName: string | null;
  projectType: string;
  projectDescription: string;
  targetAudience: string;
  currentWebsiteUrl: string | null;
  customerProblem: string;
  expectedTimeline: string;
  budget: string;
  additionalDetails: string | null;
  status: InquiryStatus;
  /** Internal notes visible only to administrators. */
  internalNotes: string;
  submittedAt: string;
  updatedAt: string;
  /** Single source of truth for the customer link. */
  customerId: string | null;
}

export type TemplateCategory = 'inquiry' | 'proposal' | 'follow_up' | 'outcome' | 'general';

export interface EmailTemplate {
  id: string;
  name: string;
  category: TemplateCategory;
  subject: string;
  body: string;
  /** System templates are installed by the database migration; users can duplicate them. */
  isSystem: boolean;
  createdAt: string;
  updatedAt: string;
}

export type CommunicationChannel = 'email' | 'note' | 'call';

export type CommunicationDirection = 'outbound' | 'inbound';

export type CommunicationStatus = 'draft' | 'queued' | 'sent' | 'failed';

export interface Communication {
  id: string;
  inquiryId: string;
  customerId: string | null;
  channel: CommunicationChannel;
  direction: CommunicationDirection;
  recipientEmail: string;
  subject: string;
  body: string;
  templateId: string | null;
  status: CommunicationStatus;
  sentAt: string | null;
  createdAt: string;
}

export type ActivityType =
  | 'inquiry_created'
  | 'inquiry_updated'
  | 'status_changed'
  | 'note_added'
  | 'inquiry_deleted'
  | 'customer_created'
  | 'customer_updated'
  | 'email_drafted'
  | 'template_created'
  | 'template_updated'
  | 'template_deleted'
  | 'settings_updated'
  | 'auth_sign_in'
  | 'auth_sign_out';

export interface ActivityLog {
  id: string;
  type: ActivityType;
  actorId: string;
  inquiryId: string | null;
  customerId: string | null;
  summary: string;
  createdAt: string;
}

export interface GeneralSettings {
  studioName: string;
  contactEmail: string;
  timezone: string;
  dateFormat: string;
}

export interface AppearanceSettings {
  theme: ThemePreference;
  density: DensityPreference;
}

export interface NotificationSettings {
  emailOnNewInquiry: boolean;
  dailyDigest: boolean;
  telegramAlerts: boolean;
}

export type IntegrationState = 'not_connected' | 'connecting' | 'connected';

export interface IntegrationConfig {
  status: IntegrationState;
  /** Honest note shown in the UI; never claims a live connection. */
  note: string;
}

export interface CRMSettings {
  general: GeneralSettings;
  appearance: AppearanceSettings;
  notifications: NotificationSettings;
  integrations: {
    supabase: IntegrationConfig;
    gmail: IntegrationConfig;
    telegram: IntegrationConfig;
    websiteApi: IntegrationConfig;
  };
}
