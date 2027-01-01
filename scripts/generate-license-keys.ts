/**
 * Generate a new Ed25519 license key pair.
 * Usage: npm run keys
 * Keep the private key in the Supabase Edge Function secret LICENSE_PRIVATE_KEY.
 * Put the public key in apps/desktop/resources/license-public.pem (or VRX_LICENSE_PUBLIC_KEY).
 */
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const outDir = join(process.cwd(), 'keys', `generated-${Date.now()}`);
mkdirSync(outDir, { recursive: true });
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const pub = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const priv = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
writeFileSync(join(outDir, 'license-public.pem'), pub);
writeFileSync(join(outDir, 'license-private.pem'), priv);

console.log('\nWrote keys to', outDir);
console.log('\n--- PUBLIC KEY (ship with desktop) ---\n' + pub);
console.log('--- PRIVATE KEY (Supabase secret LICENSE_PRIVATE_KEY) ---\n' + priv);
console.log('\nSupabase:');
console.log('  supabase secrets set LICENSE_PRIVATE_KEY="' + priv.replace(/\n/g, '\\n') + '"');
console.log('\nDev keys under keys/dev/ are unchanged. These generated keys are gitignored.');
