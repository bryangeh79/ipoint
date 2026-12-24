import { SetMetadata } from '@nestjs/common';

/**
 * Marks one route that is meant to be readable without signing in. It removes
 * no guard; the RBAC matrix test reads it to tell intent from a missing guard.
 */
export const Public = () => SetMetadata('ipoint:public', true);
