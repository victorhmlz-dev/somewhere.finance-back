import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/pagination.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

// Unlike `@IsOptional`, this lets a field be left out but not sent as null.
const IsOptionalNotNull = () =>
  ValidateIf((_dto: object, value: unknown) => value !== undefined);

const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{1,28}[a-z0-9]$/;
const SLUG_MESSAGE =
  'The address must be 3 to 30 characters: letters, numbers, hyphens and underscores';

export const JOIN_POLICIES = ['open', 'approval'] as const;

export class CreateCommunityDto {
  /** Its address, /communities/<slug>. Stored in lowercase. */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsString()
  @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  slug: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  name: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(280)
  description?: string;

  /** Links to images uploaded with `?purpose=avatar` and `banner`. */
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  avatar?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  banner?: string;

  @IsOptional()
  @IsIn(JOIN_POLICIES)
  joinPolicy?: (typeof JOIN_POLICIES)[number];

  /** One of the creator's projects, for its official community. */
  @IsOptional()
  @IsUUID()
  projectId?: string;
}

/** Only the fields sent change; images can be removed with null. */
export class UpdateCommunityDto {
  @IsOptionalNotNull()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  name?: string;

  @IsOptionalNotNull()
  @Transform(trim)
  @IsString()
  @MaxLength(280)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  avatar?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  banner?: string | null;

  @IsOptionalNotNull()
  @IsIn(JOIN_POLICIES)
  joinPolicy?: (typeof JOIN_POLICIES)[number];
}

export class ListCommunitiesQueryDto {
  /** Part of the name or the address. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(50)
  q?: string;

  /** Only the communities the signed-in user is in. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => value === 'true' || value)
  @IsBoolean()
  mine?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 30;
}

export class MembersQueryDto extends PaginationQueryDto {
  /** `pending` lists the requests to join, for those who moderate. */
  @IsOptional()
  @IsIn(['active', 'pending', 'banned'])
  status: 'active' | 'pending' | 'banned' = 'active';
}

export class RequestAnswerDto {
  @IsBoolean()
  approve: boolean;
}

export class MemberRoleDto {
  @IsIn(['moderator', 'member'])
  role: 'moderator' | 'member';
}
