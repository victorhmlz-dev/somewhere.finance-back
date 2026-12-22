import { Transform } from 'class-transformer';
import { IsIn, IsString, MaxLength } from 'class-validator';
import { RugReason, RugReportStatus } from '../../generated/prisma/enums.js';
import { RADAR_CHAINS, type RadarChain } from '../../radar/radar-token.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class TokenDto {
  @IsIn(RADAR_CHAINS)
  chain: RadarChain;

  @Transform(trim)
  @IsString()
  @MaxLength(64)
  tokenAddress: string;
}

export class CreateRugReportDto extends TokenDto {
  @IsIn(Object.values(RugReason))
  reason: RugReason;

  /** What the reporter saw: transactions, links, what happened. */
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  details: string = '';
}

/** What moderators can decide about a reported token. */
export const RUG_DECISIONS = [
  RugReportStatus.confirmed,
  RugReportStatus.dismissed,
  RugReportStatus.false_report,
] as const;

export class RugDecisionDto extends TokenDto {
  @IsIn(RUG_DECISIONS)
  decision: (typeof RUG_DECISIONS)[number];
}
