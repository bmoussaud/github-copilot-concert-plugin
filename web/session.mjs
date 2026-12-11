import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

export const SESSION_COOKIE = "__Host-session";
export const OAUTH_COOKIE = "__Host-oauth";
export const SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
export const AUTHORIZATION_MAX_MS = 180 * 24 * 60 * 60 * 1000;
export const OAUTH_MAX_MS = 10 * 60 * 1000;

export function decodeSecret(value) {
    const text = String(value ?? "").trim();
    const bytes = /^[0-9a-f]+$/i.test(text) && text.length % 2 === 0
        ? Buffer.from(text, "hex")
        : Buffer.from(text, "base64");
    if (bytes.length < 32) throw new Error("SESSION_SECRET must decode to at least 32 bytes (base64 or hex).");
    return bytes;
}

export function createSealer(secret) {
    const key = Buffer.from(hkdfSync("sha256", decodeSecret(secret), "concert-playlist-web", "cookie-seal-v1", 32));
    return {
        seal(name, value) {
            const iv = randomBytes(12);
            const cipher = createCipheriv("aes-256-gcm", key, iv);
            cipher.setAAD(Buffer.from(name));
            const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
            return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
        },
        unseal(name, sealed) {
            try {
                const raw = Buffer.from(String(sealed), "base64url");
                if (raw.length < 29) return null;
                const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
                decipher.setAAD(Buffer.from(name));
                decipher.setAuthTag(raw.subarray(12, 28));
                const text = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
                return JSON.parse(text);
            } catch {
                return null;
            }
        },
    };
}

export function parseCookies(header) {
    const cookies = {};
    for (const part of String(header ?? "").split(";")) {
        const index = part.indexOf("=");
        if (index < 1) continue;
        const name = part.slice(0, index).trim();
        if (!(name in cookies)) cookies[name] = part.slice(index + 1).trim();
    }
    return cookies;
}

export function serializeCookie(name, value, maxAgeSeconds) {
    return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
}

export function deleteCookie(name) {
    return serializeCookie(name, "", 0);
}

export function hashToken(value) {
    return createHash("sha256").update(String(value)).digest("base64url");
}

// Returns null when the payload is malformed or either lifetime has passed.
export function validSessionPayload(payload, now = Date.now()) {
    if (!payload || payload.v !== 1 || typeof payload.sid !== "string"
        || typeof payload.accessToken !== "string" || typeof payload.refreshToken !== "string"
        || !Number.isFinite(payload.expiresAt) || !Number.isFinite(payload.authorizedAt) || !Number.isFinite(payload.issuedAt)) {
        return null;
    }
    if (payload.issuedAt + SESSION_IDLE_MS <= now || payload.authorizedAt + AUTHORIZATION_MAX_MS <= now) return null;
    return payload;
}

export function sessionCookieMaxAge(tokens, now = Date.now()) {
    return Math.min(SESSION_IDLE_MS, tokens.authorizedAt + AUTHORIZATION_MAX_MS - now) / 1000;
}
