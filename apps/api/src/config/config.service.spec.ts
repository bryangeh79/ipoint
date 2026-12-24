import { inspect } from 'node:util';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ConfigService } from './config.service.js';
import release from './release.json' with { type: 'json' };

describe('ConfigService', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
    process.env.NODE_ENV = 'development';
    process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
    process.env.REDIS_URL = 'redis://localhost:6379';
    process.env.AUTH_OTP_PEPPER = 'test-otp-pepper-with-at-least-32-characters';
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should validate and return environment config', () => {
    const service = new ConfigService();
    expect(service.port).toBe(3000);
    expect(service.host).toBe('0.0.0.0');
    expect(service.logLevel).toBe('info');
    expect(service.appVersion).toBe(release.version);
    expect(service.databaseUrl).toBe('postgresql://localhost:5432/test');
    expect(service.redisUrl).toBe('redis://localhost:6379');
    expect(service.authAccessTtlSeconds).toBe(900);
  });

  it('uses the loaded artifact even if a legacy environment label is supplied', () => {
    process.env.APP_VERSION = 'stale-label';
    const service = new ConfigService();
    expect(service.appVersion).toBe(release.version);
    expect(service.buildId).toBe(release.buildId);
    expect(service.webBuilds).toEqual({});
  });

  it('should reflect NODE_ENV state', () => {
    process.env.NODE_ENV = 'production';
    process.env.RESEND_API_KEY = 'synthetic-key';
    process.env.EMAIL_FROM = 'codes@example.com';
    const service = new ConfigService();
    expect(service.isDevelopment).toBe(false);
    expect(service.isProduction).toBe(true);
    expect(service.isTest).toBe(false);
  });

  it('refuses to start production without both email settings', () => {
    process.env.NODE_ENV = 'production';
    expect(() => new ConfigService()).toThrow(/RESEND_API_KEY/u);
    process.env.RESEND_API_KEY = 'synthetic-key';
    process.env.EMAIL_FROM = ' ';
    expect(() => new ConfigService()).toThrow(/EMAIL_FROM/u);
  });

  it('keeps email off in development unless both settings are present', () => {
    expect(new ConfigService().emailProvider).toBeNull();
    process.env.RESEND_API_KEY = 'synthetic-key';
    expect(() => new ConfigService()).toThrow(/EMAIL_FROM/u);
    process.env.EMAIL_FROM = 'iPoint <codes@example.com>';
    expect(new ConfigService().emailProvider).toEqual({
      apiKey: 'synthetic-key',
      from: 'iPoint <codes@example.com>',
    });
  });

  it('never sends email in tests, even with a key in the environment', () => {
    process.env.NODE_ENV = 'test';
    process.env.RESEND_API_KEY = 'synthetic-key';
    process.env.EMAIL_FROM = 'codes@example.com';
    expect(new ConfigService().emailProvider).toBeNull();
  });

  it('does not repeat a malformed key or sender in the error', () => {
    process.env.RESEND_API_KEY = 'synthetic key';
    process.env.EMAIL_FROM = 'nobody';
    let error: unknown;
    try {
      new ConfigService();
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    const text = inspect(error, { depth: 9 });
    expect(text).toContain('RESEND_API_KEY');
    expect(text).not.toContain('synthetic key');
    expect(text).not.toContain('nobody');
  });

  it('should throw on missing DATABASE_URL', () => {
    delete process.env.DATABASE_URL;
    expect(() => new ConfigService()).toThrow();
  });

  it('should throw on invalid URL', () => {
    process.env.REDIS_URL = 'not-a-valid-url';
    expect(() => new ConfigService()).toThrow();
  });

  it('should expose raw config', () => {
    const service = new ConfigService();
    expect(service.raw.NODE_ENV).toBe('development');
    expect(service.raw.PORT).toBe(3000);
  });
});
