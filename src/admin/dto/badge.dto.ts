import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class BadgeDto {
  @IsBoolean()
  verified: boolean;

  /** Why: kept in the audit log. */
  @IsOptional()
  @IsString()
  @MaxLength(280)
  reason?: string;
}
