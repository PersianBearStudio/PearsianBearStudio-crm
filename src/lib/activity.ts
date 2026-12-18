import type { ActivityType } from '../types/models';

/** Human labels for activity rows (dashboard feed, detail histories). */
export const ACTIVITY_LABELS: Record<ActivityType, string> = {
  inquiry_created: 'New inquiry',
  inquiry_updated: 'Inquiry updated',
  status_changed: 'Status change',
  note_added: 'Note',
  inquiry_deleted: 'Deleted',
  customer_created: 'Customer added',
  customer_updated: 'Customer updated',
  email_drafted: 'Email draft',
  template_created: 'Template added',
  template_updated: 'Template edited',
  template_deleted: 'Template removed',
  settings_updated: 'Settings',
  auth_sign_in: 'Signed in',
  auth_sign_out: 'Signed out',
};
