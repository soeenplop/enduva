import { Module } from '@nestjs/common';

import { SUPABASE_AUTH } from '../auth/auth.guard.js';
import type { SupabaseAuth } from '../auth/supabase-auth.js';
import { ActivitySharesController } from './activity-shares.controller.js';
import { PrivacyZonesController } from './privacy-zones.controller.js';
import { PublicSharesController } from './public-shares.controller.js';
import { ShareOwnerCheck } from './share-owner-check.js';

@Module({
  controllers: [PrivacyZonesController, ActivitySharesController, PublicSharesController],
  providers: [
    {
      provide: ShareOwnerCheck,
      useFactory: (auth: SupabaseAuth | undefined) => new ShareOwnerCheck(auth),
      inject: [SUPABASE_AUTH],
    },
  ],
})
export class SharesModule {}
