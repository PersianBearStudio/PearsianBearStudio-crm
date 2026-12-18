/**
 * Supabase-backed implementation of `CrmRepository`
 * (INTEGRATION_ARCHITECTURE.md §5).
 *
 * Every call goes to the CRM Worker on the same origin with cookie
 * credentials; the Worker verifies the session, applies validation and
 * writes the audit row, then calls PostgREST with the admin's own JWT so
 * RLS applies a second time. This class never sees a token, a key or a
 * Supabase URL - only the documented `/api/*` surface.
 */

import type {
  ActivityLog,
  Communication,
  CRMSettings,
  Customer,
  EmailTemplate,
  Inquiry,
} from '../../types/models';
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
} from '../../types/inputs';
import { apiRequest } from './client';
import { isNotFound, type CrmRepository } from '../repository';

type QueryValue = string | number | null | undefined;

/** Encodes only the parts that must be encoded; skips empty values. */
function queryString(params: Record<string, QueryValue>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === '') continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

function encodeId(id: string): string {
  return encodeURIComponent(id);
}

export class SupabaseRepository implements CrmRepository {
  // --- Inquiries ----------------------------------------------------------

  async listInquiries(query: InquiryQuery = {}): Promise<Inquiry[]> {
    return apiRequest<Inquiry[]>(
      `/inquiries${queryString({
        q: query.search,
        status: query.status && query.status !== 'all' ? query.status : null,
        type: query.projectType,
        sort: query.sort,
        order: query.order,
      })}`,
    );
  }

  async getInquiry(id: string): Promise<Inquiry | null> {
    try {
      return await apiRequest<Inquiry>(`/inquiries/${encodeId(id)}`);
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async createInquiry(input: CreateInquiryInput): Promise<Inquiry> {
    return apiRequest<Inquiry>('/inquiries', { method: 'POST', body: input });
  }

  async updateInquiry(id: string, input: UpdateInquiryInput): Promise<Inquiry> {
    return apiRequest<Inquiry>(`/inquiries/${encodeId(id)}`, { method: 'PATCH', body: input });
  }

  async updateInquiryStatus(id: string, status: Inquiry['status']): Promise<Inquiry> {
    return apiRequest<Inquiry>(`/inquiries/${encodeId(id)}`, {
      method: 'PATCH',
      body: { status },
    });
  }

  async deleteInquiry(id: string): Promise<void> {
    await apiRequest<{ deleted: boolean }>(`/inquiries/${encodeId(id)}`, { method: 'DELETE' });
  }

  // --- Customers ----------------------------------------------------------

  async listCustomers(): Promise<Customer[]> {
    return apiRequest<Customer[]>('/customers');
  }

  async getCustomer(id: string): Promise<Customer | null> {
    try {
      return await apiRequest<Customer>(`/customers/${encodeId(id)}`);
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async createCustomer(input: CreateCustomerInput): Promise<Customer> {
    return apiRequest<Customer>('/customers', { method: 'POST', body: input });
  }

  async updateCustomer(id: string, input: UpdateCustomerInput): Promise<Customer> {
    return apiRequest<Customer>(`/customers/${encodeId(id)}`, { method: 'PATCH', body: input });
  }

  // --- Email templates ----------------------------------------------------

  async listTemplates(): Promise<EmailTemplate[]> {
    return apiRequest<EmailTemplate[]>('/templates');
  }

  async createTemplate(input: CreateTemplateInput): Promise<EmailTemplate> {
    return apiRequest<EmailTemplate>('/templates', { method: 'POST', body: input });
  }

  async updateTemplate(id: string, input: UpdateTemplateInput): Promise<EmailTemplate> {
    return apiRequest<EmailTemplate>(`/templates/${encodeId(id)}`, {
      method: 'PATCH',
      body: input,
    });
  }

  async duplicateTemplate(id: string): Promise<EmailTemplate> {
    return apiRequest<EmailTemplate>(`/templates/${encodeId(id)}/duplicate`, {
      method: 'POST',
      body: {},
    });
  }

  /** Throws `CrmError('conflict')` for system templates (duplicate instead). */
  async deleteTemplate(id: string): Promise<void> {
    await apiRequest<{ deleted: boolean }>(`/templates/${encodeId(id)}`, { method: 'DELETE' });
  }

  // --- Communications -----------------------------------------------------

  async listCommunications(filter: CommunicationQuery = {}): Promise<Communication[]> {
    return apiRequest<Communication[]>(
      `/communications${queryString({
        inquiryId: filter.inquiryId,
        customerId: filter.customerId,
        channel: filter.channel,
        limit: filter.limit,
      })}`,
    );
  }

  async createCommunication(input: CreateCommunicationInput): Promise<Communication> {
    return apiRequest<Communication>('/communications', { method: 'POST', body: input });
  }

  // --- Activity -----------------------------------------------------------

  async listActivity(query: ActivityQuery = {}): Promise<ActivityLog[]> {
    return apiRequest<ActivityLog[]>(
      `/activity${queryString({ inquiryId: query.inquiryId, limit: query.limit })}`,
    );
  }

  // --- Settings -----------------------------------------------------------

  async getSettings(): Promise<CRMSettings> {
    return apiRequest<CRMSettings>('/settings');
  }

  /**
   * Persists only the stored groups; `integrations` is recomputed from a
   * live probe on every read and is never accepted from the client
   * (review note 3).
   */
  async updateSettings(settings: CRMSettings): Promise<CRMSettings> {
    return apiRequest<CRMSettings>('/settings', {
      method: 'PUT',
      body: {
        general: settings.general,
        appearance: settings.appearance,
        notifications: settings.notifications,
      },
    });
  }
}
