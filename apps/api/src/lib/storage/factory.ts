import path from 'node:path';
import type { RuntimeEnv } from '../../config/env';
import type { Logger } from '../logger';
import { LocalFsObjectStorage, deriveUploadSigningKey } from './local-fs-storage';
import type { ObjectStorage } from './object-storage';
import { S3ObjectStorage } from './s3-storage';

export interface StorageFactoryOptions {
  /** Access-token secret; when given, the local storage can issue upload URLs. */
  uploadSecret?: Uint8Array;
  /** Base for a relative LOCAL_STORAGE_DIR (defaults to the process cwd, `apps/api` under pnpm). */
  baseDir?: string;
}

/** S3 / R2 when S3_BUCKET is set, otherwise local filesystem (dev / CI). */
export function createObjectStorage(
  env: RuntimeEnv,
  logger: Logger,
  options: StorageFactoryOptions = {},
): ObjectStorage {
  if (
    env.S3_BUCKET !== undefined &&
    env.S3_REGION !== undefined &&
    env.S3_ACCESS_KEY_ID !== undefined &&
    env.S3_SECRET_ACCESS_KEY !== undefined
  ) {
    logger.info({ storage: 's3', bucket: env.S3_BUCKET }, 'object storage selected');
    return new S3ObjectStorage({
      bucket: env.S3_BUCKET,
      region: env.S3_REGION,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      ...(env.S3_ENDPOINT !== undefined && { endpoint: env.S3_ENDPOINT }),
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
    });
  }
  const rootDir = path.resolve(options.baseDir ?? process.cwd(), env.LOCAL_STORAGE_DIR);
  logger.info({ storage: 'local' }, 'object storage selected (S3_BUCKET unset)');
  return new LocalFsObjectStorage({
    rootDir,
    ...(options.uploadSecret !== undefined && {
      signingKey: deriveUploadSigningKey(options.uploadSecret),
    }),
  });
}
