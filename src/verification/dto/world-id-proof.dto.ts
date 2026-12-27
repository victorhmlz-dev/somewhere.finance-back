import { IsObject } from 'class-validator';

/** What IDKit returned, sent on to World as it is. */
export class WorldIdProofDto {
  @IsObject()
  idkitResponse!: Record<string, unknown>;
}
