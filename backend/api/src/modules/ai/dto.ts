import { MAX_MESSAGE_LENGTH, REQUESTABLE_KINDS, type RequestableKind, SUGGESTION_KINDS, SUGGESTION_STATUSES, type SuggestionKind, type SuggestionStatus } from '@core-field/validation';
import { Choice, Flag, PageQuery, Text, Uuid, Whole } from '../../kernel/dto.js';

export class AiSettingsDto {
  @Flag() enabled!: boolean;
  @Whole(1, 5000) dailyLimit!: number;
}

export class AiRequestDto {
  @Choice(REQUESTABLE_KINDS) kind!: RequestableKind;
  /** The lead, job or customer. Left out for insights into the whole company. */
  @Uuid({ optional: true }) targetId?: string;
  @Text(500, { optional: true }) instructions?: string;
}

export class SuggestionQuery extends PageQuery {
  @Choice(SUGGESTION_STATUSES, { optional: true }) status?: SuggestionStatus;
  @Choice(SUGGESTION_KINDS, { optional: true }) kind?: SuggestionKind;
  @Uuid({ optional: true }) targetId?: string;
}

export class RunQuery extends PageQuery {
  @Uuid({ optional: true }) targetId?: string;
}

export class AcceptDto {
  /** The message as the person wants it sent. Only for a message draft. */
  @Text(MAX_MESSAGE_LENGTH, { optional: true }) body?: string;
}

export class RejectDto {
  @Text(1000, { optional: true }) note?: string;
}
