import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, joinSession } from "@github/copilot-sdk/extension";
import { rejectUntrustedRequest } from "./http-security.mjs";
import {
    buildAuthorizationUrl, createApi, createMemorySession, createPkce, errorMessage, sendJson,
} from "./concert-core.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const APP_PATH = join(ROOT, "app.html");
const SPOTIFY_REDIRECT_URI = "http://127.0.0.1:43821/callback";
const servers = new Map();
const pendingAuthorizations = new Map();
const session = createMemorySession();
let callbackServer;

const api = createApi({
    config: {
        host: "canvas",
        requireSpotifyForSetlists: false,
        redirectUri: SPOTIFY_REDIRECT_URI,
        get spotifyClientId() { return process.env.SPOTIFY_CLIENT_ID?.trim() || undefined; },
        get setlistApiKey() { return process.env.SETLISTFM_API_KEY?.trim() || undefined; },
    },
    startAuthorization: startSpotifyAuthorization,
});

function escapeHtml(value) {
    return value.replace(/[&<>"']/g, (character) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
    })[character]);
}

function cleanExpiredAuthorizations() {
    const cutoff = Date.now() - 10 * 60_000;
    for (const [state, entry] of pendingAuthorizations) {
        if (entry.createdAt < cutoff) pendingAuthorizations.delete(state);
    }
}

async function exchangeAuthorizationCode(code, state) {
    const pending = pendingAuthorizations.get(state);
    pendingAuthorizations.delete(state);
    if (!pending || pending.createdAt < Date.now() - 10 * 60_000) {
        throw new Error("Authorization expired or invalid OAuth state.");
    }
    session.setTokens(await api.exchangeCode({
        code,
        verifier: pending.verifier,
        redirectUri: SPOTIFY_REDIRECT_URI,
        clientId: pending.clientId,
    }));
}

async function handleSpotifyCallback(req, res) {
    const url = new URL(req.url, SPOTIFY_REDIRECT_URI);
    const state = url.searchParams.get("state");
    const code = url.searchParams.get("code");
    const oauthError = url.searchParams.get("error");

    try {
        if (oauthError) {
            pendingAuthorizations.delete(state);
            throw new Error("Spotify authorization denied.");
        }
        if (!state || !code) throw new Error("Incomplete Spotify response.");
        await exchangeAuthorizationCode(code, state);
        res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
            "X-Content-Type-Options": "nosniff",
        });
        res.end("<!doctype html><html lang=en><meta charset=utf-8><title>Spotify connected</title><p>Spotify is connected. Return to the canvas.</p></html>");
    } catch (error) {
        res.writeHead(400, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'none'",
            "X-Content-Type-Options": "nosniff",
        });
        res.end(`<!doctype html><html lang=en><meta charset=utf-8><title>Spotify connection</title><p>${escapeHtml(errorMessage(error))}</p><p>Return to the canvas and try again.</p></html>`);
    }
}

async function ensureCallbackServer() {
    if (callbackServer?.listening) return;
    callbackServer = createServer((req, res) => {
        if (req.method === "GET" && req.headers.host === "127.0.0.1:43821"
            && new URL(req.url ?? "/", SPOTIFY_REDIRECT_URI).pathname === "/callback") {
            void handleSpotifyCallback(req, res);
            return;
        }
        res.writeHead(404);
        res.end();
    });
    await new Promise((resolve, reject) => {
        callbackServer.once("error", reject);
        callbackServer.listen(43821, "127.0.0.1", () => {
            callbackServer.off("error", reject);
            resolve();
        });
    });
}

async function startSpotifyAuthorization() {
    const clientId = process.env.SPOTIFY_CLIENT_ID?.trim();
    if (!clientId) throw new Error("SPOTIFY_CLIENT_ID is missing. Set it and reload the extension.");
    await ensureCallbackServer();
    cleanExpiredAuthorizations();

    const { verifier, challenge, state } = createPkce();
    pendingAuthorizations.set(state, { clientId, verifier, createdAt: Date.now() });
    return {
        authorizationUrl: buildAuthorizationUrl({ clientId, redirectUri: SPOTIFY_REDIRECT_URI, challenge, state }),
    };
}

async function startCanvasServer() {
    const html = await readFile(APP_PATH, "utf8");
    const server = createServer((req, res) => {
        const rejection = rejectUntrustedRequest(req, server.address().port);
        if (rejection) {
            sendJson(res, rejection.status, { error: rejection.error });
            return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (url.pathname.startsWith("/api/")) {
            void api.handle(req, res, url, session);
            return;
        }
        if (req.method !== "GET" || url.pathname !== "/") {
            res.writeHead(404);
            res.end();
            return;
        }
        res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'self' https://i.scdn.co; img-src 'self' https://i.scdn.co data:; style-src 'self' 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
            "X-Content-Type-Options": "nosniff",
        });
        res.end(html);
    });

    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            server.off("error", reject);
            resolve();
        });
    });
    return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

await joinSession({
    requestedEnvironmentVariables: ["SETLISTFM_API_KEY"],
    canvases: [
        createCanvas({
            id: "concert-playlist",
            displayName: "Spoiler-free playlist",
            description: "Prepare a private concert playlist from setlist.fm without exposing track titles to the agent",
            actions: [
                {
                    name: "show_source_summary",
                    description: "Show the spoiler-free source summary",
                    handler: async () => ({
                        message: "The source and tracks are shown only in the local canvas; no Spotify content or concert order is sent to the agent.",
                    }),
                },
            ],
            open: async (ctx) => {
                let entry = servers.get(ctx.instanceId);
                if (!entry) {
                    entry = await startCanvasServer();
                    servers.set(ctx.instanceId, entry);
                }
                return { title: "Spoiler-free playlist", url: entry.url };
            },
            onClose: async (ctx) => {
                const entry = servers.get(ctx.instanceId);
                if (entry) {
                    servers.delete(ctx.instanceId);
                    await new Promise((resolve, reject) => {
                        entry.server.close((error) => error ? reject(error) : resolve());
                    });
                }
                if (!servers.size && callbackServer?.listening) {
                    await new Promise((resolve, reject) => {
                        callbackServer.close((error) => error ? reject(error) : resolve());
                        callbackServer = null;
                        session.setTokens(null);
                        pendingAuthorizations.clear();
                    });
                }
            },
        }),
    ],
});
