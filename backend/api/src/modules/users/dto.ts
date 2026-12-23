import { LABEL_ROLES, type LabelRole, STAFF_ROLES, type StaffRole } from '@core-field/shared-types';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

const PHONE = /^\+?[0-9]{6,20}$/;

export class CreateUserDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(200)
  name!: string;

  @ApiProperty({ format: 'email' })
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined)
  @Matches(PHONE)
  phone?: string;

  @ApiProperty({ enum: STAFF_ROLES, isArray: true })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(STAFF_ROLES, { each: true })
  roles!: StaffRole[];
}

export class UpdateUserDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Matches(/\S/)
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ nullable: true })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @Matches(PHONE)
  phone?: string | null;
}

export class SetRolesDto {
  @ApiProperty({ enum: STAFF_ROLES, isArray: true })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(STAFF_ROLES, { each: true })
  roles!: StaffRole[];
}

export class SetRoleLabelDto {
  @ApiProperty({ enum: LABEL_ROLES })
  @IsIn(LABEL_ROLES)
  role!: LabelRole;

  @ApiProperty({ nullable: true, maxLength: 60, description: 'null restores the default' })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(60)
  label!: string | null;
}
