/** Builders for quotations, invoices, stock and contracts, all through the public API. */
import { randomUUID } from 'node:crypto';
import type { ContractDetail, InvoiceDetail, Item, PurchaseOrderDetail, QuotationDetail, StockLocation, TaxApproval, TaxRate } from '@core-field/shared-types';
import { fieldHelpers } from './field.js';
import type { TestApp, TestTenant } from './harness.js';

export interface LineInput {
  description?: string;
  itemId?: string;
  quantity?: string;
  unitPrice?: string;
  discountAmount?: string;
  taxRateId?: string | null;
}

/** A calendar day in Dubai, where the test companies are, so many days from today. */
export const day = (offset: number) =>
  new Date(Date.now() + 4 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);

export function commercialHelpers(t: TestApp, tenant: TestTenant, token = tenant.adminToken) {
  const f = fieldHelpers(t, tenant, token);
  const line = (l: LineInput = {}) => ({ description: 'Service', quantity: '1', unitPrice: '100', taxRateId: null, ...l });

  const post = <T>(path: string, body: object = {}, status = 200) => f.ok<T>(f.keyed('post', path, body), status);

  return {
    ...f,
    line,
    post,
    /** A new rate, approved with everything else as it then is. The lock has tests of its own. */
    async taxRate(name: string, ratePercent: string, components?: Array<{ name: string; ratePercent: string }>) {
      const rate = await f.ok<TaxRate>(f.api().create('/api/v1/tax-rates').send({ name, ratePercent, ...(components ? { components } : {}) }), 201);
      await this.approveTax();
      return rate;
    },
    async approveTax() {
      const { configurationId } = await f.ok<TaxApproval>(f.api().get('/api/v1/tax-approval'));
      return post<TaxApproval>('/api/v1/tax-approval', { accountantName: 'Test Accountant', country: 'AE', approvedOn: day(0), configurationId }, 201);
    },
    item: (body: object = {}) =>
      post<Item>('/api/v1/items', { sku: `SKU-${randomUUID().slice(0, 8)}`, name: 'Filter', ...body }, 201),
    store: (name = `Store ${randomUUID().slice(0, 6)}`) =>
      post<StockLocation>('/api/v1/stock-locations', { kind: 'head_office', name }, 201),
    van: (userId: string, name = `Van ${randomUUID().slice(0, 6)}`) =>
      post<StockLocation>('/api/v1/stock-locations', { kind: 'van', name, userId }, 201),
    adjust: (itemId: string, locationId: string, qty: string, direction: 'in' | 'out' = 'in') =>
      post<{ movementId: string }>('/api/v1/stock/adjust', { itemId, locationId, qty, direction, note: 'Counted' }, 201),
    level: async (itemId: string, locationId: string) => {
      const page = await f.ok<{ items: Array<{ onHand: string; reserved: string; available: string }> }>(
        f.api().get(`/api/v1/stock/levels?itemId=${itemId}&locationId=${locationId}`));
      return page.items[0] ?? { onHand: '0.000', reserved: '0.000', available: '0.000' };
    },
    order: (lines: Array<{ itemId: string; qty: string; unitCost: string }>) =>
      post<PurchaseOrderDetail>('/api/v1/purchase-orders', { supplier: 'Supplier', lines }, 201),
    contract: (customerId: string, body: object = {}) =>
      post<ContractDetail>('/api/v1/contracts', {
        customerId, name: 'Yearly service', startsOn: day(-1), endsOn: day(364), visitsTotal: 2, ...body,
      }, 201),
    getContract: (id: string) => f.ok<ContractDetail>(f.api().get(`/api/v1/contracts/${id}`)),
    quotation: (customerId: string, lines: LineInput[] = [{}], body: object = {}) =>
      post<QuotationDetail>('/api/v1/quotations', { customerId, validUntil: day(30), lines: lines.map(line), ...body }, 201),
    getInvoice: (id: string) => f.ok<InvoiceDetail>(f.api().get(`/api/v1/invoices/${id}`)),
    draft: (customerId: string, lines: LineInput[] = [{}], body: object = {}) =>
      post<InvoiceDetail>('/api/v1/invoices', { customerId, dueOn: day(14), lines: lines.map(line), ...body }, 201),
    issue: (invoice: { id: string; version: number }) =>
      post<InvoiceDetail>(`/api/v1/invoices/${invoice.id}/issue`, { version: invoice.version }),
    pay: (id: string, amount: string, key?: string) =>
      f.keyed('post', `/api/v1/invoices/${id}/payments`, { amount, method: 'cash' }, key),
    /** An issued invoice in one step. */
    async invoice(customerId: string, lines: LineInput[] = [{}], body: object = {}) {
      return this.issue(await this.draft(customerId, lines, body));
    },
  };
}
