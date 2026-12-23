import type { PermissionScopes } from './permissions.js';
import type { LabelRole, StaffRole } from './roles.js';

export interface ApiError {
  error: {
    code: string;
    message: string;
    request_id: string;
    details?: Record<string, unknown>;
  };
}

export interface SessionResponse {
  accessToken: string;
  expiresIn: number;
}

export interface Me {
  user: { id: string; name: string; email: string };
  tenant: {
    id: string;
    slug: string;
    name: string;
    timezone: string;
    locale: string;
    currency: string;
    currencyDecimals: number;
  };
  roles: StaffRole[];
  permissions: PermissionScopes;
  roleLabels: Record<LabelRole, string>;
}

export interface UserSummary {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  active: boolean;
  invited: boolean;
  roles: StaffRole[];
}

export type RoundingMode = 'half_up' | 'half_even';
export type RoundingLevel = 'line' | 'document';
export type CurrencyDisplay = 'code' | 'symbol';

export interface TenantSettings {
  slug: string;
  name: string;
  currency: string;
  currencyDecimals: number;
  priceIncludesTax: boolean;
  roundingMode: RoundingMode;
  roundingLevel: RoundingLevel;
  cashIncrement: string;
  currencyDisplay: CurrencyDisplay;
  timezone: string;
  locale: string;
  documentDetails: string | null;
  /** How long texts of messages and AI requests are kept. */
  messageRetentionMonths: number;
  /** How long invoices of erased customers keep the buyer. Null: until the product owner has set it. */
  invoiceBuyerYears: number | null;
}

export interface TaxRate {
  id: string;
  name: string;
  ratePercent: string;
  isDefault: boolean;
  active: boolean;
  /** Empty for a rate that is a single tax. */
  components: Array<{ name: string; ratePercent: string }>;
}

export interface RoleLabel {
  role: LabelRole;
  label: string;
  isDefault: boolean;
}

export interface AuditEntry {
  id: string;
  at: string;
  actorType: 'user' | 'customer' | 'system';
  userId: string | null;
  action: string;
  entity: string;
  entityId: string | null;
  changes: unknown;
  requestId: string | null;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
