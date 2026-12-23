/** Every endpoint the screens use. Screens call these; they never build a request themselves. */
import type {
  Asset, Attachment, Attendance, AuditEntry, Availability, BusinessCalendar, Contract, ContractDetail, Leave, Customer, CustomerDetail,
  DashboardSummary, Device, ExportJob, ExtraWork, FinanceReport, FormResponse, FormTemplate, Invoice, InvoiceDetail, Item, Job, JobEvent,
  JobFeedback, JobSla, JobType, Lead, LeadTimelineEntry, OperationsReport, Page, PortalLink, PurchaseOrder, PurchaseOrderDetail, Quotation,
  QuotationDetail, Reading, RoleLabel, SalesReport, ServiceRequest, SlaPolicy, StockLevel, StockLocation, StockMovement, StockReport,
  StockReservation, StockUseHold, Survey, SyncReview, SyncReviewDetail, TaxApproval, TaxRate, TechnicianMetrics, TenantSettings, UserSummary, Workflow,
  AiRun, AiSettings, Conversation, CustomerErasure, ErasureRequest, Message, MessageTemplate, Suggestion, WebhookEvent, WhatsAppConsents, WhatsAppSetup,
} from '@core-field/shared-types';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api, apiBlob } from './client.js';
import { type Params, useAll, useGet, useLive, useWrite, withParams } from './hooks.js';

const V1 = '/api/v1';
const at = (path: string, id: string | null) => (id ? `${V1}/${path}/${id}` : null);

export const useDashboard = () => useGet<DashboardSummary>('dashboard', `${V1}/dashboard`);

export const useLeads = (params: Params) => useGet<Page<Lead>>('leads', withParams(`${V1}/leads`, params));
export const useLead = (id: string | null) => useGet<Lead>('leads', at('leads', id));
export const useLeadActivities = (id: string) =>
  useAll<LeadTimelineEntry>('leads', `${V1}/leads/${id}/activities`);

export const useCustomers = (params: Params, enabled = true) =>
  useGet<Page<Customer>>('customers', enabled ? withParams(`${V1}/customers`, params) : null);
export const useCustomer = (id: string | null) => useGet<CustomerDetail>('customers', at('customers', id));

export const useErasure = (customerId: string) => useGet<CustomerErasure>('erasure', `${V1}/customers/${customerId}/erasure`);
export const useErasures = () => useGet<Page<ErasureRequest>>('erasure', withParams(`${V1}/erasures`, { limit: 100 }));

export const useAssets = (params: Params, enabled = true) =>
  useGet<Page<Asset>>('assets', enabled ? withParams(`${V1}/assets`, params) : null);
export const useAsset = (id: string | null) => useGet<Asset>('assets', at('assets', id));

export const useJobs = (params: Params, enabled = true) =>
  useGet<Page<Job>>('jobs', enabled ? withParams(`${V1}/jobs`, params) : null);
export const useJob = (id: string | null) => useGet<Job>('jobs', at('jobs', id));
/** Every job matching the filter, for the board, calendar and map. */
export const useJobRange = (params: Params, enabled = true) =>
  useAll<Job>('jobs', enabled ? `${V1}/jobs` : null, params);
export const useJobEvents = (id: string) => useAll<JobEvent>('jobs', `${V1}/jobs/${id}/events`);
export const useFormResponse = (id: string | null) =>
  useGet<FormResponse>('jobs', id ? `${V1}/jobs/${id}/form-response` : null);
export const useAttachments = (id: string | null) =>
  useGet<Attachment[]>('jobs', id ? `${V1}/jobs/${id}/attachments` : null);
export const useExtraWork = (id: string | null) =>
  useGet<ExtraWork[]>('jobs', id ? `${V1}/jobs/${id}/extra-work` : null);
export const useReadings = (id: string) => useGet<Reading[]>('jobs', `${V1}/jobs/${id}/readings`);
export const useSurvey = (id: string) => useGet<{ survey: Survey | null }>('jobs', `${V1}/jobs/${id}/survey`);
export const downloadAttachment = (id: string) => apiBlob(`${V1}/attachments/${id}/content`);

export const useWorkflows = () => useGet<Workflow[]>('workflows', `${V1}/workflows`);
export const useJobTypes = () => useGet<JobType[]>('job-types', `${V1}/job-types`);
export const useForms = () => useGet<FormTemplate[]>('forms', `${V1}/form-templates`);
export const useForm = (id: string | null) => useGet<FormTemplate>('forms', at('form-templates', id));
export const useIndustryTemplates = () =>
  useGet<Array<{ key: string; name: string }>>('industry-templates', `${V1}/industry-templates`);

export const useAvailability = (params: Params, enabled = true) =>
  useGet<Availability>('availability', enabled ? withParams(`${V1}/availability`, params) : null);
export const useLeave = (params: Params) => useGet<Page<Leave>>('leave', withParams(`${V1}/leave`, params));
export const useAttendance = (params: Params) =>
  useGet<Page<Attendance>>('attendance', withParams(`${V1}/attendance`, params));

export const useDevices = (params: Params) => useGet<Page<Device>>('devices', withParams(`${V1}/devices`, params));
/** Work held for a decision (`sync.review`). */
export const useReviews = (params: Params) => useGet<Page<SyncReview>>('reviews', withParams(`${V1}/sync/reviews`, params));
export const useReview = (id: string) => useGet<SyncReviewDetail>('reviews', at('sync/reviews', id));
export const downloadHeldFile = (id: string, fileId: string) => apiBlob(`${V1}/sync/reviews/${id}/files/${fileId}`);

/** Customer portal: links a customer signs in with, their requests and their ratings. */
export const usePortalLinks = (customerId: string, enabled: boolean) =>
  useGet<PortalLink[]>('portal-links', enabled ? `${V1}/customers/${customerId}/portal-links` : null);
export const useServiceRequests = (params: Params) =>
  useGet<Page<ServiceRequest>>('service-requests', withParams(`${V1}/service-requests`, params));
export const useJobFeedback = (jobId: string, enabled: boolean) =>
  useGet<{ feedback: JobFeedback | null }>('job-feedback', enabled ? `${V1}/jobs/${jobId}/feedback` : null);

/** Commercial records. */
export const useQuotations = (params: Params, enabled = true) =>
  useGet<Page<Quotation>>('quotations', enabled ? withParams(`${V1}/quotations`, params) : null);
export const useQuotation = (id: string) => useGet<QuotationDetail>('quotations', at('quotations', id));
export const useInvoices = (params: Params, enabled = true) =>
  useGet<Page<Invoice>>('invoices', enabled ? withParams(`${V1}/invoices`, params) : null);
export const useInvoice = (id: string) => useGet<InvoiceDetail>('invoices', at('invoices', id));
export const useReminderRules = () => useGet<{ offsetDays: number[] }>('reminder-rules', `${V1}/payment-reminder-rules`);
export const useContracts = (params: Params, enabled = true) =>
  useGet<Page<Contract>>('contracts', enabled ? withParams(`${V1}/contracts`, params) : null);
export const useContract = (id: string) => useGet<ContractDetail>('contracts', at('contracts', id));

export const useItems = (params: Params, enabled = true) => useGet<Page<Item>>('items', enabled ? withParams(`${V1}/items`, params) : null);
export const useStockLocations = () => useGet<StockLocation[]>('stock', `${V1}/stock-locations`);
export const useStockLevels = (params: Params) => useGet<Page<StockLevel>>('stock', withParams(`${V1}/stock/levels`, params));
export const useStockMovements = (params: Params) => useGet<Page<StockMovement>>('stock', withParams(`${V1}/stock/movements`, params));
export const useReservations = (params: Params, enabled = true) =>
  useGet<Page<StockReservation>>('stock', enabled ? withParams(`${V1}/stock/reservations`, params) : null);
export const useStockHolds = (params: Params) => useGet<Page<StockUseHold>>('stock', withParams(`${V1}/stock/holds`, params));
export const useOrders = (params: Params) => useGet<Page<PurchaseOrder>>('orders', withParams(`${V1}/purchase-orders`, params));
export const useOrder = (id: string) => useGet<PurchaseOrderDetail>('orders', at('purchase-orders', id));

/** Under "jobs" as well, because every change to a job can stop or start its clock. */
export const useJobSla = (jobId: string) => useGet<{ sla: JobSla | null }>('jobs', at('sla/jobs', jobId));
export const useSlaJobs = (params: Params) => useGet<Page<JobSla>>('jobs', withParams(`${V1}/sla/jobs`, params));
export const useSlaPolicies = () => useGet<SlaPolicy[]>('sla', `${V1}/sla/policies`);
export const useSlaCalendar = () => useGet<BusinessCalendar>('sla', `${V1}/sla/calendar`);

/** Messages arrive without anybody pressing a key, so these look again by themselves. */
export const useConversations = (params: Params) => useLive<Page<Conversation>>('messages', withParams(`${V1}/conversations`, params));
export const useConversation = (id: string) => useLive<Conversation>('messages', `${V1}/conversations/${id}`);
export const useMessages = (params: Params) => useLive<Page<Message>>('messages', withParams(`${V1}/messages`, { limit: 100, ...params }));
export type Recipient = { contactId: string } | { customerId: string };
/** Under "messages": a STOP arrives like any other message. */
export const useConsents = (who: Recipient, limit = 1) => useLive<WhatsAppConsents>('messages', withParams(`${V1}/whatsapp/consents`, { ...who, limit }));
export const useTemplates = () => useGet<MessageTemplate[]>('whatsapp', `${V1}/whatsapp/templates`);
export const useWhatsApp = () => useGet<WhatsAppSetup>('whatsapp', `${V1}/whatsapp/channels`);
export const useDeadEvents = () => useGet<Page<WebhookEvent>>('whatsapp', `${V1}/whatsapp/events`);
export const useAiSettings = () => useGet<AiSettings>('ai', `${V1}/ai/settings`);
export const useAiRuns = (targetId: string) => useLive<Page<AiRun>>('ai', withParams(`${V1}/ai/requests`, { targetId, limit: 20 }));
export const useSuggestions = (params: Params, enabled = true) =>
  useLive<Page<Suggestion>>('ai', enabled ? withParams(`${V1}/ai/suggestions`, params) : null);

/** Every write marks these as out of date, because any of them may have changed a figure. */
const report = <T>(name: string) => (period: Params) => useGet<T>('reports', withParams(`${V1}/reports/${name}`, period));
export const useOperationsReport = report<OperationsReport>('operations');
export const usePersonalReport = report<TechnicianMetrics>('personal');
export const useSalesReport = report<SalesReport>('sales');
export const useFinanceReport = report<FinanceReport>('finance');
export const useStockReport = report<StockReport>('stock');
/** Looks again while a file is still being written. */
export const useExports = (params: Params) => {
  const path = withParams(`${V1}/exports`, params);
  return useQuery({
    queryKey: ['exports', path],
    queryFn: () => api<Page<ExportJob>>('GET', path),
    refetchInterval: (query) => (query.state.data?.items.some((e) => e.status === 'queued') ? 3000 : false),
  });
};
export const downloadExport = (id: string) => apiBlob(`${V1}/exports/${id}/file`);

export const useUsers = (enabled: boolean) => useGet<UserSummary[]>('users', enabled ? `${V1}/users` : null);
export const useRoleLabels = (enabled: boolean) =>
  useGet<RoleLabel[]>('role-labels', enabled ? `${V1}/role-labels` : null);
export const useSettings = () => useGet<TenantSettings>('settings', `${V1}/settings`);
export const useTaxRates = () => useGet<TaxRate[]>('tax-rates', `${V1}/tax-rates`);
export const useTaxApproval = () => useGet<TaxApproval>('tax-approval', `${V1}/tax-approval`);
export const useActiveTaxRates = () => useGet<TaxRate[]>('tax-rates', `${V1}/tax-rates/active`);

export function useAuditLog(filter: Params) {
  return useInfiniteQuery({
    queryKey: ['audit', filter],
    queryFn: ({ pageParam }) =>
      api<Page<AuditEntry>>('GET', withParams(`${V1}/audit-log`, { ...filter, limit: 25, cursor: pageParam })),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** Account actions before anyone is signed in. */
export const publicApi = {
  signup: (body: unknown) => api('POST', `${V1}/signup`, { body }),
  verifySignup: (token: string) => api<{ loginUrl: string }>('POST', `${V1}/signup/verify`, { body: { token } }),
  forgotPassword: (email: string) => api('POST', `${V1}/auth/password/forgot`, { body: { email } }),
  setPassword: (purpose: 'password/reset' | 'invitation/accept', token: string, password: string) =>
    api('POST', `${V1}/auth/${purpose}`, { body: { token, password } }),
};

const post = (path: string, body?: unknown) => ({ method: 'POST' as const, path: `${V1}/${path}`, body });
const patch = (path: string, body: unknown) => ({ method: 'PATCH' as const, path: `${V1}/${path}`, body });
const put = (path: string, body: unknown) => ({ method: 'PUT' as const, path: `${V1}/${path}`, body });

/** The commands, as data for useWrite. */
export const commands = {
  createLead: (body: unknown) => post('leads', body),
  updateLead: (id: string, body: unknown) => patch(`leads/${id}`, body),
  assignLead: (id: string, version: number, userId: string | null) => put(`leads/${id}/assignee`, { version, userId }),
  followUpLead: (id: string, version: number, at_: string | null) => put(`leads/${id}/follow-up`, { version, at: at_ }),
  logLeadActivity: (id: string, body: unknown) => post(`leads/${id}/activities`, body),
  convertLead: (id: string, body: unknown) => post(`leads/${id}/convert`, body),

  createCustomer: (body: unknown) => post('customers', body),
  updateCustomer: (id: string, body: unknown) => patch(`customers/${id}`, body),
  archiveCustomer: (id: string, version: number, archived: boolean) =>
    post(`customers/${id}/${archived ? 'archive' : 'restore'}`, { version }),
  addContact: (id: string, body: unknown) => post(`customers/${id}/contacts`, body),
  updateContact: (id: string, contactId: string, body: unknown) => patch(`customers/${id}/contacts/${contactId}`, body),
  addLocation: (id: string, body: unknown) => post(`customers/${id}/locations`, body),
  updateLocation: (id: string, locationId: string, body: unknown) =>
    patch(`customers/${id}/locations/${locationId}`, body),

  createAsset: (body: unknown) => post('assets', body),
  updateAsset: (id: string, body: unknown) => patch(`assets/${id}`, body),
  archiveAsset: (id: string, version: number, archived: boolean) =>
    post(`assets/${id}/${archived ? 'archive' : 'restore'}`, { version }),

  createShift: (body: unknown) => post('shifts', body),
  updateShift: (id: string, body: unknown) => patch(`shifts/${id}`, body),
  requestLeave: (body: unknown) => post('leave', body),
  decideLeave: (id: string, decision: 'approve' | 'reject' | 'cancel', version: number) =>
    post(`leave/${id}/${decision}`, { version }),
  checkInOut: (action: 'check-in' | 'check-out') => post(`attendance/${action}`, {}),
  correctAttendance: (id: string, body: unknown) => patch(`attendance/${id}`, body),

  createJob: (body: unknown) => post('jobs', body),
  updateJob: (id: string, body: unknown) => patch(`jobs/${id}`, body),
  transitionJob: (id: string, body: unknown) => post(`jobs/${id}/transitions`, body),
  reopenJob: (id: string, body: unknown) => post(`jobs/${id}/reopen`, body),
  assignJob: (id: string, body: unknown) => post(`jobs/${id}/assign`, body),
  unassignJob: (id: string, version: number, userId: string) => post(`jobs/${id}/unassign`, { version, userId }),
  raiseException: (id: string, body: unknown) => post(`jobs/${id}/exceptions`, body),
  resolveException: (id: string, body: unknown) => post(`jobs/${id}/exceptions/resolve`, body),
  saveFormResponse: (id: string, body: unknown) => put(`jobs/${id}/form-response`, body),
  requestExtraWork: (id: string, body: unknown) => post(`jobs/${id}/extra-work`, body),
  decideExtraWork: (id: string, decision: 'approve' | 'reject', body: unknown) =>
    post(`extra-work/${id}/${decision}`, body),

  issuePortalLink: (customerId: string, body: unknown) => post(`customers/${customerId}/portal-links`, body),
  revokePortalLink: (id: string) => post(`portal-links/${id}/revoke`),
  updateServiceRequest: (id: string, body: unknown) => patch(`service-requests/${id}`, body),

  revokeDevice: (id: string) => post(`devices/${id}/revoke`),
  resolveReview: (id: string, body: unknown) => post(`sync/reviews/${id}/resolve`, body),

  createWorkflow: (body: unknown) => post('workflows', body),
  updateWorkflow: (id: string, body: unknown) => put(`workflows/${id}`, body),
  createJobType: (body: unknown) => post('job-types', body),
  updateJobType: (id: string, body: unknown) => patch(`job-types/${id}`, body),
  createForm: (body: unknown) => post('form-templates', body),
  newFormVersion: (id: string, body: unknown) => post(`form-templates/${id}/versions`, body),
  applyTemplate: (template: string) => post('industry-templates/apply', { template }),

  inviteUser: (body: unknown) => post('users', body),
  updateUser: (id: string, body: unknown) => patch(`users/${id}`, body),
  setUserRoles: (id: string, roles: string[]) => put(`users/${id}/roles`, { roles }),
  setUserActive: (id: string, active: boolean) => post(`users/${id}/${active ? 'activate' : 'deactivate'}`),
  setRoleLabel: (role: string, label: string | null) => put('role-labels', { role, label }),
  updateSettings: (body: unknown) => patch('settings', body),
  createTaxRate: (body: unknown) => post('tax-rates', body),
  updateTaxRate: (id: string, body: unknown) => patch(`tax-rates/${id}`, body),
  requestErasure: (customerId: string) => post(`customers/${customerId}/erasure`, {}),
  cancelErasure: (customerId: string) => post(`customers/${customerId}/erasure/cancel`, {}),
  placeHold: (customerId: string, reason: string) => post(`customers/${customerId}/hold`, { reason }),
  liftHold: (customerId: string) => post(`customers/${customerId}/hold/lift`, {}),
  approveTax: (body: unknown) => post('tax-approval', body),
  withdrawTaxApproval: (body: unknown) => post('tax-approval/withdraw', body),
  setReminderRules: (offsetDays: number[]) => put('payment-reminder-rules', { offsetDays }),

  createDocument: (kind: 'quotation' | 'invoice', body: unknown) => post(`${kind}s`, body),
  updateDocument: (kind: 'quotation' | 'invoice', id: string, body: unknown) => patch(`${kind}s/${id}`, body),
  quotationStep: (id: string, step: 'send' | 'revise' | 'approve' | 'reject', body: unknown) => post(`quotations/${id}/${step}`, body),
  invoiceStep: (id: string, step: 'issue' | 'discard' | 'void', body: unknown) => post(`invoices/${id}/${step}`, body),
  recordPayment: (id: string, body: unknown) => post(`invoices/${id}/payments`, body),
  refundPayment: (id: string, body: unknown) => post(`invoices/${id}/refunds`, body),
  creditInvoice: (id: string, body: unknown) => post(`invoices/${id}/credit-notes`, body),
  remindInvoice: (id: string) => post(`invoices/${id}/reminders`),

  createContract: (body: unknown) => post('contracts', body),
  updateContract: (id: string, body: unknown) => patch(`contracts/${id}`, body),
  cancelContract: (id: string, body: unknown) => post(`contracts/${id}/cancel`, body),

  createItem: (body: unknown) => post('items', body),
  updateItem: (id: string, body: unknown) => patch(`items/${id}`, body),
  archiveItem: (id: string, version: number, archived: boolean) => post(`items/${id}/${archived ? 'archive' : 'restore'}`, { version }),
  createPlace: (body: unknown) => post('stock-locations', body),
  updatePlace: (id: string, body: unknown) => patch(`stock-locations/${id}`, body),
  moveStock: (kind: 'issue' | 'return' | 'use' | 'adjust', body: unknown) => post(`stock/${kind}`, body),
  reserveStock: (body: unknown) => post('stock/reservations', body),
  releaseReservation: (id: string) => post(`stock/reservations/${id}/release`),
  resolveHold: (id: string, body: unknown) => post(`stock/holds/${id}/resolve`, body),
  createOrder: (body: unknown) => post('purchase-orders', body),
  cancelOrder: (id: string, version: number) => post(`purchase-orders/${id}/cancel`, { version }),
  receiveGoods: (id: string, body: unknown) => post(`purchase-orders/${id}/receipts`, body),

  createSlaPolicy: (body: unknown) => post('sla/policies', body),
  updateSlaPolicy: (id: string, body: unknown) => patch(`sla/policies/${id}`, body),
  setSlaCalendar: (body: unknown) => put('sla/calendar', body),
  requestExport: (body: unknown) => post('exports', body),

  sendMessage: (body: unknown) => post('messages', body),
  recordConsent: (body: unknown) => post('whatsapp/consents', body),
  retryMessage: (id: string) => post(`messages/${id}/retry`, {}),
  linkConversation: (id: string, customerId: string | null) => put(`conversations/${id}/customer`, { customerId }),
  finishConversation: (id: string) => post(`conversations/${id}/done`, {}),
  addChannel: (body: unknown) => post('whatsapp/channels', body),
  updateChannel: (id: string, body: unknown) => patch(`whatsapp/channels/${id}`, body),
  verifyChannel: (id: string, version: number) => post(`whatsapp/channels/${id}/verify`, { version }),
  disableChannel: (id: string, version: number) => post(`whatsapp/channels/${id}/disable`, { version }),
  syncTemplates: (id: string) => post(`whatsapp/channels/${id}/templates/sync`, {}),
  retryEvent: (id: string) => post(`whatsapp/events/${id}/retry`, {}),

  setAi: (body: unknown) => put('ai/settings', body),
  askAi: (body: unknown) => post('ai/requests', body),
  decideSuggestion: (id: string, decision: 'accept' | 'reject', body: unknown) => post(`ai/suggestions/${id}/${decision}`, body),
};

export { useWrite };
