import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthenticatedUser } from '../auth/auth.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import {
  InviteTeamMemberDto,
  TeamInvitationAnswerDto,
} from './dto/team.dto.js';
import { TeamService } from './team.service.js';

@Controller('projects')
export class TeamController {
  constructor(private readonly team: TeamService) {}

  /** The invitations the signed-in user has not answered. */
  @Get('invitations')
  @UseGuards(AuthGuard)
  async invitations(@CurrentUser() currentUser: AuthenticatedUser) {
    return { items: await this.team.invitationsOf(currentUser.id) };
  }

  /** Public: who is behind a project, and their reputation. */
  @Get(':id/team')
  show(@Param('id', ParseUUIDPipe) id: string) {
    return this.team.teamOf(id);
  }

  /** For the owner: members and open invitations. */
  @Get(':id/team/manage')
  @UseGuards(AuthGuard)
  manage(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.team.manage(currentUser.id, id);
  }

  @Post(':id/team')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  invite(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: InviteTeamMemberDto,
  ) {
    return this.team.invite(currentUser.id, id, dto.handle, dto.title);
  }

  /** The invited user accepts or declines. */
  @Put(':id/team/invitation')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  answer(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TeamInvitationAnswerDto,
  ) {
    return this.team.respond(currentUser.id, id, dto.accept);
  }

  /** The owner takes someone out, or a member leaves. */
  @Delete(':id/team/:handle')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  remove(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('handle') handle: string,
  ) {
    return this.team.remove(currentUser.id, id, handle);
  }
}
