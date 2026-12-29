import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  AuthGuard,
  OptionalAuthGuard,
  type AuthenticatedUser,
} from '../auth/auth.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { LimitPerMinute } from '../common/rate-limits.js';
import { CommunitiesService } from './communities.service.js';
import {
  CreateCommunityDto,
  ListCommunitiesQueryDto,
  MemberRoleDto,
  MembersQueryDto,
  RequestAnswerDto,
  UpdateCommunityDto,
} from './dto/community.dto.js';

const CREATIONS_PER_MINUTE = 5;

@Controller('communities')
export class CommunitiesController {
  constructor(private readonly communities: CommunitiesService) {}

  @Get()
  @UseGuards(OptionalAuthGuard)
  list(
    @Query() query: ListCommunitiesQueryDto,
    @CurrentUser() viewer?: AuthenticatedUser,
  ) {
    return this.communities.list(query, viewer?.id);
  }

  @Post()
  @UseGuards(AuthGuard)
  @LimitPerMinute(CREATIONS_PER_MINUTE)
  create(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Body() dto: CreateCommunityDto,
  ) {
    return this.communities.create(currentUser.id, dto);
  }

  @Get(':slug')
  @UseGuards(OptionalAuthGuard)
  get(@Param('slug') slug: string, @CurrentUser() viewer?: AuthenticatedUser) {
    return this.communities.get(slug, viewer?.id);
  }

  @Patch(':slug')
  @UseGuards(AuthGuard)
  update(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('slug') slug: string,
    @Body() dto: UpdateCommunityDto,
  ) {
    return this.communities.update(currentUser.id, slug, dto);
  }

  /** Joins, or asks to join when each member is approved. */
  @Post(':slug/membership')
  @UseGuards(AuthGuard)
  @HttpCode(200)
  join(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('slug') slug: string,
  ) {
    return this.communities.join(currentUser.id, slug);
  }

  /** Leaves, or withdraws a request. */
  @Delete(':slug/membership')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  leave(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('slug') slug: string,
  ) {
    return this.communities.leave(currentUser.id, slug);
  }

  @Get(':slug/members')
  @UseGuards(OptionalAuthGuard)
  members(
    @Param('slug') slug: string,
    @Query() query: MembersQueryDto,
    @CurrentUser() viewer?: AuthenticatedUser,
  ) {
    return this.communities.members(slug, query, viewer?.id);
  }

  @Put(':slug/requests/:handle')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  answerRequest(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('slug') slug: string,
    @Param('handle') handle: string,
    @Body() dto: RequestAnswerDto,
  ) {
    return this.communities.answerRequest(
      currentUser.id,
      slug,
      handle,
      dto.approve,
    );
  }

  @Put(':slug/bans/:handle')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  ban(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('slug') slug: string,
    @Param('handle') handle: string,
  ) {
    return this.communities.ban(currentUser.id, slug, handle);
  }

  @Delete(':slug/bans/:handle')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  unban(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('slug') slug: string,
    @Param('handle') handle: string,
  ) {
    return this.communities.unban(currentUser.id, slug, handle);
  }

  @Put(':slug/members/:handle/role')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  setRole(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('slug') slug: string,
    @Param('handle') handle: string,
    @Body() dto: MemberRoleDto,
  ) {
    return this.communities.setRole(currentUser.id, slug, handle, dto.role);
  }
}
