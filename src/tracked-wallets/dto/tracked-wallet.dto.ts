import { Transform } from 'class-transformer';
import { IsString, MaxLength } from 'class-validator';

const MAX_LABEL_LENGTH = 40;

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class TrackWalletDto {
  /** Its network family is told from the address itself. */
  @Transform(trim)
  @IsString()
  @MaxLength(64)
  address: string;

  /** The name the user gives it. Empty for none. */
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_LABEL_LENGTH)
  label: string = '';
}
