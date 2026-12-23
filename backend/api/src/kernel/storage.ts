import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { CONFIG, type Config } from './config.js';
import { AppError } from './errors.js';

/** S3-compatible object storage. Keys are built by the server and never leave it. */
@Injectable()
export class Storage implements OnModuleDestroy {
  private readonly client: S3Client | null;
  private readonly bucket: string;
  private bucketReady: Promise<void> | null = null;

  constructor(@Inject(CONFIG) config: Config) {
    this.bucket = config.S3_BUCKET;
    this.client =
      config.S3_ENDPOINT && config.S3_ACCESS_KEY && config.S3_SECRET_KEY
        ? new S3Client({
            endpoint: config.S3_ENDPOINT,
            region: config.S3_REGION,
            forcePathStyle: true,
            credentials: {
              accessKeyId: config.S3_ACCESS_KEY,
              secretAccessKey: config.S3_SECRET_KEY,
            },
            // Several S3-compatible servers do not implement the newer default checksums.
            requestChecksumCalculation: 'WHEN_REQUIRED',
            responseChecksumValidation: 'WHEN_REQUIRED',
          })
        : null;
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    const client = this.require();
    await this.ensureBucket(client);
    await client.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }),
    );
  }

  async get(key: string): Promise<Buffer> {
    const result = await this.require().send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await result.Body!.transformToByteArray());
  }

  /** Safe to repeat: what is not there is gone already. */
  async delete(key: string): Promise<void> {
    await this.require().send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key })).catch((e: Error) => {
      if (!['NoSuchBucket', 'NoSuchKey', 'NotFound'].includes(e.name)) throw e;
    });
  }

  onModuleDestroy(): void {
    this.client?.destroy();
  }

  /**
   * Checked before writing: some servers accept an object into a bucket that was never
   * created and then cannot return it.
   */
  private ensureBucket(client: S3Client): Promise<void> {
    this.bucketReady ??= this.createBucketIfMissing(client).catch((error: unknown) => {
      this.bucketReady = null;
      throw error;
    });
    return this.bucketReady;
  }

  private async createBucketIfMissing(client: S3Client): Promise<void> {
    try {
      await client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch (error) {
      if (!['NotFound', 'NoSuchBucket'].includes((error as Error).name)) throw error;
      // Another process may create it at the same moment.
      await client.send(new CreateBucketCommand({ Bucket: this.bucket })).catch((e: Error) => {
        if (!/BucketAlready/.test(e.name)) throw e;
      });
    }
  }

  private require(): S3Client {
    if (!this.client) {
      throw new AppError(503, 'STORAGE_UNAVAILABLE', 'File storage is not configured.');
    }
    return this.client;
  }
}
