import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../config.ts';
import { getAppSetting, setAppSetting } from '../db/database.ts';
import type { StorageBackendType, StorageRuntimeSettings } from '../types.ts';

export interface StoredS3Config {
  enabled: boolean;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

const STORAGE_SETTING_KEY = 'storage_s3_config';

function getEffectiveS3Config(): StoredS3Config {
  const saved = getAppSetting<StoredS3Config>(STORAGE_SETTING_KEY);
  if (saved) {
    return saved;
  }
  const envConfigured = Boolean(
    config.s3.bucket && config.s3.accessKeyId && config.s3.secretAccessKey
  );
  return {
    enabled: envConfigured,
    endpoint: config.s3.endpoint,
    region: config.s3.region || 'us-east-1',
    bucket: config.s3.bucket,
    accessKeyId: config.s3.accessKeyId,
    secretAccessKey: config.s3.secretAccessKey,
    forcePathStyle: config.s3.forcePathStyle,
  };
}

export function getPublicStorageSettings(): StorageRuntimeSettings {
  const cfg = getEffectiveS3Config();
  const s3Configured = Boolean(cfg.bucket && cfg.accessKeyId && cfg.secretAccessKey);
  return {
    backend: cfg.enabled && s3Configured ? 's3' : 'local',
    s3Endpoint: cfg.endpoint,
    s3Region: cfg.region,
    s3Bucket: cfg.bucket,
    s3ForcePathStyle: cfg.forcePathStyle,
    s3Configured,
  };
}

export function updateS3Settings(patch: Partial<StoredS3Config>): StorageRuntimeSettings {
  const current = getEffectiveS3Config();
  const next: StoredS3Config = {
    enabled: patch.enabled ?? current.enabled,
    endpoint: patch.endpoint !== undefined ? patch.endpoint.trim() : current.endpoint,
    region: patch.region !== undefined ? patch.region.trim() || 'us-east-1' : current.region,
    bucket: patch.bucket !== undefined ? patch.bucket.trim() : current.bucket,
    accessKeyId: patch.accessKeyId !== undefined ? patch.accessKeyId.trim() : current.accessKeyId,
    secretAccessKey:
      patch.secretAccessKey !== undefined && patch.secretAccessKey.trim() !== ''
        ? patch.secretAccessKey.trim()
        : current.secretAccessKey,
    forcePathStyle: patch.forcePathStyle ?? current.forcePathStyle,
  };
  setAppSetting(STORAGE_SETTING_KEY, next);
  return getPublicStorageSettings();
}

function buildS3Client(cfg: StoredS3Config): S3Client {
  return new S3Client({
    region: cfg.region || 'us-east-1',
    endpoint: cfg.endpoint || undefined,
    forcePathStyle: cfg.forcePathStyle,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });
}

function resolveConfinedLocalPath(storageKey: string): string {
  const baseDir = path.resolve(config.uploadsDir);
  const resolved = path.resolve(baseDir, storageKey);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid storage path outside upload directory');
  }
  return resolved;
}

function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'document.txt';
}

export async function storeDocumentObject(params: {
  userId: string;
  collectionId: string;
  filename: string;
  mimeType: string;
  buffer: Buffer;
}): Promise<{ backend: StorageBackendType; key: string }> {
  const safeName = sanitizeFilename(params.filename);
  const uniqueId = crypto.randomUUID().slice(0, 8);
  const key = `${params.userId}/${params.collectionId}/${uniqueId}-${safeName}`;

  const cfg = getEffectiveS3Config();
  const useS3 = Boolean(cfg.enabled && cfg.bucket && cfg.accessKeyId && cfg.secretAccessKey);

  if (useS3) {
    const client = buildS3Client(cfg);
    await client.send(
      new PutObjectCommand({
        Bucket: cfg.bucket,
        Key: key,
        Body: params.buffer,
        ContentType: params.mimeType,
      })
    );
    return { backend: 's3', key };
  }

  const targetPath = resolveConfinedLocalPath(key);
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.writeFile(targetPath, params.buffer);
  return { backend: 'local', key };
}

export async function readDocumentObject(params: {
  backend: StorageBackendType;
  key: string;
}): Promise<{ buffer?: Buffer; presignedUrl?: string }> {
  if (params.backend === 's3') {
    const cfg = getEffectiveS3Config();
    if (!cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) {
      throw new Error('S3 storage credentials are not configured on this host');
    }
    const client = buildS3Client(cfg);
    const presignedUrl = await getSignedUrl(
      client,
      new GetObjectCommand({ Bucket: cfg.bucket, Key: params.key }),
      { expiresIn: 300 }
    );
    return { presignedUrl };
  }

  const targetPath = resolveConfinedLocalPath(params.key);
  const buffer = await fs.readFile(targetPath);
  return { buffer };
}

export async function deleteDocumentObject(params: {
  backend: StorageBackendType;
  key: string;
}): Promise<void> {
  if (params.backend === 's3') {
    const cfg = getEffectiveS3Config();
    if (!cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) return;
    const client = buildS3Client(cfg);
    await client
      .send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: params.key }))
      .catch(() => {});
    return;
  }

  const targetPath = resolveConfinedLocalPath(params.key);
  await fs.unlink(targetPath).catch(() => {});
}

export async function testS3Connection(): Promise<{ ok: boolean; message: string }> {
  const cfg = getEffectiveS3Config();
  if (!cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) {
    return {
      ok: false,
      message: 'Bucket, Access Key ID, and Secret Access Key are required to test S3.',
    };
  }
  try {
    const client = buildS3Client(cfg);
    await client.send(new HeadBucketCommand({ Bucket: cfg.bucket }));
    return {
      ok: true,
      message: `Connected to S3 bucket "${cfg.bucket}" (${cfg.region}).`,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Unable to reach S3 bucket.',
    };
  }
}
