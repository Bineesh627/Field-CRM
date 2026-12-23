/**
 * What the AI may propose, who may decide on it and what they need to carry it out. This list is
 * the whole of what accepting can lead to: nothing here approves a quotation, changes a job's
 * status, issues an invoice, records a payment or moves stock.
 */
import type { Permission } from '@core-field/shared-types';
import type { SuggestionKind } from '@core-field/validation';
import type { Principal } from '../../kernel/auth/principal.js';

export interface KindRule {
  /** One of these lets a person see and decide. */
  review: readonly Permission[];
  /** All of these are needed to accept, because accepting does the same as doing it by hand. */
  needs: readonly Permission[];
  hours: number;
}

const DAY = 24;
export const KINDS: Record<SuggestionKind, KindRule> = {
  lead_score: { review: ['ai.review.leads'], needs: ['lead.edit'], hours: 7 * DAY },
  lead_summary: { review: ['ai.review.leads'], needs: ['lead.edit'], hours: 7 * DAY },
  follow_up: { review: ['ai.review.leads'], needs: ['lead.edit'], hours: 3 * DAY },
  service_recommendation: { review: ['ai.review.leads'], needs: ['lead.edit', 'customer.view'], hours: 14 * DAY },
  message_draft: { review: ['ai.review', 'ai.review.dispatch', 'ai.review.leads'], needs: ['message.send', 'customer.view'], hours: DAY },
  job_summary: { review: ['ai.review.dispatch'], needs: ['job.view'], hours: 7 * DAY },
  sla_risk: { review: ['ai.review.dispatch'], needs: ['job.view'], hours: 7 * DAY },
  operational_insight: { review: ['ai.review'], needs: ['report.view.operations'], hours: 14 * DAY },
};

export const mayReview = (staff: Principal, kind: SuggestionKind) => KINDS[kind].review.some((p) => staff.permissions[p]);
export const mayAccept = (staff: Principal, kind: SuggestionKind) =>
  mayReview(staff, kind) && KINDS[kind].needs.every((p) => staff.permissions[p] === 'all');
export const reviewable = (staff: Principal) => (Object.keys(KINDS) as SuggestionKind[]).filter((kind) => mayReview(staff, kind));
