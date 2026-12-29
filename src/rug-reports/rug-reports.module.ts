import { Module } from '@nestjs/common';
import { PointsModule } from '../points/points.module.js';
import { RugReportsController } from './rug-reports.controller.js';
import { RugReportsService } from './rug-reports.service.js';

@Module({
  imports: [PointsModule],
  controllers: [RugReportsController],
  providers: [RugReportsService],
  exports: [RugReportsService],
})
export class RugReportsModule {}
