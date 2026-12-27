import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
} from 'class-validator';
import type { WalletFamily } from '../../generated/prisma/enums.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class LinkChallengeDto {
  @IsIn(['evm', 'solana'])
  family: WalletFamily;

  @Transform(trim)
  @IsString()
  @MaxLength(64)
  address: string;

  /** EVM chain the wallet is connected to. Defaults to Ethereum mainnet. */
  @IsOptional()
  @IsInt()
  @Min(1)
  chainId?: number;
}

export class LinkWalletDto {
  @IsString()
  @Length(8, 96)
  nonce: string;

  /** EVM: 0x-prefixed hex. Solana: base58. */
  @IsString()
  @MaxLength(200)
  signature: string;
}

export class UnlinkWalletDto {
  @IsIn(['evm', 'solana'])
  family: WalletFamily;

  @Transform(trim)
  @IsString()
  @MaxLength(64)
  address: string;
}
