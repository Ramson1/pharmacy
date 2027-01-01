/**
 * License token: vrx1.<base64url(payload)>.<base64url(signature)>
 * Signature is Ed25519 over the ASCII bytes "vrx1.<payload>".
 * Uses node:crypto — import only from the Electron main process or Node scripts,
 * never from the renderer.
 */
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

export const LICENSE_PREFIX = 'vrx1';
export const EXPIRY_WARN_DAYS = 7;

export interface LicensePayload {
  v: 1;
  /** tenant id */
  sub: string;
  plan: string;
  /** issued at, unix seconds */
  iat: number;
  /** expires at, unix seconds */
  exp: number;
  /** max devices allowed on this license */
  devices: number;
}

export interface LicenseStatus {
  state: 'active' | 'expiring' | 'expired';
  daysLeft: number;
  expiresAt: string | null;
  plan: string | null;
  tenantId: string | null;
  maxDevices: number;
  error: string | null;
  tokenValid: boolean;
}

function b64urlEncode(data: Buffer): string {
  return data.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s: string): Buffer {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

export function signLicenseToken(payload: LicensePayload, privateKeyPem: string): string {
  const body = `${LICENSE_PREFIX}.${b64urlEncode(Buffer.from(JSON.stringify(payload), 'utf8'))}`;
  const key = createPrivateKey(privateKeyPem);
  const sig = sign(null, Buffer.from(body, 'utf8'), key);
  return `${body}.${b64urlEncode(sig)}`;
}

export function verifyLicenseToken(
  token: string,
  publicKeyPem: string,
): { ok: true; payload: LicensePayload } | { ok: false; error: string } {
  try {
    if (!token || typeof token !== 'string') return { ok: false, error: 'No license token' };
    const parts = token.trim().split('.');
    if (parts.length !== 3 || parts[0] !== LICENSE_PREFIX) {
      return { ok: false, error: 'Invalid token format' };
    }
    const body = `${parts[0]}.${parts[1]}`;
    const key = createPublicKey(publicKeyPem);
    const valid = verify(null, Buffer.from(body, 'utf8'), key, b64urlDecode(parts[2]));
    if (!valid) return { ok: false, error: 'Token signature is not valid' };
    const payload = JSON.parse(b64urlDecode(parts[1]).toString('utf8')) as LicensePayload;
    if (payload.v !== 1 || typeof payload.exp !== 'number' || typeof payload.sub !== 'string') {
      return { ok: false, error: 'Token payload is not valid' };
    }
    if (typeof payload.devices !== 'number') payload.devices = 1;
    return { ok: true, payload };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Token verification failed' };
  }
}

export function licenseState(
  token: string | null,
  publicKeyPem: string,
  nowMs: number = Date.now(),
  warnDays: number = EXPIRY_WARN_DAYS,
): LicenseStatus {
  const empty: LicenseStatus = {
    state: 'expired',
    daysLeft: 0,
    expiresAt: null,
    plan: null,
    tenantId: null,
    maxDevices: 1,
    error: 'No license token',
    tokenValid: false,
  };
  if (!token) return empty;
  const res = verifyLicenseToken(token, publicKeyPem);
  if (!res.ok) return { ...empty, error: res.error };
  const { payload } = res;
  const nowSec = Math.floor(nowMs / 1000);
  const remainingMs = (payload.exp - nowSec) * 1000;
  const daysLeft = Math.ceil(remainingMs / 86_400_000);
  const state: LicenseStatus['state'] =
    remainingMs <= 0 ? 'expired' : remainingMs <= warnDays * 86_400_000 ? 'expiring' : 'active';
  return {
    state,
    daysLeft: Math.max(0, daysLeft),
    expiresAt: new Date(payload.exp * 1000).toISOString(),
    plan: payload.plan,
    tenantId: payload.sub,
    maxDevices: payload.devices,
    error: null,
    tokenValid: true,
  };
}

export function makeLicensePayload(input: {
  tenantId: string;
  plan: string;
  expiresAt: Date;
  devices?: number;
  issuedAt?: Date;
}): LicensePayload {
  const iat = Math.floor((input.issuedAt ?? new Date()).getTime() / 1000);
  return {
    v: 1,
    sub: input.tenantId,
    plan: input.plan,
    iat,
    exp: Math.floor(input.expiresAt.getTime() / 1000),
    devices: input.devices ?? 5,
  };
}
