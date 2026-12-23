/**
 * Request bodies and queries. None of them has a customer or tenant field: both come from the
 * session, and the validation pipe refuses a request that sends one.
 */
import { PORTAL_LINK_MAX_DAYS, TICKET_CATEGORIES, TICKET_STATUSES, type TicketCategory, type TicketStatus } from '@core-field/validation';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Choice, Day, field, PageQuery, Text, Uuid, Version, Whole } from '../../kernel/dto.js';

export class ExchangeDto {
  @field({}, { type: String }, IsString(), MinLength(20), MaxLength(200), Matches(/^[A-Za-z0-9_-]+$/))
  token!: string;
}

export class PortalJobQuery extends PageQuery {
  @Choice(['active', 'past'], { optional: true })
  state?: 'active' | 'past';
}

export class CustomerDecisionDto {
  @Version()
  version!: number;

  @Text(1000, { optional: true })
  note?: string;
}

export class CreateTicketDto {
  @Choice(TICKET_CATEGORIES)
  category!: TicketCategory;

  @Text(200)
  subject!: string;

  @Text(4000)
  description!: string;

  @Day({ optional: true })
  preferredOn?: string;

  @Uuid({ optional: true })
  assetId?: string;

  @Uuid({ optional: true })
  jobId?: string;
}

export class FeedbackDto {
  @Whole(1, 5)
  rating!: number;

  @Text(2000, { optional: true })
  comment?: string;
}

export class CreatePortalLinkDto {
  @Choice(['copy', 'email'])
  delivery!: 'copy' | 'email';

  @Whole(1, PORTAL_LINK_MAX_DAYS, { optional: true })
  days?: number;
}

export class TicketQuery extends PageQuery {
  @Choice(TICKET_STATUSES, { optional: true })
  status?: TicketStatus;
}

export class UpdateTicketDto {
  @Version()
  version!: number;

  @Choice(TICKET_STATUSES)
  status!: TicketStatus;

  /** Shown to the customer. */
  @Text(2000, { optional: true })
  response?: string;
}
