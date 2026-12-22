import { Module } from '@nestjs/common';
import { geckoTerminalMarket, MARKET_SOURCE } from '../radar/market-source.js';
import { publicSafety, SAFETY_SOURCE } from '../radar/safety-source.js';
import { RugReportsModule } from '../rug-reports/rug-reports.module.js';
import { LaunchHistoryService } from './launch-history.service.js';

/**
 * The history of launches and the Dev Score. It also provides the public
 * market and safety sources, shared with the Radar and the projects.
 */
@Module({
  imports: [RugReportsModule],
  providers: [
    LaunchHistoryService,
    { provide: MARKET_SOURCE, useValue: geckoTerminalMarket },
    { provide: SAFETY_SOURCE, useValue: publicSafety },
  ],
  exports: [LaunchHistoryService, MARKET_SOURCE, SAFETY_SOURCE],
})
export class DevScoreModule {}
