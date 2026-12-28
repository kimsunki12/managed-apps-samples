// WebCrypto SHA-256(브라우저·Node 공용). 앱이 저장본을 되읽어 대조할 때와 이어하기 때 쓴다.
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource));
  let out = "";
  for (const byte of digest) out += HEX[byte];
  return out;
}

export const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);
