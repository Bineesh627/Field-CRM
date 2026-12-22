import { ApiProperty } from '@nestjs/swagger';
import { MAX_MESSAGE_LENGTH, PROVIDER_ID_PATTERN } from '@core-field/validation';
import { ArrayMaxSize, IsArray, IsString, Matches, MaxLength } from 'class-validator';
import { field, type Field, Flag, PageQuery, QueryFlag, Text, Uuid, Version, Whole } from '../../kernel/dto.js';

const ProviderId = () => field({}, { type: String, example: '104512345678901' }, IsString(), Matches(PROVIDER_ID_PATTERN));
const Token = (options: Field = {}) =>
  field(options, { type: String, writeOnly: true }, IsString(), Matches(/^[\x21-\x7e]{20,1000}$/));

export class CreateChannelDto {
  @ProviderId() numberId!: string;
  @ProviderId() businessAccountId!: string;
  @Token() accessToken!: string;
}

export class UpdateChannelDto {
  @Version() version!: number;
  @Token({ optional: true }) accessToken?: string;
  @Flag({ optional: true }) botEnabled?: boolean;
  @Whole(1, 600, { optional: true }) messagesPerMinute?: number;
}

export class ConversationQuery extends PageQuery {
  @QueryFlag() waiting?: boolean;
  @Text(200, { optional: true }) q?: string;
}

export class MessageQuery extends PageQuery {
  @Uuid({ optional: true }) contactId?: string;
  @Uuid({ optional: true }) customerId?: string;
}

export class SendMessageDto {
  @Uuid({ optional: true }) contactId?: string;
  /** Starts a conversation with a customer who has not written yet. */
  @Uuid({ optional: true }) customerId?: string;
  @Text(MAX_MESSAGE_LENGTH, { optional: true }) text?: string;
  @Uuid({ optional: true }) templateId?: string;

  @ApiProperty({ type: [String], required: false })
  @field({ optional: true }, { type: [String] }, IsArray(), ArrayMaxSize(20), IsString({ each: true }), Matches(/\S/, { each: true }), MaxLength(500, { each: true }))
  parameters?: string[];
}

export class LinkContactDto {
  @Uuid({ nullable: true }) customerId!: string | null;
}
