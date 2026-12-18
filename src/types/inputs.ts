import type {
  Communication,
  CommunicationChannel,
  CommunicationDirection,
  InquiryStatus,
  TemplateCategory,
} from './models';

/**
 * Create/update payloads: what forms submit. They omit generated fields
 * (ids, timestamps) so the repository can fill those in consistently.
 */

export interface CreateInquiryInput {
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
  internalNotes?: string;
  customerId?: string | null;
}

export interface UpdateInquiryInput extends Partial<CreateInquiryInput> {
  status?: InquiryStatus;
}

export interface CreateCustomerInput {
  fullName: string;
  email: string;
  phone?: string | null;
  companyName?: string | null;
  website?: string | null;
  location?: string | null;
  notes?: string;
}

export interface UpdateCustomerInput extends Partial<CreateCustomerInput> {}

export interface CreateTemplateInput {
  name: string;
  category: TemplateCategory;
  subject: string;
  body: string;
}

export interface UpdateTemplateInput extends Partial<CreateTemplateInput> {}

export interface CreateCommunicationInput {
  inquiryId: string;
  customerId?: string | null;
  channel: CommunicationChannel;
  direction: CommunicationDirection;
  recipientEmail: string;
  subject: string;
  body: string;
  templateId?: string | null;
  status?: Communication['status'];
}

/** Read-time query for the inquiry list (helpers live in lib/inquiry-query.ts). */
export interface InquiryQuery {
  search?: string;
  status?: InquiryStatus | 'all';
  projectType?: string;
  sort?: 'submittedAt' | 'updatedAt' | 'fullName' | 'status';
  order?: 'asc' | 'desc';
}

export interface CommunicationQuery {
  inquiryId?: string;
  customerId?: string;
  channel?: CommunicationChannel;
  limit?: number;
}

export interface ActivityQuery {
  limit?: number;
  inquiryId?: string;
}
