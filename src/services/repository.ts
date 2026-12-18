import type {
  ActivityLog,
  Communication,
  CRMSettings,
  Customer,
  EmailTemplate,
  Inquiry,
} from '../types/models';
import type {
  ActivityQuery,
  CommunicationQuery,
  CreateCommunicationInput,
  CreateCustomerInput,
  CreateInquiryInput,
  CreateTemplateInput,
  InquiryQuery,
  UpdateCustomerInput,
  UpdateInquiryInput,
  UpdateTemplateInput,
} from '../types/inputs';
import { SupabaseRepository } from './supabase/supabase-repository';

/**
 * The single data-access contract of the CRM (ARCHITECTURE.md §5).
 *
 * UI and business logic may ONLY talk to this interface. The only
 * implementation is `SupabaseRepository`, which calls the CRM Worker's
 * `/api/*` endpoints with `credentials: 'same-origin'` - the Worker
 * verifies the session and talks to Supabase with the admin's own JWT, so
 * RLS applies a second time (INTEGRATION_ARCHITECTURE.md §5).
 *
 * `actorId` stays in the signatures for call-site compatibility but is
 * deliberately unused: the server records the actor from the JWT, so a
 * client can never attribute a change to someone else (review note 1).
 */
export interface CrmRepository {
  // Inquiries
  listInquiries(query?: InquiryQuery): Promise<Inquiry[]>;
  getInquiry(id: string): Promise<Inquiry | null>;
  createInquiry(input: CreateInquiryInput, actorId?: string): Promise<Inquiry>;
  updateInquiry(id: string, input: UpdateInquiryInput, actorId?: string): Promise<Inquiry>;
  updateInquiryStatus(
    id: string,
    status: Inquiry['status'],
    actorId?: string,
  ): Promise<Inquiry>;
  deleteInquiry(id: string, actorId?: string): Promise<void>;

  // Customers
  listCustomers(): Promise<Customer[]>;
  getCustomer(id: string): Promise<Customer | null>;
  createCustomer(input: CreateCustomerInput, actorId?: string): Promise<Customer>;
  updateCustomer(id: string, input: UpdateCustomerInput, actorId?: string): Promise<Customer>;

  // Email templates
  listTemplates(): Promise<EmailTemplate[]>;
  createTemplate(input: CreateTemplateInput, actorId?: string): Promise<EmailTemplate>;
  updateTemplate(id: string, input: UpdateTemplateInput, actorId?: string): Promise<EmailTemplate>;
  duplicateTemplate(id: string, actorId?: string): Promise<EmailTemplate>;
  deleteTemplate(id: string, actorId?: string): Promise<void>;

  // Communications
  listCommunications(filter?: CommunicationQuery): Promise<Communication[]>;
  createCommunication(input: CreateCommunicationInput, actorId?: string): Promise<Communication>;

  // Activity (auth rows are written by the auth endpoints themselves)
  listActivity(query?: ActivityQuery): Promise<ActivityLog[]>;

  // Settings (integrations are probed server-side on every read)
  getSettings(): Promise<CRMSettings>;
  updateSettings(settings: CRMSettings, actorId?: string): Promise<CRMSettings>;
}

export type CrmErrorCode =
  | 'not_found'
  | 'validation'
  | 'storage'
  | 'conflict'
  /** No valid session: the client must sign in again (review §5 error contract). */
  | 'unauthorized'
  /** The Worker or Supabase refused the request as too frequent. */
  | 'rate_limited';

/**
 * Typed repository error. The UI maps codes to friendly inline messages
 * and must never show a raw stack trace to the user.
 */
export class CrmError extends Error {
  readonly code: CrmErrorCode;

  constructor(code: CrmErrorCode, message: string) {
    super(message);
    this.name = 'CrmError';
    this.code = code;
  }
}

/** True for an error raised because the record does not exist. */
export function isNotFound(error: unknown): error is CrmError {
  return error instanceof CrmError && error.code === 'not_found';
}

/**
 * The repository factory: always the Supabase-backed implementation.
 * `state/*` imports only from this module, so the data layer stays
 * swappable without touching views (INTEGRATION_ARCHITECTURE.md §5).
 *
 * Constructed on first use so this module and its implementation can be
 * imported in either order (they reference each other for `CrmError`).
 */
let repositorySingleton: CrmRepository | null = null;

export function getRepository(): CrmRepository {
  repositorySingleton ??= new SupabaseRepository();
  return repositorySingleton;
}
