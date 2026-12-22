import { Transform } from 'class-transformer';
import { IsIn, IsString, MaxLength } from 'class-validator';
import { RADAR_CHAINS, type RadarChain } from '../../radar/radar-token.js';

export class ClaimProjectDto {
  @IsIn(RADAR_CHAINS)
  chain: RadarChain;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(64)
  tokenAddress: string;
}
