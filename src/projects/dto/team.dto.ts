import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class InviteTeamMemberDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().replace(/^@/, '') : value,
  )
  @IsString()
  @Matches(/^[A-Za-z0-9_]{3,15}$/, { message: 'That is not a handle' })
  handle: string;

  /** What they do in the team, e.g. "Developer". */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(40)
  title?: string;
}

export class TeamInvitationAnswerDto {
  @IsBoolean()
  accept: boolean;
}
