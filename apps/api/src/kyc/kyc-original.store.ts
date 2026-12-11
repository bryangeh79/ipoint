import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { lstat, mkdir, open, readFile, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '../config/config.service.js';

const objectPrefix = 'member-kyc-original/';
const keyPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const nonceBytes = 12;
const tagBytes = 16;

interface OriginalIdentity {
  caseId: string;
  documentId: string;
  contentType: string;
  checksum: string;
}

export function hasKycOriginal(objectKey: string): boolean {
  return (
    objectKey.startsWith(objectPrefix) &&
    keyPattern.test(objectKey.slice(objectPrefix.length))
  );
}

@Injectable()
export class KycOriginalStore {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  canPreview(scanStatus: string): boolean {
    return (
      scanStatus === 'CLEAN' ||
      (this.config.nodeEnv === 'test' && scanStatus === 'PENDING')
    );
  }

  async write(identity: OriginalIdentity, bytes: Buffer): Promise<string> {
    const objectKey = objectPrefix + randomUUID();
    const { root, key } = this.settings();
    const path = this.objectPath(root, objectKey);
    const nonce = randomBytes(nonceBytes);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(this.associatedData(identity, objectKey));
    const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
    let created = false;
    try {
      await mkdir(root, { recursive: true, mode: 0o700 });
      if (!(await lstat(root)).isDirectory()) throw this.unavailable();
      const handle = await open(path, 'wx', 0o600);
      created = true;
      try {
        await handle.writeFile(
          Buffer.concat([nonce, cipher.getAuthTag(), encrypted]),
        );
        await handle.sync();
      } finally {
        await handle.close();
      }
      return objectKey;
    } catch {
      if (created) await unlink(path).catch(() => undefined);
      throw this.unavailable();
    }
  }

  async read(
    identity: OriginalIdentity,
    objectKey: string,
    expectedBytes: number,
  ): Promise<Buffer> {
    const { root, key } = this.settings();
    try {
      if (!(await lstat(root)).isDirectory()) throw this.unavailable();
      const path = this.objectPath(root, objectKey);
      const cipherStart = nonceBytes + tagBytes;
      const stat = await lstat(path);
      if (!stat.isFile() || stat.size !== expectedBytes + cipherStart) {
        throw this.unavailable();
      }
      const envelope = await readFile(path);
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        envelope.subarray(0, nonceBytes),
      );
      decipher.setAAD(this.associatedData(identity, objectKey));
      decipher.setAuthTag(envelope.subarray(nonceBytes, cipherStart));
      return Buffer.concat([
        decipher.update(envelope.subarray(cipherStart)),
        decipher.final(),
      ]);
    } catch {
      throw this.unavailable();
    }
  }

  async remove(objectKey: string): Promise<void> {
    const { root } = this.settings();
    if (!(await lstat(root)).isDirectory()) throw this.unavailable();
    await unlink(this.objectPath(root, objectKey));
  }

  private settings() {
    const { root, keyHex } = this.config.memberKycOriginals;
    if (!root || !isAbsolute(root) || !keyHex) throw this.unavailable();
    return { root, key: Buffer.from(keyHex, 'hex') };
  }

  private objectPath(root: string, objectKey: string): string {
    if (!hasKycOriginal(objectKey)) throw this.unavailable();
    return join(root, objectKey.slice(objectPrefix.length) + '.bin');
  }

  private associatedData(
    identity: OriginalIdentity,
    objectKey: string,
  ): Buffer {
    return Buffer.from(
      JSON.stringify([
        identity.caseId,
        identity.documentId,
        identity.contentType,
        identity.checksum,
        objectKey,
      ]),
    );
  }

  private unavailable(): ServiceUnavailableException {
    return new ServiceUnavailableException({
      code: 'KYC_ORIGINAL_STORAGE_UNAVAILABLE',
      message:
        'Private document storage is unavailable. Please try again later.',
    });
  }
}
