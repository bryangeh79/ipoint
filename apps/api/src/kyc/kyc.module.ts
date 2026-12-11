import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { KycController } from './kyc.controller.js';
import { KycService } from './kyc.service.js';
import { KycOriginalStore } from './kyc-original.store.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [KycController],
  providers: [KycService, KycOriginalStore],
  exports: [KycOriginalStore],
})
export class KycModule {}
