import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import type { CookieOptions, Request } from 'express';
import { ConfigService } from '../config/config.service.js';

export const browserSurfaces = ['member', 'merchant'] as const;
export type BrowserSurface = (typeof browserSurfaces)[number];

/** Local web apps that may call the API from another port outside production. */
export const LOCAL_WEB_ORIGIN =
  /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/u;

export function browserCookieName(
  surface: BrowserSurface,
  production: boolean,
): string {
  return `${production ? '__Secure-' : ''}ipoint_${surface}_session`;
}

/** The cookie reaches only the sign-in endpoints of its own app. */
export function browserCookieOptions(
  surface: BrowserSurface,
  production: boolean,
): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: production,
    path: `/api/v1/auth/browser/${surface}`,
  };
}

export function readBrowserCookie(
  request: Request,
  surface: BrowserSurface,
  production: boolean,
): string | null {
  const prefix = `${browserCookieName(surface, production)}=`;
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const cookie = part.trim();
    if (!cookie.startsWith(prefix)) continue;
    const value = cookie.slice(prefix.length);
    return /^[\w-]{32,512}$/u.test(value) ? value : null;
  }
  return null;
}

/**
 * Accepts only calls made by the app's own pages, because the browser attaches
 * the cookie by itself. SameSite alone would still admit a sibling subdomain.
 */
@Injectable()
export class BrowserOriginGuard implements CanActivate {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (this.isOwnPage(request)) return true;
    throw new ForbiddenException({
      code: 'AUTH_ORIGIN_REJECTED',
      message: 'This request must come from the iPoint app.',
    });
  }

  private isOwnPage(request: Request): boolean {
    const origin = request.headers.origin;
    if (!origin) return false;
    if (!this.config.isProduction && LOCAL_WEB_ORIGIN.test(origin)) return true;
    const site = request.headers['sec-fetch-site'];
    if (site !== undefined) return site === 'same-origin';
    // Older browsers do not send Sec-Fetch-Site.
    try {
      return new URL(origin).host === request.headers.host;
    } catch {
      return false;
    }
  }
}
