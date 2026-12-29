import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { RadarService } from './radar.service.js';

/** Public: the Radar is read without an account. */
@Controller('radar')
export class RadarController {
  constructor(private readonly radar: RadarService) {}

  /** The tokens just launched on every network, newest first. */
  @Get('tokens')
  tokens() {
    return this.radar.list();
  }

  /** The launches known of a creator's wallet. */
  @Get('creators/:address')
  async creator(@Param('address') address: string) {
    const creator = await this.radar.creator(address);
    if (!creator) throw new NotFoundException('Creator not found');
    return creator;
  }
}
