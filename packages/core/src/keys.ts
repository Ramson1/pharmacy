/**
 * DEV-ONLY license key pair. These keys exist so the project runs end-to-end in
 * development. Replace them in production: generate a new pair with `npm run keys`,
 * keep the private key ONLY in the Supabase Edge Function secret, and ship the public key
 * via resources/license-public.pem or VRX_LICENSE_PUBLIC_KEY.
 */
export const DEV_LICENSE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEArpkRZ/0UNcc0ZMDzd+FK2Rov9RAEIxlWSu4aCRxUpNU=
-----END PUBLIC KEY-----
`;

export const DEV_LICENSE_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----
MC4CAQAwBQYDK2VwBCIEIBY6ifXdNZXJZRlJuy7Um5DhWPE/E13MKO59ATVHNVT8
-----END PRIVATE KEY-----
`;
