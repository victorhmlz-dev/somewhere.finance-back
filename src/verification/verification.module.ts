import { Module } from '@nestjs/common';
import {
  FETCH_SESSION_STATUS,
  fetchDiditSessionStatus,
  START_SESSION,
  startDiditSession,
} from './didit.js';
import { VerificationController } from './verification.controller.js';
import { VerificationService } from './verification.service.js';
import { VERIFY_WORLD_ID_PROOF, verifyWorldIdProof } from './world-id.js';
import { WorldIdService } from './world-id.service.js';

@Module({
  controllers: [VerificationController],
  providers: [
    VerificationService,
    WorldIdService,
    { provide: VERIFY_WORLD_ID_PROOF, useValue: verifyWorldIdProof },
    { provide: START_SESSION, useValue: startDiditSession },
    { provide: FETCH_SESSION_STATUS, useValue: fetchDiditSessionStatus },
  ],
})
export class VerificationModule {}
