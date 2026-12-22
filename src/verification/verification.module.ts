import { Module } from '@nestjs/common';
import { START_SESSION, startDiditSession } from './didit.js';
import { VerificationController } from './verification.controller.js';
import { VerificationService } from './verification.service.js';

@Module({
  controllers: [VerificationController],
  providers: [
    VerificationService,
    { provide: START_SESSION, useValue: startDiditSession },
  ],
})
export class VerificationModule {}
