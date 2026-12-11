import { createHash, randomBytes } from "node:crypto";
import { loadSetlistSource, searchArtists } from "./setlist.mjs";

export const SPOTIFY_SCOPES = "playlist-modify-private";
export const NOT_AUTHORIZED_MESSAGE = "This Spotify account is not authorized for this app. Ask the app owner to add it.";
export const RECONNECT_MESSAGE = "Your Spotify session has expired. Reconnect.";
const CONNECT_FIRST_MESSAGE = "Connect your Spotify account first.";
const SPOTIFY_TOKEN_URL = "https://accounts.spotify.com/api/token";

export class ApiError extends Error {
    constructor(message, status = 400, { retryAfter, reconnect = false } = {}) {
        super(message);
        this.status = status;
        this.retryAfter = retryAfter;
        this.reconnect = reconnect;
    }
}

export function errorMessage(error) {
    return error instanceof Error ? error.message : "Unexpected error.";
}

export function errorStatus(error) {
    if (error instanceof ApiError) return error.status;
    return 400;
}

export function sendJson(res, status, value, headers = {}) {
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...headers,
    });
    res.end(JSON.stringify(value));
}

export async function readJson(req) {
    const decoder = new TextDecoder();
    let text = "";
    let bytes = 0;
    for await (const chunk of req) {
        const data = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
        bytes += data.length;
        if (bytes > 65_536) throw new Error("Request is too large.");
        text += decoder.decode(data, { stream: true });
    }
    text += decoder.decode();
    try {
        return text ? JSON.parse(text) : {};
    } catch {
        throw new Error("Invalid JSON body.");
    }
}

export function createPkce() {
    const verifier = randomBytes(48).toString("base64url");
    return {
        verifier,
        challenge: createHash("sha256").update(verifier).digest("base64url"),
        state: randomBytes(24).toString("base64url"),
    };
}

export function buildAuthorizationUrl({ clientId, redirectUri, challenge, state }) {
    const url = new URL("https://accounts.spotify.com/authorize");
    url.search = new URLSearchParams({
        client_id: clientId,
        response_type: "code",
        redirect_uri: redirectUri,
        code_challenge_method: "S256",
        code_challenge: challenge,
        state,
        scope: SPOTIFY_SCOPES,
    }).toString();
    return url.toString();
}

// In-process session: one token set and one in-flight refresh shared by every request.
export function createMemorySession() {
    let tokens = null;
    let pending = null;
    return {
        getTokens: () => tokens,
        setTokens: (value) => { tokens = value; },
        async refresh(run) {
            const current = pending ??= run();
            try {
                return await current;
            } finally {
                if (pending === current) pending = null;
            }
        },
    };
}

export function createApi({
    config,
    fetchImpl = (...args) => globalThis.fetch(...args),
    setlist = { loadSetlistSource, searchArtists },
    startAuthorization,
    onSetlistRequest,
    onSpotifySearch,
}) {
    async function exchangeCode({ code, verifier, redirectUri, clientId }) {
        const response = await fetchImpl(SPOTIFY_TOKEN_URL, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                client_id: clientId,
                grant_type: "authorization_code",
                code,
                redirect_uri: redirectUri,
                code_verifier: verifier,
            }),
            signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw new ApiError(NOT_AUTHORIZED_MESSAGE, 403);
        const result = await response.json();
        if (typeof result.access_token !== "string" || typeof result.refresh_token !== "string"
            || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
            throw new Error("Invalid Spotify authorization response.");
        }
        const now = Date.now();
        return {
            accessToken: result.access_token,
            refreshToken: result.refresh_token,
            expiresAt: now + result.expires_in * 1000,
            authorizedAt: now,
        };
    }

    async function refreshOnce(session) {
        const tokens = session.getTokens();
        if (!tokens?.refreshToken) throw new ApiError("Reconnect your Spotify account.", 401, { reconnect: true });
        const response = await fetchImpl(SPOTIFY_TOKEN_URL, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                client_id: config.spotifyClientId ?? "",
                grant_type: "refresh_token",
                refresh_token: tokens.refreshToken,
            }),
            signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) {
            if (response.status === 400 || response.status === 401) {
                session.setTokens(null);
                throw new ApiError(RECONNECT_MESSAGE, 401, { reconnect: true });
            }
            throw new ApiError("Spotify is temporarily unavailable. Try again later.", 503, {
                retryAfter: Number(response.headers?.get?.("Retry-After")) || undefined,
            });
        }
        const result = await response.json();
        if (typeof result.access_token !== "string" || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
            throw new Error("Invalid Spotify refresh response. Reconnect.");
        }
        const next = {
            ...tokens,
            accessToken: result.access_token,
            refreshToken: result.refresh_token ?? tokens.refreshToken,
            expiresAt: Date.now() + result.expires_in * 1000,
        };
        session.setTokens(next);
        return next;
    }

    function refreshTokens(session) {
        const run = () => refreshOnce(session);
        return session.refresh ? session.refresh(run) : run();
    }

    async function spotifyFetch(session, path, options = {}, retried = false) {
        if (!session.getTokens()) throw new ApiError(CONNECT_FIRST_MESSAGE, 401);
        if (session.getTokens().expiresAt < Date.now() + 30_000) await refreshTokens(session);
        const accessToken = session.getTokens()?.accessToken;
        if (!accessToken) throw new ApiError("Reconnect your Spotify account.", 401, { reconnect: true });
        const response = await fetchImpl(`https://api.spotify.com/v1${path}`, {
            ...options,
            headers: {
                Authorization: `Bearer ${accessToken}`,
                ...(options.body ? { "Content-Type": "application/json" } : {}),
                ...options.headers,
            },
            signal: AbortSignal.timeout(20_000),
        });
        if (response.status === 401 && !retried) {
            if (session.getTokens()?.accessToken === accessToken) await refreshTokens(session);
            return spotifyFetch(session, path, options, true);
        }
        if (response.status === 204) return null;
        if (!response.ok) {
            if (response.status === 403) throw new ApiError(NOT_AUTHORIZED_MESSAGE, 403);
            if (response.status === 429) {
                const body = typeof response.json === "function" ? await response.json().catch(() => null) : null;
                if (body?.reason === "QUOTA_EXCEEDED" || body?.error?.reason === "QUOTA_EXCEEDED") {
                    throw new ApiError("This Spotify feature is temporarily unavailable for this app. Try again later.", 429);
                }
                throw new ApiError("Spotify is temporarily rate-limiting requests. Try again in a few seconds.", 429);
            }
            throw new Error(`Spotify error (${response.status}). Check the granted permissions.`);
        }
        return response.json();
    }

    function requireSetlistAccess(session) {
        if (config.requireSpotifyForSetlists && !session.getTokens()) {
            throw new ApiError(CONNECT_FIRST_MESSAGE, 401);
        }
    }

    function setlistFetch(session, req) {
        return async (...args) => {
            if (onSetlistRequest) await onSetlistRequest({ session, req });
            const response = await fetchImpl(...args);
            if (response.status === 429) throw new ApiError("setlist.fm is busy, try again later.", 503);
            return response;
        };
    }

    async function route(req, res, url, session) {
        if (req.method === "GET" && url.pathname === "/api/status") {
            return sendJson(res, 200, {
                host: config.host,
                requireSpotifyForSetlists: Boolean(config.requireSpotifyForSetlists),
                spotifyConfigured: Boolean(config.spotifyClientId),
                spotifyConnected: Boolean(session.getTokens()),
                setlistConfigured: Boolean(config.setlistApiKey),
                redirectUri: config.redirectUri,
            });
        }
        if (req.method === "POST" && url.pathname === "/api/artists/search") {
            requireSetlistAccess(session);
            const body = await readJson(req);
            return sendJson(res, 200, await setlist.searchArtists({
                name: body.name,
                apiKey: config.setlistApiKey,
                fetchImpl: setlistFetch(session, req),
            }));
        }
        if (req.method === "POST" && url.pathname === "/api/setlists") {
            requireSetlistAccess(session);
            const body = await readJson(req);
            const result = await setlist.loadSetlistSource({
                artistMbid: String(body.artistMbid ?? "").trim(),
                requestedArtist: String(body.artistName ?? "").trim(),
                concertCount: body.concertCount,
                mode: body.mode ?? "aggregate",
                apiKey: config.setlistApiKey,
                allowOlder: body.allowOlder === true,
                acceptIncomplete: body.acceptIncomplete === true,
                fetchImpl: setlistFetch(session, req),
            });
            return sendJson(res, 200, result);
        }
        if (req.method === "POST" && url.pathname === "/api/spotify/auth/start") {
            if (config.host === "web") return sendJson(res, 200, { authorizationUrl: "/auth/login" });
            return sendJson(res, 200, await startAuthorization());
        }
        if (req.method === "GET" && url.pathname === "/api/spotify/auth/status") {
            return sendJson(res, 200, { connected: Boolean(session.getTokens()) });
        }
        if (req.method === "POST" && url.pathname === "/api/spotify/search") {
            const body = await readJson(req);
            const title = String(body.title ?? "").trim();
            const artist = String(body.artist ?? "").trim();
            if (!title || title.length > 200 || artist.length > 200) {
                throw new Error("Track title is missing, or the title or artist is too long.");
            }
            if (onSpotifySearch) await onSpotifySearch({ session, req });
            const query = new URLSearchParams({
                q: `track:${title}${artist ? ` artist:${artist}` : ""}`,
                type: "track",
                limit: "5",
            });
            const result = await spotifyFetch(session, `/search?${query}`);
            if (!Array.isArray(result.tracks?.items)) throw new Error("Invalid Spotify search response.");
            return sendJson(res, 200, {
                tracks: result.tracks.items.map((track) => ({
                    id: track.id,
                    uri: track.uri,
                    title: track.name,
                    artists: track.artists?.map((item) => item.name) ?? [],
                    album: track.album?.name ?? "Unknown album",
                    albumType: track.album?.album_type ?? "",
                    releaseDate: track.album?.release_date ?? "",
                    disc: track.disc_number ?? 1,
                    track: track.track_number ?? 0,
                    durationMs: track.duration_ms,
                    image: track.album?.images?.[0]?.url ?? "",
                })),
            });
        }
        if (req.method === "POST" && url.pathname === "/api/spotify/playlist") {
            const body = await readJson(req);
            const name = String(body.name ?? "").trim();
            const mode = body.mode ?? "aggregate";
            if (body.playlistId !== undefined && body.playlistId !== "") {
                throw new Error("Updating an existing playlist is not supported.");
            }
            const tracks = body.tracks;
            if (!name || name.length > 100) throw new Error("Invalid playlist name.");
            if (mode !== "aggregate" && mode !== "exact") throw new Error("Invalid playlist mode.");
            if (!Array.isArray(tracks) || tracks.length < 1 || tracks.length > 1000) {
                throw new Error("The playlist must contain between 1 and 1,000 tracks.");
            }
            if (tracks.some((uri) => typeof uri !== "string" || !/^spotify:track:[A-Za-z0-9]{22}$/.test(uri))) {
                throw new Error("The selection contains an invalid Spotify URI.");
            }

            let playlist;
            try {
                playlist = await spotifyFetch(session, "/me/playlists", {
                    method: "POST",
                    body: JSON.stringify({
                        name,
                        description: mode === "exact"
                            ? "Concert setlist in performance order."
                            : "Spoiler-free concert preparation — setlist sorted by album.",
                        public: false,
                        collaborative: false,
                    }),
                });
                for (let offset = 0; offset < tracks.length; offset += 100) {
                    await spotifyFetch(session, `/playlists/${playlist.id}/items`, {
                        method: "POST",
                        body: JSON.stringify({ uris: tracks.slice(offset, offset + 100) }),
                    });
                }
            } catch (error) {
                throw new ApiError(
                    `Save interrupted: an empty or incomplete playlist may have been created. Check Spotify before retrying. ${errorMessage(error)}`,
                    error instanceof ApiError ? error.status : 400,
                    { reconnect: error instanceof ApiError && error.reconnect },
                );
            }
            return sendJson(res, 200, { url: `https://open.spotify.com/playlist/${playlist.id}` });
        }
        return sendJson(res, 404, { error: "Route not found." });
    }

    async function handle(req, res, url, session) {
        try {
            await route(req, res, url, session);
        } catch (error) {
            const headers = error instanceof ApiError && error.retryAfter ? { "Retry-After": String(error.retryAfter) } : {};
            sendJson(res, errorStatus(error), { error: errorMessage(error) }, headers);
        }
    }

    return { route, handle, refreshTokens, spotifyFetch, exchangeCode, buildAuthorizationUrl };
}
