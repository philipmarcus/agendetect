import crypto from 'node:crypto';

export interface S3ClientConfig {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  region: string;
  bucket: string;
  prefix: string;
}

export function getS3Config(): S3ClientConfig {
  const hasAgExplicit = Boolean(
    process.env.AG_AWS_ACCESS_KEY_ID?.trim() && process.env.AG_AWS_SECRET_ACCESS_KEY?.trim()
  );
  const accessKeyId = (
    hasAgExplicit ? process.env.AG_AWS_ACCESS_KEY_ID : process.env.AWS_ACCESS_KEY_ID
  )?.trim() || '';
  const secretAccessKey = (
    hasAgExplicit ? process.env.AG_AWS_SECRET_ACCESS_KEY : process.env.AWS_SECRET_ACCESS_KEY
  )?.trim() || '';
  // Avoid pairing Lambda execution role's AWS_SESSION_TOKEN with explicit IAM user AG_AWS_ACCESS_KEY_ID
  const sessionToken = (
    hasAgExplicit
      ? process.env.AG_AWS_SESSION_TOKEN
      : process.env.AG_AWS_SESSION_TOKEN || process.env.AWS_SESSION_TOKEN
  )?.trim() || '';

  return {
    accessKeyId,
    secretAccessKey,
    sessionToken,
    region: (process.env.AG_AWS_REGION || process.env.AWS_REGION || 'us-east-1').trim(),
    bucket: (process.env.AG_S3_BUCKET || '').trim(),
    prefix: (process.env.AG_S3_PREFIX || 'agendetect-state').trim().replace(/^\/+|\/+$/g, ''),
  };
}

export function isS3Configured(): boolean {
  const cfg = getS3Config();
  return Boolean(cfg.bucket && cfg.accessKeyId && cfg.secretAccessKey);
}

function sha256Hex(payload: string | Buffer): string {
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function hmac(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeRfc3986(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

async function signedS3Fetch(
  method: 'GET' | 'PUT' | 'HEAD',
  key: string,
  body?: Buffer,
  contentType?: string
): Promise<Response> {
  const cfg = getS3Config();
  if (!cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) {
    throw new Error('S3 credentials or AG_S3_BUCKET not configured');
  }

  const cleanKey = key.replace(/^\/+/, '');
  const fullKey = cfg.prefix ? `${cfg.prefix}/${cleanKey}` : cleanKey;
  const canonicalUri = `/${fullKey.split('/').filter(Boolean).map(encodeRfc3986).join('/')}`;
  const host = `${cfg.bucket}.s3.${cfg.region}.amazonaws.com`;
  const nowIso = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = nowIso.slice(0, 8);
  const payloadHash = sha256Hex(body ?? '');

  const signHeaders: Record<string, string> = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': nowIso,
  };
  if (contentType) signHeaders['content-type'] = contentType;
  if (cfg.sessionToken) signHeaders['x-amz-security-token'] = cfg.sessionToken;

  const sortedNames = Object.keys(signHeaders).sort();
  const canonicalHeaders = sortedNames.map((n) => `${n}:${signHeaders[n]}\n`).join('');
  const signedHeaders = sortedNames.join(';');

  const canonicalRequest = [
    method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    nowIso,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmac(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, cfg.region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const headers: Record<string, string> = {
    ...signHeaders,
    Authorization: `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
  delete headers.host;

  return fetch(`https://${host}${canonicalUri}`, {
    method,
    headers,
    body: body ? new Uint8Array(body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(6500),
  });
}

export async function s3GetJson<T>(key: string): Promise<T | null> {
  const res = await signedS3Fetch('GET', key);
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`S3 GET ${key} failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

export async function s3PutJson(key: string, data: unknown): Promise<void> {
  const buf = Buffer.from(JSON.stringify(data), 'utf8');
  const res = await signedS3Fetch('PUT', key, buf, 'application/json; charset=utf-8');
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`S3 PUT ${key} failed (${res.status}): ${errText.slice(0, 200)}`);
  }
}

export async function s3Head(
  key: string
): Promise<{ exists: boolean; status: number; etag?: string; lastModified?: string }> {
  const res = await signedS3Fetch('HEAD', key);
  if (res.status === 404) return { exists: false, status: 404 };
  if (!res.ok) {
    throw new Error(`S3 HEAD ${key} failed (${res.status})`);
  }
  return {
    exists: true,
    status: res.status,
    etag: res.headers.get('etag') || undefined,
    lastModified: res.headers.get('last-modified') || undefined,
  };
}
