export const encodeBase64Url = (text: string): string => encodeBase64UrlBytes(new TextEncoder().encode(text));

export const encodeBase64UrlBytes = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export const decodeBase64UrlBytes = (value: string): Uint8Array<ArrayBuffer> => {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
};

export const decodeBase64Url = (value: string): string => new TextDecoder().decode(decodeBase64UrlBytes(value));
