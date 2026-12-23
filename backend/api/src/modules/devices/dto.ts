import { PageQuery, Text, Uuid } from '../../kernel/dto.js';

export class RegisterDeviceDto {
  /** Shown to administrators, such as "Android phone". */
  @Text(100, { optional: true }) label?: string;
  @Text(40, { optional: true }) platform?: string;
}

export class DeviceQuery extends PageQuery {
  @Uuid({ optional: true }) userId?: string;
}
