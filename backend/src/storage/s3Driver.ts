import type { Readable } from 'node:stream';
import { FileNotFoundError, type StorageDriver } from './driver.js';

export interface S3Config {
  bucket: string;
  region: string;
  endpoint?: string | undefined;
  accessKeyId?: string | undefined;
  secretAccessKey?: string | undefined;
  forcePathStyle?: boolean | undefined;
}

type S3Module = typeof import('@aws-sdk/client-s3');

/** S3-compatible driver. Loaded lazily; `@aws-sdk/client-s3` is an optional dependency. */
export class S3Driver implements StorageDriver {
  readonly name = 's3' as const;

  private constructor(
    private readonly sdk: S3Module,
    private readonly client: InstanceType<S3Module['S3Client']>,
    private readonly bucket: string,
  ) {}

  static async create(cfg: S3Config): Promise<S3Driver> {
    let sdk: S3Module;
    try {
      sdk = await import('@aws-sdk/client-s3');
    } catch {
      throw new Error('STORAGE_DRIVER=s3 requires the optional dependency @aws-sdk/client-s3');
    }
    const client = new sdk.S3Client({
      region: cfg.region,
      ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
      ...(cfg.forcePathStyle !== undefined ? { forcePathStyle: cfg.forcePathStyle } : {}),
      ...(cfg.accessKeyId && cfg.secretAccessKey
        ? { credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey } }
        : {}),
    });
    return new S3Driver(sdk, client, cfg.bucket);
  }

  async put(key: string, data: Buffer, mimeType: string): Promise<void> {
    await this.client.send(
      new this.sdk.PutObjectCommand({ Bucket: this.bucket, Key: key, Body: data, ContentType: mimeType }),
    );
  }

  async get(key: string): Promise<Readable> {
    try {
      const out = await this.client.send(new this.sdk.GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return out.Body as Readable;
    } catch (err) {
      if ((err as { name?: string }).name === 'NoSuchKey') throw new FileNotFoundError(key);
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new this.sdk.DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}
