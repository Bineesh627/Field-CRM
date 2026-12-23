import { SORT_ORDERS, type SortOrder } from '@core-field/validation';
import { Choice, PageQuery } from './dto.js';

/** A page request whose order the caller may choose from a fixed list of keys. */
export function SortedQuery<const K extends string>(keys: readonly K[]) {
  class Sorted extends PageQuery {
    @Choice(keys, { optional: true }) sort?: K;
    @Choice(SORT_ORDERS, { optional: true }) order?: SortOrder;
  }
  return Sorted;
}
