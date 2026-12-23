/** What the API returns for the records the web app works with. */
import type {
  ExceptionKind, ExtraWorkStatus, FieldType, LeadStatus, Priority, RequiredField, StatusCategory,
  TransitionPermission, ShiftType, LeaveType, LeaveStatus, AttachmentKind, OperationType,
  ReviewReason, ReviewStatus, ErasureRefusal, ErasureStatus,
} from '@core-field/validation';

export interface Lead {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  service: string | null;
  notes: string | null;
  source: string | null;
  status: LeadStatus;
  nextFollowUpAt: string | null;
  assignedTo: string | null;
  customerId: string | null;
  jobId: string | null;
  convertedAt: string | null;
  lostReason: string | null;
  /** 0 to 100, once somebody accepted a suggested score. */
  score: number | null;
  version: number;
  createdAt: string;
}

export interface LeadTimelineEntry {
  id: string;
  type: string;
  details: unknown;
  actorId: string | null;
  occurredAt: string;
}

export interface Customer {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  notes: string | null;
  archived: boolean;
  /** Their details have been removed for good. */
  erased: boolean;
  version: number;
  createdAt: string;
}

export interface ErasureRequest {
  id: string;
  customerId: string;
  customerName: string;
  status: ErasureStatus;
  requestedBy: string;
  requestedAt: string;
  eraseAfter: string;
  refusal: ErasureRefusal | null;
  closedBy: string | null;
  closedAt: string | null;
  erasedAt: string | null;
  completedAt: string | null;
}

/** What erasing a customer would do, and how far it is. */
export interface CustomerErasure {
  erased: boolean;
  request: ErasureRequest | null;
  hold: { reason: string; placedBy: string; placedAt: string } | null;
  openJobs: number;
  unsettledInvoices: number;
  goes: { contacts: number; locations: number; files: number; messages: number; requests: number; leads: number };
  stays: { jobs: number; quotations: number; invoices: number; payments: number; contracts: number };
  /** Other customers with the same phone or email. They are not erased with this one. */
  sameDetails: number;
}

export interface Contact {
  id: string;
  name: string;
  title: string | null;
  phone: string | null;
  email: string | null;
  isPrimary: boolean;
  archived: boolean;
  version: number;
}

export interface CustomerLocation {
  id: string;
  label: string;
  address: string;
  lat: number | null;
  lng: number | null;
  isPrimary: boolean;
  archived: boolean;
  version: number;
}

export interface CustomerDetail extends Customer {
  contacts: Contact[];
  locations: CustomerLocation[];
}

export interface Asset {
  id: string;
  customerId: string;
  /** Present only for callers who may see every customer. */
  customerName?: string;
  locationId: string | null;
  code: string;
  name: string | null;
  attributes: unknown;
  installedOn: string | null;
  archived: boolean;
  version: number;
}

export interface JobStatus {
  id: string;
  label: string;
  category: StatusCategory;
}

export interface JobAssignment {
  userId: string;
  startsAt: string;
  endsAt: string;
}

/** Where the job is. Present only for callers who may see every customer. */
export interface JobSite {
  address: string | null;
  lat: number | null;
  lng: number | null;
}

export interface Job {
  id: string;
  number: string;
  customerId: string;
  customerName?: string;
  site?: JobSite;
  locationId: string | null;
  assetId: string | null;
  contractId: string | null;
  jobTypeId: string;
  workflowId: string;
  status: JobStatus;
  formTemplateId: string | null;
  description: string | null;
  priority: Priority;
  startsAt: string | null;
  endsAt: string | null;
  /** Left out for callers without exception.view. */
  exception?: ExceptionKind | null;
  exceptionReason?: string | null;
  parentJobId: string | null;
  actualStartedAt: string | null;
  actualCompletedAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  version: number;
  createdAt: string;
  assignments: JobAssignment[];
}

export interface JobEvent {
  id: string;
  kind: string;
  data: unknown;
  actorId: string | null;
  occurredAt: string;
  at: string;
}

export interface FormField {
  key: string;
  type: FieldType;
  label: string;
  required: boolean;
  options?: string[];
}

export interface FormTemplate {
  id: string;
  name: string;
  version: number;
  fields: FormField[];
}

export interface FormResponse {
  templateId: string | null;
  templateName: string | null;
  templateVersion: number | null;
  fields: FormField[];
  answers: Record<string, unknown>;
  version: number;
  missing: string[];
}

export interface Attachment {
  id: string;
  jobId: string;
  kind: string;
  fieldKey: string | null;
  mimeType: string;
  size: number;
  state: 'pending' | 'stored';
  superseded: boolean;
  capturedAt: string;
}

export interface ExtraWork {
  id: string;
  jobId: string;
  description: string;
  amount: string;
  status: ExtraWorkStatus;
  requestedBy: string;
  decidedBy: string | null;
  /** 'staff', or 'portal' when the customer decided. */
  decidedVia: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  version: number;
}

export interface WorkflowStatus {
  id: string;
  label: string;
  category: StatusCategory;
  position: number;
  active: boolean;
}

export interface WorkflowTransition {
  fromStatusId: string;
  toStatusId: string;
  permission: TransitionPermission;
  requiresReason: boolean;
  requiredFields: RequiredField[];
}

export interface Workflow {
  id: string;
  name: string;
  version: number;
  statuses: WorkflowStatus[];
  transitions: WorkflowTransition[];
}

export interface JobType {
  id: string;
  name: string;
  workflowId: string;
  formTemplateId: string | null;
  defaultMinutes: number;
  active: boolean;
  version: number;
}

/** A section is present only when the caller may see all of the records it counts. */
export interface DashboardSummary {
  jobs?: {
    today: number;
    open: number;
    unassigned: number;
    overdue: number;
    completedThisWeek: number;
    exceptions?: number;
    byCategory: Partial<Record<StatusCategory, number>>;
  };
  leads?: { followUpsDue: number; byStatus: Partial<Record<LeadStatus, number>> };
  customers?: { active: number };
  assets?: { active: number };
}

export interface Shift {
  id: string;
  userId: string;
  startsAt: string;
  endsAt: string;
  type: ShiftType;
  cancelled: boolean;
  version: number;
}

export interface Leave {
  id: string;
  userId: string;
  startsAt: string;
  endsAt: string;
  type: LeaveType;
  status: LeaveStatus;
  note: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  version: number;
}

export interface Attendance {
  id: string;
  userId: string;
  checkInAt: string;
  checkOutAt: string | null;
  source: 'mobile' | 'web' | 'admin';
  version: number;
}

/** Who can be booked when. Approved leave carries no type: schedulers do not need the reason. */
export interface Availability {
  shifts: Shift[];
  leave: Array<{ userId: string; startsAt: string; endsAt: string }>;
}


/** What the customer agreed to when signing. The phone sends back what the server gave it. */
export interface JobScope {
  description: string | null;
  assetId: string | null;
  jobTypeId: string;
  /** Approved extra work only: a request nobody approved changes no price. */
  extraWork: Array<{ id: string; amount: string }>;
}

export interface Reading {
  id: string;
  jobId: string;
  assetId: string | null;
  name: string;
  value: number;
  unit: string | null;
  recordedBy: string;
  capturedAt: string;
}

export interface Survey {
  jobId: string;
  rating: number;
  comment: string | null;
  recordedBy: string;
  capturedAt: string;
}

export interface Device {
  id: string;
  userId: string;
  userName: string;
  label: string | null;
  platform: string | null;
  registeredAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

/** One assigned job with the least a phone needs to carry it out without a connection. */
export interface SyncJob {
  id: string;
  number: string;
  version: number;
  status: JobStatus;
  workflowId: string;
  typeName: string;
  formTemplateId: string | null;
  description: string | null;
  priority: Priority;
  startsAt: string | null;
  endsAt: string | null;
  exception: ExceptionKind | null;
  completedAt: string | null;
  scope: JobScope;
  /** Null once the job has ended: the worker no longer needs them. */
  customer: { name: string; phone: string | null } | null;
  contact: { name: string; phone: string | null } | null;
  site: { label: string | null; address: string | null; lat: number | null; lng: number | null } | null;
  asset: { id: string; code: string; name: string | null; attributes: unknown; installedOn: string | null } | null;
  answers: Record<string, unknown>;
  answersVersion: number;
  attachments: Array<{ id: string; kind: AttachmentKind; fieldKey: string | null; sha256: string; state: 'pending' | 'stored'; capturedAt: string }>;
  extraWork: Array<{ id: string; description: string; amount: string; status: ExtraWorkStatus }>;
  readings: Reading[];
  /** Parts this person recorded here. `held` ones wait for the storekeeper. */
  partsUsed: Array<{ id: string; sku: string; name: string; unit: string; qty: string; held: boolean }>;
  surveyed: boolean;
}

/** What the person carries. Items they have none of are listed too, because the books can be wrong. */
export interface SyncVan {
  locationId: string;
  name: string;
  items: Array<{ id: string; sku: string; name: string; unit: string; onHand: string }>;
}

export interface SyncSnapshot {
  serverTime: string;
  /** How long the phone may work, and keep this data, without reaching the server. */
  offlineWindowDays: number;
  jobs: SyncJob[];
  /** More work was assigned than fits; the earliest jobs are here. */
  truncated: boolean;
  workflows: Workflow[];
  forms: FormTemplate[];
  /** Null for somebody who has no van or may not use stock. */
  van: SyncVan | null;
  /** The caller's own held work: still waiting, or decided lately. */
  reviews: Array<{
    id: string; jobId: string; jobNumber: string; reason: ReviewReason; status: ReviewStatus;
    note: string | null; createdAt: string;
  }>;
}

/** One captured action, kept as the worker made it. */
export interface HeldOperation {
  id: string;
  type: OperationType;
  capturedAt: string;
  payload: Record<string, unknown>;
}

export interface HeldFile {
  id: string;
  kind: AttachmentKind;
  fieldKey: string | null;
  mimeType: string;
  size: number;
  sha256: string;
  signerName: string | null;
  capturedAt: string;
  stored: boolean;
}

export interface SyncReview {
  id: string;
  jobId: string;
  jobNumber: string;
  submittedBy: string;
  submittedByName: string;
  reason: ReviewReason;
  status: ReviewStatus;
  /** False while files are still on their way from the phone. */
  complete: boolean;
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  version: number;
  createdAt: string;
}

export interface SyncReviewDetail extends SyncReview {
  operations: HeldOperation[];
  files: HeldFile[];
  outcome: Array<{ id: string; type: OperationType; applied: boolean; reason?: string }> | null;
}
