import { Module } from '@nestjs/common';
import { BalancesModule } from '../balances/balances.module.js';
import { TrackedWalletsController } from './tracked-wallets.controller.js';
import { TrackedWalletsService } from './tracked-wallets.service.js';
import { readWalletFromRpc, WALLET_READER } from './wallet-reader.js';

@Module({
  imports: [BalancesModule],
  controllers: [TrackedWalletsController],
  providers: [
    TrackedWalletsService,
    { provide: WALLET_READER, useValue: readWalletFromRpc },
  ],
})
export class TrackedWalletsModule {}
