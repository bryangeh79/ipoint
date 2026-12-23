import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Ip,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { ConfigService } from '../config/config.service.js';
import { requestMetadata, toAuthHttpException } from './auth.controller.js';
import { loginSchema, type LoginDto } from './auth.dto.js';
import { AuthError } from './auth.errors.js';
import { AuthService } from './auth.service.js';
import type { BrowserTokens } from './auth.types.js';
import {
  browserCookieName,
  browserCookieOptions,
  BrowserOriginGuard,
  browserSurfaces,
  readBrowserCookie,
  type BrowserSurface,
} from './browser-session.js';

const surfacePipe = new ZodValidationPipe(z.enum(browserSurfaces));

const sessionResponseSchema = {
  type: 'object' as const,
  properties: {
    accountId: { type: 'string', format: 'uuid' },
    accessToken: { type: 'string', description: 'Opaque access token' },
    accessExpiresAt: { type: 'string', format: 'date-time' },
    refreshExpiresAt: {
      type: 'string',
      format: 'date-time',
      description: 'When the sign-in kept in the cookie ends',
    },
  },
};

/**
 * Sign-in for the member and merchant web apps. The refresh token travels only
 * in an HttpOnly cookie and never appears in a response body.
 */
@ApiTags('Auth')
@ApiParam({ name: 'surface', enum: browserSurfaces })
@ApiForbiddenResponse({
  description: 'Called from another website (AUTH_ORIGIN_REJECTED)',
})
@UseGuards(BrowserOriginGuard)
@Controller('auth/browser/:surface')
export class BrowserSessionController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  @Post('login')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Sign in from the member or merchant web app',
    description:
      'Same credentials and rate limits as POST /auth/login. The refresh token is set as an HttpOnly cookie and is not returned.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        email: { type: 'string', format: 'email' },
        password: { type: 'string', minLength: 12, maxLength: 256 },
      },
      required: ['email', 'password'],
    },
  })
  @ApiOkResponse({ description: 'Signed in', schema: sessionResponseSchema })
  @ApiUnauthorizedResponse({
    description: 'AUTH_INVALID_CREDENTIALS or AUTH_ACCOUNT_INACTIVE',
  })
  @ApiTooManyRequestsResponse({ description: 'AUTH_RATE_LIMITED' })
  async login(
    @Param('surface', surfacePipe) surface: BrowserSurface,
    @Body(new ZodValidationPipe(loginSchema)) input: LoginDto,
    @Ip() ipAddress: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const tokens = await this.handle(() =>
      this.auth.loginBrowser(
        surface,
        input.email,
        input.password,
        this.cookie(request, surface),
        requestMetadata(request, ipAddress),
      ),
    );
    return this.issue(response, surface, tokens);
  }

  @Post('refresh')
  @HttpCode(200)
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Renew the sign-in kept in the cookie',
    description:
      'Replaces the cookie and returns a new access token. Tabs that renew with the same cookie within a few seconds each succeed; a later replay ends the whole sign-in.',
  })
  @ApiOkResponse({ description: 'Renewed', schema: sessionResponseSchema })
  @ApiUnauthorizedResponse({
    description: 'AUTH_SESSION_INVALID or SESSION_REUSE_DETECTED',
  })
  @ApiTooManyRequestsResponse({ description: 'AUTH_RATE_LIMITED' })
  async refresh(
    @Param('surface', surfacePipe) surface: BrowserSurface,
    @Ip() ipAddress: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const token = this.cookie(request, surface);
    if (!token) {
      throw new UnauthorizedException({
        code: 'AUTH_SESSION_INVALID',
        message: 'Authentication is required.',
      });
    }
    try {
      const tokens = await this.auth.refreshBrowser(
        surface,
        token,
        requestMetadata(request, ipAddress),
      );
      return this.issue(response, surface, tokens);
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
      if (error.code !== 'AUTH_RATE_LIMITED')
        this.clearCookie(response, surface);
      throw toAuthHttpException(error);
    }
  }

  @Post('logout')
  @HttpCode(204)
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Sign out of the member or merchant web app',
    description:
      'Ends the whole sign-in, in every tab, and removes the cookie. Works after the access token has expired and when already signed out.',
  })
  @ApiNoContentResponse({ description: 'Signed out' })
  async logout(
    @Param('surface', surfacePipe) surface: BrowserSurface,
    @Headers('authorization') authorization: string | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    // Removed first, so this device is signed out even if the rest fails.
    this.clearCookie(response, surface);
    await this.auth.logoutBrowser(
      surface,
      {
        refreshToken: this.cookie(request, surface),
        accessToken: authorization?.startsWith('Bearer ')
          ? authorization.slice(7)
          : null,
      },
      requestMetadata(request, ipAddress),
    );
  }

  private cookie(request: Request, surface: BrowserSurface): string | null {
    return readBrowserCookie(request, surface, this.config.isProduction);
  }

  private clearCookie(response: Response, surface: BrowserSurface): void {
    response.setHeader('cache-control', 'no-store');
    response.clearCookie(
      browserCookieName(surface, this.config.isProduction),
      browserCookieOptions(surface, this.config.isProduction),
    );
  }

  private issue(
    response: Response,
    surface: BrowserSurface,
    tokens: BrowserTokens,
  ) {
    response.setHeader('cache-control', 'no-store');
    response.cookie(
      browserCookieName(surface, this.config.isProduction),
      tokens.refreshToken,
      {
        ...browserCookieOptions(surface, this.config.isProduction),
        expires: tokens.refreshExpiresAt,
      },
    );
    return {
      accountId: tokens.accountId,
      accessToken: tokens.accessToken,
      accessExpiresAt: tokens.accessExpiresAt,
      refreshExpiresAt: tokens.refreshExpiresAt,
    };
  }

  private async handle<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw error instanceof AuthError ? toAuthHttpException(error) : error;
    }
  }
}
