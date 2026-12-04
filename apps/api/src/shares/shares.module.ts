import { Module } from '@nestjs/common';

import { ActivitySharesController } from './activity-shares.controller.js';
import { PrivacyZonesController } from './privacy-zones.controller.js';
import { PublicSharesController } from './public-shares.controller.js';

@Module({
  controllers: [PrivacyZonesController, ActivitySharesController, PublicSharesController],
})
export class SharesModule {}
