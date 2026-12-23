import { EXPORT_KINDS, type ExportKind } from '@core-field/validation';
import { Choice, Day, Uuid } from '../../kernel/dto.js';

/** Whole days in the company's time zone, both included. */
export class PeriodQuery {
  @Day() from!: string;
  @Day() to!: string;
}

export class PersonalQuery extends PeriodQuery {
  /** Left out: the caller. */
  @Uuid({ optional: true }) userId?: string;
}

export class CreateExportDto {
  @Choice(EXPORT_KINDS) kind!: ExportKind;
  @Day() from!: string;
  @Day() to!: string;
}
