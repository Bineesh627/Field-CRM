/** Encryption of what is stored on the phone. The key cannot be read out, only used here. */
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

export const newKey = (): Promise<CryptoKey> =>
  crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

/** The label binds a value to its place, so one record cannot be passed off as another. */
export async function sealBytes(key: CryptoKey, label: string, bytes: ArrayBuffer): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(label) }, key, bytes);
  return { iv, data };
}

export const openBytes = (key: CryptoKey, label: string, sealed: Sealed): Promise<ArrayBuffer> =>
  crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.iv, additionalData: encoder.encode(label) }, key, sealed.data);

export const seal = (key: CryptoKey, label: string, value: unknown): Promise<Sealed> =>
  sealBytes(key, label, encoder.encode(JSON.stringify(value)).buffer);

export const open = async <T>(key: CryptoKey, label: string, sealed: Sealed): Promise<T> =>
  JSON.parse(decoder.decode(await openBytes(key, label, sealed))) as T;

export async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}
