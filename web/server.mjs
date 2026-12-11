import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
    ApiError, NOT_AUTHORIZED_MESSAGE, buildAuthorizationUrl, createApi, createPkce, sendJson,
} from "../com.github.copilot/extensions/concert-playlist-canvas/concert-core.mjs";
import { rejectUntrustedRequest } from "../com.github.copilot/extensions/concert-playlist-canvas/http-security.mjs";
import { createLogger, routeTemplate } from "./log.mjs";
import { clientIp, createLimiters, readLimits } from "./rate-limit.mjs";
import {
    OAUTH_COOKIE, OAUTH_MAX_MS, SESSION_COOKIE, createSealer, deleteCookie, hashToken, parseCookies,
    serializeCookie, sessionCookieMaxAge, validSessionPayload,
} from "./session.mjs";

const APP_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "com.github.copilot", "extensions", "concert-playlist-canvas", "app.html");
const REQUIRED_ENV = ["SETLISTFM_API_KEY", "SESSION_SECRET", "SPOTIFY_CLIENT_ID", "PUBLIC_BASE_URL"];
const HTML_CSP = "default-src 'self' https://i.scdn.co; img-src 'self' https://i.scdn.co data:; style-src 'self' 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'";
const REFRESH_REUSE_MS = 60_000;

export function loadConfig(env) {
    for (const name of REQUIRED_ENV) {
        if (!env[name]?.trim()) throw new Error(`Missing required environment variable: ${name}`);
    }
    let publicUrl;
    try {
        publicUrl = new URL(env.PUBLIC_BASE_URL.trim());
    } catch {
        throw new Error("PUBLIC_BASE_URL must be an absolute URL such as https://app.example.com");
    }
    const local = publicUrl.hostname === "localhost" || publicUrl.hostname === "127.0.0.1";
    if ((publicUrl.protocol !== "https:" && !(local && publicUrl.protocol === "http:"))
        || (publicUrl.pathname !== "/" && publicUrl.pathname !== "") || publicUrl.search || publicUrl.hash) {
        throw new Error("PUBLIC_BASE_URL must be an https origin without a path (http is allowed only for localhost).");
    }
    const port = env.PORT ? Number(env.PORT) : 8080;
    if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error("PORT must be a valid port number.");
    return {
        setlistApiKey: env.SETLISTFM_API_KEY.trim(),
        sessionSecret: env.SESSION_SECRET.trim(),
        spotifyClientId: env.SPOTIFY_CLIENT_ID.trim(),
        publicOrigin: publicUrl.origin,
        redirectUri: `${publicUrl.origin}/auth/callback`,
        port,
        limits: readLimits(env),
    };
}

function securityHeaders(res) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
}

function authPage(res, status, message) {
    res.writeHead(status, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    });
    res.end(`<!doctype html><html lang=en><meta charset=utf-8><title>Spotify sign-in</title><p>${message}</p><p><a href="/">Back to the app</a></p></html>`);
}

function sameText(a, b) {
    const left = Buffer.from(String(a));
    const right = Buffer.from(String(b));
    return left.length === right.length && timingSafeEqual(left, right);
}

export function createWebServer({ env = process.env, fetchImpl, log = createLogger(), now = Date.now } = {}) {
    const config = loadConfig(env);
    const html = readFileSync(APP_PATH, "utf8");
    const sealer = createSealer(config.sessionSecret);
    const inflightRefreshes = new Map();
    const recentRefreshes = new Map();
    const limiters = createLimiters(config.limits, {
        now,
        onLimit: ({ scope, kind }) => log.event({ event: "ratelimit.hit", scope, kind }),
    });
    const api = createApi({
        config: {
            host: "web",
            requireSpotifyForSetlists: true,
            setlistApiKey: config.setlistApiKey,
            spotifyClientId: config.spotifyClientId,
            redirectUri: config.redirectUri,
        },
        ...(fetchImpl ? { fetchImpl } : {}),
        onSetlistRequest: ({ session, req }) => limiters.takeSetlistRequest({ sid: session.getTokens()?.sid, ip: clientIp(req) }),
        onSpotifySearch: ({ session }) => limiters.takeSpotifySearch({ sid: session.getTokens()?.sid }),
    });

    function sharedRefresh(session) {
        return async (run) => {
            const key = hashToken(session.getTokens()?.refreshToken);
            for (const [entryKey, entry] of recentRefreshes) {
                if (entry.until <= now()) recentRefreshes.delete(entryKey);
            }
            const recent = recentRefreshes.get(key);
            if (recent) {
                session.setTokens({ ...recent.tokens, sid: session.getTokens().sid });
                return session.getTokens();
            }
            let pending = inflightRefreshes.get(key);
            const owner = !pending;
            if (owner) {
                pending = run();
                inflightRefreshes.set(key, pending);
                pending.then(
                    (tokens) => recentRefreshes.set(key, { tokens, until: now() + REFRESH_REUSE_MS }),
                    () => {},
                ).finally(() => inflightRefreshes.delete(key));
            }
            try {
                const tokens = await pending;
                if (!owner) session.setTokens({ ...tokens, sid: session.getTokens()?.sid ?? tokens.sid });
                return session.getTokens();
            } catch (error) {
                if (error instanceof ApiError && error.reconnect) session.setTokens(null);
                throw error;
            }
        };
    }

    function requestSession(req, res) {
        const cookies = parseCookies(req.headers.cookie);
        const hadCookie = SESSION_COOKIE in cookies;
        let tokens = hadCookie ? validSessionPayload(sealer.unseal(SESSION_COOKIE, cookies[SESSION_COOKIE]), now()) : null;
        const session = {
            getTokens: () => tokens,
            setTokens: (value) => { tokens = value; },
        };
        session.refresh = sharedRefresh(session);
        const writeHead = res.writeHead.bind(res);
        res.writeHead = (...args) => {
            if (tokens) {
                const issued = { ...tokens, v: 1, issuedAt: now() };
                res.appendHeader("Set-Cookie", serializeCookie(SESSION_COOKIE, sealer.seal(SESSION_COOKIE, issued), sessionCookieMaxAge(issued, now())));
            } else if (hadCookie) {
                res.appendHeader("Set-Cookie", deleteCookie(SESSION_COOKIE));
            }
            return writeHead(...args);
        };
        return session;
    }

    async function handleApi(req, res, url, route) {
        const session = requestSession(req, res);
        try {
            await api.route(req, res, url, session);
        } catch (error) {
            const known = error instanceof ApiError || error?.constructor === Error;
            if (!known) log.event({ event: "error", route, errorClass: error?.name ?? "unknown" });
            const headers = error instanceof ApiError && error.retryAfter ? { "Retry-After": String(error.retryAfter) } : {};
            sendJson(res, known ? (error.status ?? 400) : 500, { error: known ? error.message : "Unexpected server error." }, headers);
        }
    }

    function login(res) {
        const { verifier, challenge, state } = createPkce();
        res.appendHeader("Set-Cookie", serializeCookie(OAUTH_COOKIE, sealer.seal(OAUTH_COOKIE, { state, verifier, createdAt: now() }), OAUTH_MAX_MS / 1000));
        res.writeHead(302, {
            Location: buildAuthorizationUrl({ clientId: config.spotifyClientId, redirectUri: config.redirectUri, challenge, state }),
        });
        res.end();
        log.event({ event: "auth.login" });
    }

    async function callback(req, res, url) {
        const cookies = parseCookies(req.headers.cookie);
        const transaction = OAUTH_COOKIE in cookies ? sealer.unseal(OAUTH_COOKIE, cookies[OAUTH_COOKIE]) : null;
        res.appendHeader("Set-Cookie", deleteCookie(OAUTH_COOKIE));
        const state = url.searchParams.get("state");
        const code = url.searchParams.get("code");
        if (url.searchParams.has("error")) {
            log.event({ event: "auth.callback.error", kind: "denied" });
            return authPage(res, 400, "Spotify sign-in was cancelled or denied.");
        }
        if (!transaction || !state || !code || transaction.createdAt + OAUTH_MAX_MS <= now() || !sameText(transaction.state, state)) {
            log.event({ event: "auth.callback.error", kind: "state" });
            return authPage(res, 400, "Sign-in expired or is invalid. Try again.");
        }
        try {
            const tokens = await api.exchangeCode({
                code, verifier: transaction.verifier, redirectUri: config.redirectUri, clientId: config.spotifyClientId,
            });
            const payload = { ...tokens, v: 1, sid: randomBytes(16).toString("base64url"), issuedAt: now() };
            res.appendHeader("Set-Cookie", serializeCookie(SESSION_COOKIE, sealer.seal(SESSION_COOKIE, payload), sessionCookieMaxAge(payload, now())));
            res.writeHead(302, { Location: "/" });
            res.end();
            log.event({ event: "auth.callback.ok" });
        } catch (error) {
            const notAuthorized = error instanceof ApiError && error.status === 403;
            log.event({ event: "auth.callback.error", kind: notAuthorized ? "not-authorized" : "exchange" });
            authPage(res, notAuthorized ? 403 : 502, notAuthorized ? NOT_AUTHORIZED_MESSAGE : "Spotify sign-in failed. Try again.");
        }
    }

    const server = createServer((req, res) => {
        const started = now();
        const reqId = randomUUID();
        let url;
        try {
            url = new URL(req.url ?? "/", config.publicOrigin);
        } catch {
            url = null;
        }
        const route = url ? routeTemplate(url.pathname) : "other";
        res.on("finish", () => log.request({ reqId, method: req.method, route, status: res.statusCode, durationMs: now() - started }));
        securityHeaders(res);
        if (!url) {
            res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
            return res.end("Bad request.");
        }

        void (async () => {
            if (req.method === "GET" && url.pathname === "/healthz") {
                res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
                return res.end("ok");
            }
            if (url.pathname.startsWith("/api/") || url.pathname === "/auth/logout") {
                const rejection = rejectUntrustedRequest(req, { publicOrigin: config.publicOrigin });
                if (rejection) return sendJson(res, rejection.status, { error: rejection.error });
            }
            if (url.pathname.startsWith("/api/")) return handleApi(req, res, url, route);
            if (req.method === "POST" && url.pathname === "/auth/logout") {
                const cookies = parseCookies(req.headers.cookie);
                if (SESSION_COOKIE in cookies) res.appendHeader("Set-Cookie", deleteCookie(SESSION_COOKIE));
                log.event({ event: "auth.logout" });
                return sendJson(res, 200, { signedOut: true });
            }
            if (req.method === "GET" && url.pathname === "/auth/login") return login(res);
            if (req.method === "GET" && url.pathname === "/auth/callback") return callback(req, res, url);
            if (req.method === "GET" && url.pathname === "/") {
                res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": HTML_CSP });
                return res.end(html);
            }
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Not found.");
        })().catch((error) => {
            log.event({ event: "error", route, errorClass: error?.name ?? "unknown" });
            if (!res.headersSent) sendJson(res, 500, { error: "Unexpected server error." });
            else res.destroy();
        });
    });

    return { server, config };
}

async function main() {
    const log = createLogger();
    let web;
    try {
        web = createWebServer({ log });
    } catch (error) {
        process.stderr.write(`Configuration error: ${error.message}\n`);
        process.exit(1);
    }
    process.on("uncaughtException", (error) => {
        log.event({ event: "fatal", errorClass: error?.name ?? "unknown" });
        process.exit(1);
    });
    process.on("unhandledRejection", (error) => log.event({ event: "error", route: "process", errorClass: error?.name ?? "unknown" }));
    web.server.listen(web.config.port, () => log.event({ event: "startup", port: web.server.address().port }));
    const stop = () => web.server.close(() => process.exit(0));
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
