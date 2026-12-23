import { Text } from '../../kernel/dto.js';

export class PlaceHoldDto {
  /** Why, such as a dispute. Goes with the rest when the customer is erased, and is not in the audit log. */
  @Text(500) reason!: string;
}
