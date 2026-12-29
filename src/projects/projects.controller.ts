import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthenticatedUser } from '../auth/auth.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { LimitPerMinute } from '../common/rate-limits.js';
import { ClaimProjectDto } from './dto/claim-project.dto.js';
import { ProjectsService } from './projects.service.js';

/** Each claim may ask the outside sources: few per minute. */
const CLAIMS_PER_MINUTE = 10;

@Controller('projects')
@UseGuards(AuthGuard)
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  /** Claims a token created by one of the user's wallets. */
  @Post()
  @LimitPerMinute(CLAIMS_PER_MINUTE)
  claim(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Body() dto: ClaimProjectDto,
  ) {
    return this.projects.claim(currentUser.id, dto.chain, dto.tokenAddress);
  }

  @Delete(':id')
  @HttpCode(204)
  unclaim(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.projects.unclaim(currentUser.id, id);
  }
}
