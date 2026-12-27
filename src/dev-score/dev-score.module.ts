import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { geckoTerminalMarket, MARKET_SOURCE } from '../radar/market-source.js';
import { publicSafety, SAFETY_SOURCE } from '../radar/safety-source.js';
import { RugReportsModule } from '../rug-reports/rug-reports.module.js';
import {
  CREATION_SOURCE,
  etherscanCreations,
  noCreations,
} from './creation-source.js';
import { HistoryBackfillService } from './history-backfill.service.js';
import { LaunchHistoryService } from './launch-history.service.js';

/**
 * The history of launches and the Dev Score. It also provides the public
 * market and safety sources, shared with the Radar and the projects.
 */
@Module({
  imports: [RugReportsModule],
  providers: [
    LaunchHistoryService,
    HistoryBackfillService,
    {
      provide: CREATION_SOURCE,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const key = config.get('ETHERSCAN_API_KEY', { infer: true });
        return key
          ? etherscanCreations(
              key,
              config.get('ETHERSCAN_CHAINS', { infer: true }),
            )
          : noCreations;
      },
    },
    { provide: MARKET_SOURCE, useValue: geckoTerminalMarket },
    { provide: SAFETY_SOURCE, useValue: publicSafety },
  ],
  exports: [
    LaunchHistoryService,
    HistoryBackfillService,
    MARKET_SOURCE,
    SAFETY_SOURCE,
  ],
})
export class DevScoreModule {}
