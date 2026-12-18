import type {
  Communication,
  CommunicationChannel,
  CommunicationStatus,
} from '../types/models';

/**
 * Communication labels - honest by design (ARCHITECTURE.md §7): this CRM
 * has no sending backend, so nothing it records is ever delivered and the
 * status text says so.
 */

export const CHANNEL_LABELS: Record<CommunicationChannel, string> = {
  email: 'Email',
  note: 'Internal note',
  call: 'Call',
};

export const COMMUNICATION_STATUS_LABELS: Record<CommunicationStatus, string> = {
  draft: 'Draft — not sent',
  queued: 'Queued — not sent',
  sent: 'Recorded as sent',
  failed: 'Failed — not sent',
};

/** True only for records that represent an already-happened event. */
export function isRecordedAsSent(communication: Communication): boolean {
  return communication.status === 'sent';
}

export function communicationStatusText(communication: Communication): string {
  return COMMUNICATION_STATUS_LABELS[communication.status];
}
