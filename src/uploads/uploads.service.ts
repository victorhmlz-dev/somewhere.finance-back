import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import sharp, { type Sharp } from 'sharp';
import type { Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { detectImage, type ImageExtension } from './image-file.js';
import {
  DiskImageStore,
  type ImageStore,
  R2ImageStore,
} from './image-store.js';

/** Names the API gives to stored files: the SHA-256 of the file and its extension. */
export const STORED_NAME_PATTERN = /^[0-9a-f]{64}\.(png|jpg|gif|webp)$/;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Longest side an image is kept at. Larger ones are scaled down. */
const MAX_SIDE = 2048;
/** Images larger than this, in pixels, are refused before being decoded. */
const MAX_INPUT_PIXELS = 40_000_000;

/**
 * What an image is for. A post keeps its format and size (up to MAX_SIDE);
 * a profile picture and a banner are cut to their shape and made small
 * WebP files, the ones shown most often.
 */
export const IMAGE_PURPOSES = ['post', 'avatar', 'banner'] as const;
export type ImagePurpose = (typeof IMAGE_PURPOSES)[number];

const SHAPES: Record<
  Exclude<ImagePurpose, 'post'>,
  { width: number; height: number }
> = {
  avatar: { width: 400, height: 400 },
  banner: { width: 1500, height: 500 },
};

const CONTENT_TYPES: Record<ImageExtension, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

/** Writes the image again in its own format, from the decoded pixels. */
const ENCODERS: Record<ImageExtension, (image: Sharp) => Sharp> = {
  png: (image) => image.png({ compressionLevel: 9 }),
  jpg: (image) => image.jpeg({ quality: 90, mozjpeg: true }),
  gif: (image) => image.gif(),
  webp: (image) => image.webp({ quality: 90 }),
};

/**
 * Images people upload, kept in Cloudflare R2 or, without it, in a folder
 * of the server.
 *
 * Every image is decoded and written again before it is stored. Only the
 * picture survives: hidden metadata (such as the GPS position of a photo)
 * and anything appended to the file are dropped. The file is then named by
 * the SHA-256 of what is stored, so a link always shows the same picture,
 * anyone can check it, and the same image uploaded twice is kept once.
 */
@Injectable()
export class UploadsService {
  /** The folder of the server: where images go without R2, and where the
   * ones stored before R2 are still served from. */
  readonly disk: DiskImageStore;
  private readonly store: ImageStore;
  private readonly dailyLimit: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<Env, true>,
  ) {
    this.disk = new DiskImageStore(
      resolve(config.get('UPLOAD_DIR', { infer: true })),
      config.get('PUBLIC_API_URL', { infer: true }),
    );
    const r2 = config.get('R2', { infer: true });
    this.store = r2 ? new R2ImageStore(r2) : this.disk;
    this.dailyLimit = config.get('UPLOAD_DAILY_LIMIT', { infer: true });
  }

  get directory(): string {
    return this.disk.directory;
  }

  /**
   * Stores an image of a user and returns the link it is served from. Each
   * upload is recorded, with who made it; a user can make UPLOAD_DAILY_LIMIT
   * of them in 24 hours.
   */
  async saveImage(
    userId: string,
    bytes: Buffer,
    purpose: ImagePurpose = 'post',
  ): Promise<{ url: string }> {
    const recent = await this.prisma.upload.count({
      where: { userId, createdAt: { gt: new Date(Date.now() - DAY_MS) } },
    });
    if (recent >= this.dailyLimit) {
      throw new HttpException(
        `You can upload ${this.dailyLimit} images a day. Try again tomorrow.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const extension = detectImage(bytes);
    if (!extension) {
      throw new BadRequestException(
        'The file must be a PNG, JPEG, GIF or WebP image',
      );
    }

    const { bytes: clean, extension: stored } =
      purpose === 'post'
        ? { bytes: await this.rewrite(bytes, extension), extension }
        : {
            bytes: await this.shape(bytes, purpose),
            extension: 'webp' as const,
          };
    const name = `${createHash('sha256').update(clean).digest('hex')}.${stored}`;
    try {
      await this.store.put(name, clean, CONTENT_TYPES[stored]);
    } catch {
      throw new HttpException(
        'The image could not be stored. Try again in a moment.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    await this.prisma.upload.create({
      data: { userId, fileName: name, bytes: clean.length },
    });
    return { url: this.store.baseUrl + name };
  }

  /**
   * The stored file a link points to, if the link is one this API gave and
   * the file is still there. Null for anything else.
   */
  async storedNameOf(url: string): Promise<string | null> {
    // The store in use, or the folder, which still serves older images
    for (const store of new Set<ImageStore>([this.store, this.disk])) {
      if (!url.startsWith(store.baseUrl)) continue;
      const name = url.slice(store.baseUrl.length);
      if (!STORED_NAME_PATTERN.test(name)) return null;
      const found =
        store === this.disk
          ? await this.disk.has(name)
          : // R2 is not asked: what was stored is on record
            (await this.prisma.upload.count({ where: { fileName: name } })) > 0;
      return found ? name : null;
    }
    return null;
  }

  /**
   * Refuses a link that is not to an image uploaded here: an image from
   * elsewhere can change after it is set, and tells its owner who looks at
   * it. `field` names the field in the error.
   */
  async assertOwnImage(url: string, field: string): Promise<void> {
    if (!(await this.storedNameOf(url))) {
      throw new BadRequestException(
        `${field} must be an image uploaded to Somewhere`,
      );
    }
  }

  /** Checks that a stored file exists, before it is sent. */
  async assertExists(name: string): Promise<void> {
    if (!(await this.exists(name))) {
      throw new NotFoundException('File not found');
    }
  }

  private async exists(name: string): Promise<boolean> {
    return STORED_NAME_PATTERN.test(name) && this.disk.has(name);
  }

  /** A profile picture or banner: cut to its shape, as a small WebP. */
  private async shape(
    bytes: Buffer,
    purpose: Exclude<ImagePurpose, 'post'>,
  ): Promise<Buffer> {
    try {
      return await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS })
        .rotate()
        .resize({ ...SHAPES[purpose], fit: 'cover', position: 'attention' })
        .webp({ quality: 82 })
        .toBuffer();
    } catch {
      throw new BadRequestException('The image could not be read');
    }
  }

  private async rewrite(
    bytes: Buffer,
    extension: ImageExtension,
  ): Promise<Buffer> {
    const animated = extension === 'gif' || extension === 'webp';
    try {
      let image = sharp(bytes, {
        animated,
        limitInputPixels: MAX_INPUT_PIXELS,
      });
      // Photos are often stored sideways with a note on how to turn them;
      // the note is dropped below, so the pixels are turned first.
      if (extension === 'jpg') image = image.rotate();
      image = image.resize({
        width: MAX_SIDE,
        height: MAX_SIDE,
        fit: 'inside',
        withoutEnlargement: true,
      });
      return await ENCODERS[extension](image).toBuffer();
    } catch {
      throw new BadRequestException('The image could not be read');
    }
  }
}
