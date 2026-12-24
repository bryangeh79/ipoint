import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { PlatformAccessModule } from '../platform-access/platform-access.module.js';
import { MerchantOwnershipGuard } from './guards/merchant-ownership.guard.js';
import {
  DevelopmentKycStorageAdapter,
  KYC_STORAGE_ADAPTER,
} from './kyc-storage.adapter.js';
import { McpAdjustmentOwnerService } from './mcp-adjustment.owner.service.js';
import { MerchantController } from './merchant.controller.js';
import { MerchantCommerceController } from './merchant-commerce.controller.js';
import { MerchantListingService } from './merchant-listing.service.js';
import { MerchantStoreDetailsService } from './merchant-store-details.service.js';
import { MerchantStoresController } from './merchant-stores.controller.js';
import { MerchantStoresService } from './merchant-stores.service.js';
import { MerchantStorefrontService } from './merchant-storefront.service.js';
import { McpBankAccountController } from './mcp-bank-account.controller.js';
import { McpBankAccountService } from './mcp-bank-account.service.js';
import { McpBankTopupService } from './mcp-bank-topup.service.js';
import { TransactionSecurityInterceptor } from '../transaction/transaction-security.interceptor.js';
import { MerchantService } from './merchant.service.js';
import { McpController } from './mcp.controller.js';
import { McpService } from './mcp.service.js';
import { PackageController } from './package.controller.js';
import { PackageService } from './package.service.js';

@Module({
  imports: [DatabaseModule, PlatformAccessModule, AuthModule],
  controllers: [
    MerchantController,
    MerchantStoresController,
    PackageController,
    McpController,
    MerchantCommerceController,
    McpBankAccountController,
  ],
  providers: [
    MerchantService,
    PackageService,
    McpService,
    McpAdjustmentOwnerService,
    MerchantOwnershipGuard,
    MerchantListingService,
    MerchantStoreDetailsService,
    MerchantStoresService,
    MerchantStorefrontService,
    McpBankTopupService,
    McpBankAccountService,
    TransactionSecurityInterceptor,
    {
      provide: KYC_STORAGE_ADAPTER,
      useClass: DevelopmentKycStorageAdapter,
    },
  ],
  exports: [
    MerchantService,
    MerchantListingService,
    MerchantStoreDetailsService,
    McpAdjustmentOwnerService,
  ],
})
export class MerchantModule {}
