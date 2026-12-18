import { getRepository } from '../services/repository';
import { setDateFormatPreference } from '../lib/format';
import type { AuthSession } from '../services/auth';
import type {
  ActivityLog,
  Communication,
  CRMSettings,
  Customer,
  EmailTemplate,
  Inquiry,
} from '../types/models';
import type { CommunicationQuery, InquiryQuery } from '../types/inputs';
import { createStore, type Store } from './store';

/**
 * Application state: the session, settings and cached collections that
 * several views share (ARCHITECTURE.md §5). Views read via `crmStore.get()`
 * and re-render their own region on subscribe; all writes go through the
 * repository, and the Worker records the matching activity row server-side
 * (one row per mutation, actor = the signed-in Supabase user).
 *
 * `null` means "not loaded yet" so pages can show a skeleton instead of a
 * misleading zero.
 */
export interface CrmState {
  session: AuthSession | null;
  settings: CRMSettings | null;
  inquiries: Inquiry[] | null;
  customers: Customer[] | null;
  templates: EmailTemplate[] | null;
  communications: Communication[] | null;
  activity: ActivityLog[] | null;
  /** Set when a load failed; views render an error state from this. */
  lastError: string | null;
}

const initialState: CrmState = {
  session: null,
  settings: null,
  inquiries: null,
  customers: null,
  templates: null,
  communications: null,
  activity: null,
  lastError: null,
};

export const crmStore: Store<CrmState> = createStore<CrmState>(initialState);

export type CollectionName =
  | 'inquiries'
  | 'customers'
  | 'templates'
  | 'communications'
  | 'activity';

/**
 * Loads one collection into the store (or all of them with no argument).
 * Loading twice is cheap; views that need fresh data after a mutation can
 * call `invalidate()` first.
 */
export async function loadCollections(names?: CollectionName[]): Promise<void> {
  const wanted: CollectionName[] =
    names ?? ['inquiries', 'customers', 'templates', 'communications', 'activity'];
  const repo = getRepository();

  try {
    const patch: Partial<CrmState> = {};
    for (const name of wanted) {
      if (name === 'inquiries') patch.inquiries = await repo.listInquiries();
      if (name === 'customers') patch.customers = await repo.listCustomers();
      if (name === 'templates') patch.templates = await repo.listTemplates();
      if (name === 'communications') patch.communications = await repo.listCommunications();
      if (name === 'activity') patch.activity = await repo.listActivity();
    }
    if (crmStore.get().settings === null) {
      patch.settings = await repo.getSettings();
    }
    // Review F1: preferences stored in settings drive rendering - activate
    // them before any view formats a date, whether settings were just
    // fetched or already sat in the store.
    const activeSettings = patch.settings ?? crmStore.get().settings;
    if (activeSettings) setDateFormatPreference(activeSettings.general.dateFormat);
    crmStore.set((current) => ({ ...current, ...patch, lastError: null }));
  } catch (error) {
    crmStore.set((current) => ({
      ...current,
      lastError: error instanceof Error ? error.message : String(error),
    }));
  }
}

/** Drops cached collections so the next view load fetches fresh data. */
export function invalidate(names?: CollectionName[]): void {
  const wanted = names ?? (['inquiries', 'customers', 'templates', 'communications', 'activity'] as CollectionName[]);
  crmStore.set((current) => {
    const patch: Partial<CrmState> = {};
    for (const name of wanted) patch[name] = null;
    return { ...current, ...patch };
  });
}

/**
 * Single-record loaders for detail views. Pages call these instead of the
 * repository directly (pages -> state -> services), so a future adapter
 * swap stays invisible to views.
 */
export async function fetchInquiry(id: string): Promise<Inquiry | null> {
  return getRepository().getInquiry(id);
}

/** Filtered/sorted inquiry query straight from the repository (R3 order). */
export async function queryInquiries(query: InquiryQuery): Promise<Inquiry[]> {
  return getRepository().listInquiries(query);
}

export async function fetchCustomer(id: string): Promise<Customer | null> {
  return getRepository().getCustomer(id);
}

export async function fetchCommunications(
  filter: CommunicationQuery = {},
): Promise<Communication[]> {
  return getRepository().listCommunications(filter);
}

export async function fetchActivity(limit?: number): Promise<ActivityLog[]> {
  return getRepository().listActivity(limit === undefined ? {} : { limit });
}

export async function fetchSettings(): Promise<CRMSettings> {
  const repo = getRepository();
  const settings = await repo.getSettings();
  // Review F1: every settings read activates its rendering preferences.
  setDateFormatPreference(settings.general.dateFormat);
  crmStore.set((state) => ({ ...state, settings }));
  return settings;
}

/**
 * Review F1: ensures the stored rendering preferences (date format) are
 * active before a view formats its first date. For pages that render
 * detail records without loading full collections (inquiry/customer
 * detail). Failure falls back to the default format - a blocked-storage
 * situation is already explained by the app-shell banner.
 */
export async function ensureSettings(): Promise<void> {
  const existing = crmStore.get().settings;
  if (existing !== null) {
    setDateFormatPreference(existing.general.dateFormat);
    return;
  }
  try {
    await fetchSettings();
  } catch {
    /* default date format stays active */
  }
}
