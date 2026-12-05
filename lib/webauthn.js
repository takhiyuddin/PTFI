"use strict";

const crypto = require("node:crypto");

const toB64Url = (buf) =>
  Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");

const fromB64Url = (str) => {
  const s = String(str).replace(/-/g, "+").replace(/_/g, "/");
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  return Buffer.from(s + pad, "base64");
};

/**
 * Minimal RFC 8949 CBOR decoder covering WebAuthn attestationObject and COSE keys.
 * @param {Buffer} buf
 * @returns {{ value: *, offset: number }}
 */
function decodeCborAt(buf, offset = 0) {
  const head = buf[offset++];
  const major = head >> 5;
  const info = head & 0x1f;

  const readLen = (ai) => {
    if (ai < 24) return ai;
    if (ai === 24) return buf[offset++];
    if (ai === 25) {
      const v = buf.readUInt16BE(offset);
      offset += 2;
      return v;
    }
    if (ai === 26) {
      const v = buf.readUInt32BE(offset);
      offset += 4;
      return v;
    }
    if (ai === 27) {
      const v = Number(buf.readBigUInt64BE(offset));
      offset += 8;
      return v;
    }
    throw new Error("Unsupported CBOR length info: " + ai);
  };

  if (major === 0) return { value: readLen(info), offset };
  if (major === 1) return { value: -1 - readLen(info), offset };
  if (major === 2) {
    const len = readLen(info);
    const val = buf.subarray(offset, offset + len);
    return { value: val, offset: offset + len };
  }
  if (major === 3) {
    const len = readLen(info);
    const val = buf.subarray(offset, offset + len).toString("utf8");
    return { value: val, offset: offset + len };
  }
  if (major === 4) {
    const len = readLen(info);
    const arr = [];
    for (let i = 0; i < len; i++) {
      const r = decodeCborAt(buf, offset);
      arr.push(r.value);
      offset = r.offset;
    }
    return { value: arr, offset };
  }
  if (major === 5) {
    const len = readLen(info);
    const map = {};
    for (let i = 0; i < len; i++) {
      const k = decodeCborAt(buf, offset);
      offset = k.offset;
      const v = decodeCborAt(buf, offset);
      offset = v.offset;
      map[k.value] = v.value;
    }
    return { value: map, offset };
  }
  if (major === 7) {
    if (info === 20) return { value: false, offset };
    if (info === 21) return { value: true, offset };
    if (info === 22) return { value: null, offset };
  }
  throw new Error("Unsupported CBOR major type: " + major);
}

/**
 * Convert a parsed COSE public key map to a PEM-encoded SPKI public key.
 * Supports ES256 (kty=2, alg=-7, crv=1 P-256) and RS256 (kty=3, alg=-257).
 * @param {object} cose
 * @returns {{ publicKeyPem: string, alg: number }}
 */
function coseToPem(cose) {
  const kty = cose[1];
  const alg = cose[3];
  if (kty === 2 && (alg === -7 || cose[-1] === 1)) {
    const keyObj = crypto.createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: toB64Url(cose[-2]),
        y: toB64Url(cose[-3]),
      },
      format: "jwk",
    });
    return {
      publicKeyPem: keyObj.export({ format: "pem", type: "spki" }),
      alg: alg || -7,
    };
  }
  if (kty === 3 && alg === -257) {
    const keyObj = crypto.createPublicKey({
      key: {
        kty: "RSA",
        n: toB64Url(cose[-1]),
        e: toB64Url(cose[-2]),
      },
      format: "jwk",
    });
    return {
      publicKeyPem: keyObj.export({ format: "pem", type: "spki" }),
      alg: -257,
    };
  }
  throw new Error("Unsupported WebAuthn COSE key type/alg: " + kty + "/" + alg);
}

/**
 * Parse WebAuthn authenticatorData buffer.
 * @param {Buffer} authData
 */
function parseAuthData(authData) {
  const rpIdHash = authData.subarray(0, 32);
  const flags = authData[32];
  const signCount = authData.readUInt32BE(33);
  const up = Boolean(flags & 0x01);
  const uv = Boolean(flags & 0x04);
  const at = Boolean(flags & 0x40);
  let credentialId = null;
  let coseKey = null;

  if (at) {
    const credIdLen = authData.readUInt16BE(53);
    credentialId = authData.subarray(55, 55 + credIdLen);
    const pubKeyBuf = authData.subarray(55 + credIdLen);
    coseKey = decodeCborAt(pubKeyBuf, 0).value;
  }

  return { rpIdHash, flags, up, uv, signCount, credentialId, coseKey };
}

/**
 * Validate WebAuthn clientDataJSON against expected challenge, type, and origin host.
 * @param {string} clientDataB64Url
 * @param {string} expectedType
 * @param {string} expectedChallengeB64Url
 * @param {string} expectedHost
 */
function verifyClientData(
  clientDataB64Url,
  expectedType,
  expectedChallengeB64Url,
  expectedHost,
) {
  const raw = fromB64Url(clientDataB64Url);
  const data = JSON.parse(raw.toString("utf8"));
  if (data.type !== expectedType) {
    throw new Error("Invalid WebAuthn clientData type");
  }
  if (data.challenge !== expectedChallengeB64Url) {
    throw new Error("WebAuthn challenge mismatch");
  }
  const originUrl = new URL(data.origin);
  const rpId = expectedHost.split(":")[0];
  if (
    originUrl.hostname !== rpId &&
    !(rpId === "localhost" && originUrl.hostname === "127.0.0.1")
  ) {
    throw new Error("WebAuthn origin mismatch: " + data.origin);
  }
  return { raw, data, rpId };
}

/**
 * Verify a WebAuthn registration response and extract credential ID + SPKI PEM.
 */
function verifyRegistrationResponse({
  attestationObject,
  clientDataJSON,
  expectedChallenge,
  expectedHost,
}) {
  const { rpId } = verifyClientData(
    clientDataJSON,
    "webauthn.create",
    expectedChallenge,
    expectedHost,
  );
  const attBuf = fromB64Url(attestationObject);
  const att = decodeCborAt(attBuf, 0).value;
  const authData = parseAuthData(Buffer.from(att.authData));
  const expectedRpHash = crypto.createHash("sha256").update(rpId).digest();
  if (!authData.rpIdHash.equals(expectedRpHash)) {
    throw new Error("WebAuthn RP ID hash mismatch");
  }
  if (!authData.up || !authData.credentialId || !authData.coseKey) {
    throw new Error("WebAuthn registration missing user presence or key");
  }
  const { publicKeyPem, alg } = coseToPem(authData.coseKey);
  return {
    credId: toB64Url(authData.credentialId),
    publicKeyPem,
    alg,
    counter: authData.signCount,
  };
}

/**
 * Verify a WebAuthn assertion (login) signature against stored SPKI public key.
 */
function verifyAssertionResponse({
  authenticatorData,
  clientDataJSON,
  signature,
  expectedChallenge,
  expectedHost,
  publicKeyPem,
  storedCounter,
}) {
  const { raw: clientDataRaw, rpId } = verifyClientData(
    clientDataJSON,
    "webauthn.get",
    expectedChallenge,
    expectedHost,
  );
  const authBuf = fromB64Url(authenticatorData);
  const parsed = parseAuthData(authBuf);
  const expectedRpHash = crypto.createHash("sha256").update(rpId).digest();
  if (!parsed.rpIdHash.equals(expectedRpHash)) {
    throw new Error("WebAuthn RP ID hash mismatch");
  }
  if (!parsed.up) {
    throw new Error("WebAuthn user presence flag not set");
  }
  if (
    storedCounter > 0 &&
    parsed.signCount > 0 &&
    parsed.signCount <= storedCounter
  ) {
    throw new Error("WebAuthn sign counter regression detected");
  }
  const clientDataHash = crypto
    .createHash("sha256")
    .update(clientDataRaw)
    .digest();
  const signedData = Buffer.concat([authBuf, clientDataHash]);
  const sigBuf = fromB64Url(signature);
  const ok = crypto.verify("sha256", signedData, publicKeyPem, sigBuf);
  if (!ok) {
    throw new Error("WebAuthn signature verification failed");
  }
  return { nextCounter: parsed.signCount };
}

module.exports = {
  toB64Url,
  fromB64Url,
  verifyRegistrationResponse,
  verifyAssertionResponse,
};
