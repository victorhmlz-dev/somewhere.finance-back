import { Module } from '@nestjs/common';
import { DevScoreModule } from '../dev-score/dev-score.module.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';
import { TeamController } from './team.controller.js';
import { TeamService } from './team.service.js';

@Module({
  imports: [DevScoreModule],
  controllers: [ProjectsController, TeamController],
  providers: [ProjectsService, TeamService],
  exports: [ProjectsService, TeamService],
})
export class ProjectsModule {}
