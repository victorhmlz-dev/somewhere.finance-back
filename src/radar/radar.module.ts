import { Module } from '@nestjs/common';
import { DevScoreModule } from '../dev-score/dev-score.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { RugReportsModule } from '../rug-reports/rug-reports.module.js';
import { RadarController } from './radar.controller.js';
import { RadarService } from './radar.service.js';

@Module({
  imports: [RugReportsModule, DevScoreModule, ProjectsModule],
  controllers: [RadarController],
  providers: [RadarService],
})
export class RadarModule {}
