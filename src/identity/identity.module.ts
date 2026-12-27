import { Module } from '@nestjs/common';
import { DevScoreModule } from '../dev-score/dev-score.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { IdentityController } from './identity.controller.js';
import { IdentityService } from './identity.service.js';
import { WalletLinkService } from './wallet-link.service.js';

@Module({
  imports: [DevScoreModule, ProjectsModule],
  controllers: [IdentityController],
  providers: [IdentityService, WalletLinkService],
})
export class IdentityModule {}
