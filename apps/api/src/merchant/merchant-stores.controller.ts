import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import type { RequestActor } from '../auth/auth.types.js';
import { CurrentActor } from '../auth/current-actor.decorator.js';
import { Public } from '../auth/public.decorator.js';
import { MerchantStoresService } from './merchant-stores.service.js';
import { requireAccountActor } from './merchant.service.js';

@Controller('merchant')
export class MerchantStoresController {
  constructor(
    @Inject(MerchantStoresService)
    private readonly stores: MerchantStoresService,
  ) {}

  /** The account comes from the sign-in only. */
  @Get('stores')
  @UseGuards(AuthGuard)
  async list(@CurrentActor() actor: RequestActor | undefined) {
    return { items: await this.stores.list(requireAccountActor(actor)) };
  }

  /** Readable without signing in, for the registration form. */
  @Get('markets')
  @Public()
  async markets() {
    return { items: await this.stores.registrationMarkets() };
  }
}
