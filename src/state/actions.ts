import { getRepository } from '../services/repository';
import type {
  Communication,
  CRMSettings,
  Customer,
  EmailTemplate,
  Inquiry,
  InquiryStatus,
} from '../types/models';
import type {
  CreateCommunicationInput,
  CreateTemplateInput,
  UpdateCustomerInput,
  UpdateInquiryInput,
  UpdateTemplateInput,
} from '../types/inputs';
import { crmStore, invalidate } from './crm-store';
import { setDateFormatPreference } from '../lib/format';

/**
 * Mutation actions: the only way views change data (pages -> state ->
 * services -> repository). Every action runs through the repository; the
 * Worker validates, persists and writes exactly one activity row with the
 * signed-in user as actor, then these actions invalidate the affected
 * caches so the next render shows fresh data.
 *
 * No action passes an actor id any more: attribution comes from the JWT,
 * so a tampered body can never blame someone else (review note 1).
 */

export async function changeInquiryStatus(
  id: string,
  status: InquiryStatus,
): Promise<Inquiry> {
  const updated = await getRepository().updateInquiryStatus(id, status);
  invalidate(['inquiries', 'activity']);
  return updated;
}

export async function saveInquiry(
  id: string,
  input: UpdateInquiryInput,
): Promise<Inquiry> {
  const updated = await getRepository().updateInquiry(id, input);
  invalidate(['inquiries', 'activity']);
  return updated;
}

export async function removeInquiry(id: string): Promise<void> {
  await getRepository().deleteInquiry(id);
  invalidate(['inquiries', 'communications', 'activity']);
}

export async function saveCustomer(
  id: string,
  input: UpdateCustomerInput,
): Promise<Customer> {
  const updated = await getRepository().updateCustomer(id, input);
  invalidate(['customers', 'activity']);
  return updated;
}

/**
 * Records a communication (email/call/note). Nothing is ever delivered:
 * this CRM has no sending backend, so the server stores it as draft or
 * queued and `sentAt` stays null.
 */
export async function recordCommunication(
  input: CreateCommunicationInput,
): Promise<Communication> {
  const created = await getRepository().createCommunication(input);
  invalidate(['communications', 'activity']);
  return created;
}

// --- Email templates (brief 6E) ---

export async function createTemplate(input: CreateTemplateInput): Promise<EmailTemplate> {
  const created = await getRepository().createTemplate(input);
  invalidate(['templates', 'activity']);
  return created;
}

export async function updateTemplate(
  id: string,
  input: UpdateTemplateInput,
): Promise<EmailTemplate> {
  const updated = await getRepository().updateTemplate(id, input);
  invalidate(['templates', 'activity']);
  return updated;
}

export async function duplicateTemplate(id: string): Promise<EmailTemplate> {
  const copy = await getRepository().duplicateTemplate(id);
  invalidate(['templates', 'activity']);
  return copy;
}

/** Throws CrmError('conflict') for system templates (duplicate instead). */
export async function removeTemplate(id: string): Promise<void> {
  await getRepository().deleteTemplate(id);
  invalidate(['templates', 'activity']);
}

// --- Settings (brief 6H) ---

/** Persists the stored preference groups (General / Appearance / ...). */
export async function saveSettings(settings: CRMSettings): Promise<CRMSettings> {
  const saved = await getRepository().updateSettings(settings);
  // Review F1: a saved date format takes effect immediately, not on reload.
  setDateFormatPreference(saved.general.dateFormat);
  crmStore.set((state) => ({ ...state, settings: saved }));
  invalidate(['activity']);
  return saved;
}
