import { stat, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AwsClient } from 'aws4fetch';

/** Cloudflare R2: a bucket, the key to write to it, and where it is read. */
export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** Public address of the bucket (r2.dev or a custom domain), no slash at the end. */
  publicUrl: string;
}

/**
 * Where uploaded images are kept. Names are the SHA-256 of the content, so
 * a stored file never changes and the same image is kept once.
 */
export interface ImageStore {
  /** Address every file of this store is read from, ending in a slash. */
  readonly baseUrl: string;
  /** Keeps a file. Storing again a file already there changes nothing. */
  put(name: string, bytes: Buffer, contentType: string): Promise<void>;
}

/** A folder of the server; the API itself serves the files. */
export class DiskImageStore implements ImageStore {
  readonly baseUrl: string;

  constructor(
    readonly directory: string,
    publicApiUrl: string,
  ) {
    this.baseUrl = `${publicApiUrl}/uploads/`;
  }

  async put(name: string, bytes: Buffer): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    try {
      await writeFile(resolve(this.directory, name), bytes, { flag: 'wx' });
    } catch (error) {
      // Already stored: same content, same name
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }

  async has(name: string): Promise<boolean> {
    return stat(resolve(this.directory, name)).then(
      (file) => file.isFile(),
      () => false,
    );
  }
}

const ONE_YEAR_IN_SECONDS = 60 * 60 * 24 * 365;

/**
 * A Cloudflare R2 bucket, read straight from its public address: the
 * images never pass through the API again, and R2 charges nothing for
 * what is read.
 */
export class R2ImageStore implements ImageStore {
  readonly baseUrl: string;
  private readonly client: AwsClient;
  private readonly endpoint: string;

  constructor(config: R2Config) {
    this.baseUrl = `${config.publicUrl}/`;
    this.endpoint = `https://${config.accountId}.r2.cloudflarestorage.com/${config.bucket}/`;
    this.client = new AwsClient({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      service: 's3',
      region: 'auto',
      retries: 3,
    });
  }

  async put(name: string, bytes: Buffer, contentType: string): Promise<void> {
    const response = await this.client.fetch(this.endpoint + name, {
      method: 'PUT',
      body: new Uint8Array(bytes),
      headers: {
        'Content-Type': contentType,
        // The name is the hash of the content, so a copy never goes stale
        'Cache-Control': `public, max-age=${ONE_YEAR_IN_SECONDS}, immutable`,
      },
    });
    // The answer names the bucket and the account: never passed on
    if (!response.ok) throw new Error(`R2 answered ${response.status}`);
  }
}
