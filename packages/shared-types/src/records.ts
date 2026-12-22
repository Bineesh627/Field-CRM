/** What the API returns for the records the web app works with. */
import type {
  ExceptionKind, ExtraWorkStatus, FieldType, LeadStatus, Priority, RequiredField, StatusCategory,
  TransitionPermission, ShiftType, LeaveType, LeaveStatus,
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
  version: number;
  createdAt: string;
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

