/** WebAuthn helpers: the server speaks base64url JSON, the browser ArrayBuffers. */

export function b64urlToBuffer(value: string): ArrayBuffer {
  let padded = value.replace(/-/g, "+").replace(/_/g, "/");
  while (padded.length % 4 !== 0) padded += "=";
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export function bufferToB64url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

interface CreationJson {
  challenge: string;
  user: { id: string; name: string; displayName: string };
  excludeCredentials?: { id: string; type: string }[];
  [key: string]: unknown;
}

/** Options from `/api/v1/security/passkeys/start` (webauthn-rs wraps them in `publicKey`). */
export function creationOptions(body: unknown): PublicKeyCredentialCreationOptions {
  const wrapped = typeof body === "object" && body !== null && "publicKey" in body ? body.publicKey : body;
  const options = wrapped as CreationJson;
  return {
    ...(options as unknown as PublicKeyCredentialCreationOptions),
    challenge: b64urlToBuffer(options.challenge),
    user: { ...options.user, id: b64urlToBuffer(options.user.id) },
    excludeCredentials: (options.excludeCredentials ?? []).map((cred) => ({
      type: "public-key" as const,
      id: b64urlToBuffer(cred.id),
    })),
  };
}

/** The new credential as `/api/v1/security/passkeys/finish` expects it. */
export function credentialJson(cred: PublicKeyCredential): Record<string, unknown> {
  const response = cred.response as AuthenticatorAttestationResponse;
  return {
    id: cred.id,
    rawId: bufferToB64url(cred.rawId),
    type: cred.type,
    response: {
      clientDataJSON: bufferToB64url(response.clientDataJSON),
      attestationObject: bufferToB64url(response.attestationObject),
    },
  };
}

export function passkeysSupported(): boolean {
  return typeof window !== "undefined" && "PublicKeyCredential" in window && "credentials" in navigator;
}
