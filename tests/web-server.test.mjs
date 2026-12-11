import assert from "node:assert/strict";
import test from "node:test";
import { createWebServer } from "../web/server.mjs";
import { createSealer } from "../web/session.mjs";

const ORIGIN = "https://concert.example.test";
const SECRET = Buffer.alloc(32, 7).toString("base64");
const SETLIST_KEY = "setlist-key-SENTINEL";
const BASE_ENV = {
    SETLISTFM_API_KEY: SETLIST_KEY,
    SESSION_SECRET: SECRET,
    SPOTIFY_CLIENT_ID: "client-id",
    PUBLIC_BASE_URL: ORIGIN,
};
const SENTINELS = ["Sentinel Artist ZQX", "Sentinel Song QJX", "Sentinel Playlist WVK"];
const ARTIST_MBID = "2b1c601f-4c4c-4654-959e-2d243a4d4eab";

function fakeUpstream() {
    const state = { refreshes: 0, issued: 0, authorizations: [], playlistCalls: [], setlistCalls: 0 };
    state.fetchImpl = async (url, options = {}) => {
        if (url.startsWith("https://accounts.spotify.com/api/token")) {
            const body = new URLSearchParams(String(options.body));
            if (body.get("grant_type") === "authorization_code") {
                if (body.get("code") === "forbidden-code") return new Response("{}", { status: 400 });
                state.issued++;
                return Response.json({ access_token: `access-${state.issued}-${"a".repeat(250)}`, refresh_token: `refresh-${state.issued}-${"r".repeat(120)}`, expires_in: 3600 });
            }
            if (body.get("refresh_token") === "dead") return Response.json({ error: "invalid_grant" }, { status: 400 });
            state.refreshes++;
            await new Promise((resolve) => setTimeout(resolve, 20));
            return Response.json({ access_token: `refreshed-${state.refreshes}`, expires_in: 3600 });
        }
        if (url.startsWith("https://api.spotify.com/v1/")) {
            state.authorizations.push(options.headers.Authorization);
            const path = url.slice("https://api.spotify.com/v1".length);
            if (path.startsWith("/search")) {
                return Response.json({ tracks: { items: [{ id: "t1", uri: "spotify:track:0123456789012345678901", name: SENTINELS[1], artists: [{ name: SENTINELS[0] }], album: { name: "Album" } }] } });
            }
            state.playlistCalls.push({ path, body: JSON.parse(options.body) });
            return Response.json({ id: "createdplaylist" }, { status: 201 });
        }
        if (url.startsWith("https://api.setlist.fm/")) {
            state.setlistCalls++;
            return Response.json({ artist: [{ mbid: ARTIST_MBID, name: SENTINELS[0] }], total: 1 });
        }
        throw new Error(`Unexpected upstream ${url}`);
    };
    return state;
}

async function startServer(envOverrides = {}) {
    const upstream = fakeUpstream();
    const logs = [];
    const log = {
        request: (entry) => logs.push(JSON.stringify(entry)),
        event: (entry) => logs.push(JSON.stringify(entry)),
    };
    const { server } = createWebServer({ env: { ...BASE_ENV, ...envOverrides }, fetchImpl: upstream.fetchImpl, log });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    async function call(path, { method = "GET", body, cookie, origin = method === "POST" ? ORIGIN : undefined, headers = {} } = {}) {
        return fetch(`${base}${path}`, {
            method,
            redirect: "manual",
            headers: {
                ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
                ...(origin ? { Origin: origin } : {}),
                ...(cookie ? { Cookie: cookie } : {}),
                ...headers,
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    }
    return { server, upstream, logs, call, close: () => new Promise((resolve) => server.close(resolve)) };
}

function cookieFrom(response, name) {
    const header = response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`));
    return header ? header.split(";")[0] : null;
}

async function signIn(app) {
    const login = await app.call("/auth/login");
    assert.equal(login.status, 302);
    const location = new URL(login.headers.get("location"));
    assert.equal(location.origin, "https://accounts.spotify.com");
    assert.equal(location.searchParams.get("redirect_uri"), `${ORIGIN}/auth/callback`);
    assert.equal(location.searchParams.get("scope"), "playlist-modify-private");
    assert.equal(location.searchParams.get("code_challenge_method"), "S256");
    const oauth = cookieFrom(login, "__Host-oauth");
    assert.match(login.headers.getSetCookie()[0], /HttpOnly; Secure; SameSite=Lax; Max-Age=600/);
    const callback = await app.call(`/auth/callback?code=ok&state=${location.searchParams.get("state")}`, { cookie: oauth });
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get("location"), "/");
    assert.ok(callback.headers.getSetCookie().some((value) => value.startsWith("__Host-oauth=;")));
    const session = cookieFrom(callback, "__Host-session");
    assert.ok(session);
    return session;
}

function sealedSession(tokens) {
    const now = Date.now();
    const value = createSealer(SECRET).seal("__Host-session", {
        v: 1, sid: "sid-test", authorizedAt: now, issuedAt: now, ...tokens,
    });
    return `__Host-session=${value}`;
}

test("the web server refuses to start without required configuration and never echoes values", () => {
    for (const name of Object.keys(BASE_ENV)) {
        const env = { ...BASE_ENV, [name]: "" };
        assert.throws(() => createWebServer({ env }), (error) => error.message.includes(name)
            && !error.message.includes(SETLIST_KEY) && !error.message.includes(SECRET));
    }
    assert.throws(() => createWebServer({ env: { ...BASE_ENV, SESSION_SECRET: "short" } }), /at least 32 bytes/);
    assert.throws(() => createWebServer({ env: { ...BASE_ENV, PUBLIC_BASE_URL: "http://example.com" } }), /https origin/);
});

test("the page and health check carry the security headers", async () => {
    const app = await startServer();
    try {
        const page = await app.call("/");
        assert.equal(page.status, 200);
        assert.match(await page.text(), /Setlist → Playlist/);
        const csp = page.headers.get("content-security-policy");
        for (const directive of ["frame-ancestors 'none'", "form-action 'self'", "base-uri 'none'", "connect-src 'self'"]) {
            assert.ok(csp.includes(directive), directive);
        }
        assert.equal(page.headers.get("strict-transport-security"), "max-age=31536000");
        assert.equal(page.headers.get("referrer-policy"), "no-referrer");
        assert.equal(page.headers.get("x-content-type-options"), "nosniff");
        assert.equal(page.headers.get("cache-control"), "no-store");
        assert.equal((await app.call("/healthz")).status, 200);
    } finally {
        await app.close();
    }
});

test("setlist routes require a session, foreign origins are rejected and status leaks no secret", async () => {
    const app = await startServer();
    try {
        const gated = await app.call("/api/artists/search", { method: "POST", body: { name: "Example" } });
        assert.equal(gated.status, 401);
        assert.equal((await gated.json()).error, "Connect your Spotify account first.");
        assert.equal(app.upstream.setlistCalls, 0);
        assert.equal((await app.call("/api/setlists", { method: "POST", body: {}, origin: "https://evil.example" })).status, 403);
        assert.equal((await app.call("/api/setlists", { method: "POST", body: {}, origin: null })).status, 403);
        assert.equal((await app.call("/auth/logout", { method: "POST", body: {}, origin: "https://evil.example" })).status, 403);
        const status = await app.call("/api/status");
        const text = await status.text();
        assert.equal(JSON.parse(text).host, "web");
        assert.equal(JSON.parse(text).spotifyConnected, false);
        assert.ok(!text.includes(SETLIST_KEY) && !text.includes(SECRET));
    } finally {
        await app.close();
    }
});

test("a signed-in user searches and creates a private playlist in two batches without spoilers in logs", async () => {
    const app = await startServer();
    try {
        const session = await signIn(app);
        assert.ok(session.length < 4096, `cookie is ${session.length} bytes`);
        const artists = await app.call("/api/artists/search", { method: "POST", body: { name: SENTINELS[0] }, cookie: session });
        assert.equal(artists.status, 200);
        assert.equal((await artists.json()).artists[0].name, SENTINELS[0]);
        assert.ok(cookieFrom(artists, "__Host-session"), "sliding expiry re-issues the cookie");
        const search = await app.call("/api/spotify/search", { method: "POST", body: { title: SENTINELS[1], artist: SENTINELS[0] }, cookie: session });
        assert.equal((await search.json()).tracks[0].title, SENTINELS[1]);
        const tracks = Array.from({ length: 101 }, () => "spotify:track:0123456789012345678901");
        const saved = await app.call("/api/spotify/playlist", { method: "POST", body: { name: SENTINELS[2], tracks }, cookie: session });
        assert.equal(saved.status, 200);
        assert.equal(app.upstream.playlistCalls[0].path, "/me/playlists");
        assert.equal(app.upstream.playlistCalls[0].body.public, false);
        assert.deepEqual(app.upstream.playlistCalls.slice(1).map((call) => call.body.uris.length), [100, 1]);
        const output = app.logs.join("\n");
        for (const secret of [...SENTINELS, "access-1", "refresh-1", session.split("=")[1], SETLIST_KEY, "code=ok"]) {
            assert.ok(!output.includes(secret), `log leaked ${secret.slice(0, 20)}`);
        }
        assert.ok(app.logs.some((line) => line.includes("\"auth.callback.ok\"")));
        assert.ok(app.logs.some((line) => line.includes("\"route\":\"/api/spotify/playlist\"")));
    } finally {
        await app.close();
    }
});

test("two browsers keep separate sessions, tampering signs out and logout clears the cookie", async () => {
    const app = await startServer();
    try {
        const first = await signIn(app);
        const second = await signIn(app);
        await app.call("/api/spotify/search", { method: "POST", body: { title: "x" }, cookie: first });
        await app.call("/api/spotify/search", { method: "POST", body: { title: "x" }, cookie: second });
        assert.match(app.upstream.authorizations[0], /^Bearer access-1-/);
        assert.match(app.upstream.authorizations[1], /^Bearer access-2-/);
        const value = first.split("=")[1];
        const tampered = `__Host-session=${value.slice(0, -2)}${value.endsWith("AA") ? "BB" : "AA"}`;
        const status = await app.call("/api/status", { cookie: tampered });
        assert.equal(status.status, 200);
        assert.equal((await status.json()).spotifyConnected, false);
        assert.ok(status.headers.getSetCookie().some((header) => /^__Host-session=;.*Max-Age=0/.test(header)));
        const logout = await app.call("/auth/logout", { method: "POST", body: {}, cookie: second });
        assert.equal(logout.status, 200);
        assert.ok(logout.headers.getSetCookie().some((header) => /^__Host-session=;.*Max-Age=0/.test(header)));
    } finally {
        await app.close();
    }
});

test("setlist budgets use the rightmost forwarded address and answer 429 with Retry-After", async () => {
    const app = await startServer({ SETLIST_IP_DAILY: "1" });
    try {
        const session = await signIn(app);
        const search = (forwarded) => app.call("/api/artists/search", {
            method: "POST", body: { name: "Example" }, cookie: session, headers: { "X-Forwarded-For": forwarded },
        });
        assert.equal((await search("1.1.1.1, 9.9.9.9")).status, 200);
        const limited = await search("5.5.5.5, 9.9.9.9");
        assert.equal(limited.status, 429);
        assert.ok(Number(limited.headers.get("retry-after")) > 0);
        assert.equal((await limited.json()).error, "Too many setlist.fm requests. Try again later.");
        assert.equal((await search("9.9.9.9, 8.8.8.8")).status, 200);
        assert.equal(app.upstream.setlistCalls, 2);
        assert.ok(app.logs.some((line) => line.includes("\"ratelimit.hit\"")));
    } finally {
        await app.close();
    }
});

test("an expired refresh token signs out and parallel expired requests share one refresh", async () => {
    const app = await startServer();
    try {
        const dead = sealedSession({ accessToken: "stale", refreshToken: "dead", expiresAt: 0 });
        const expired = await app.call("/api/spotify/search", { method: "POST", body: { title: "x" }, cookie: dead });
        assert.equal(expired.status, 401);
        assert.match((await expired.json()).error, /expired\. Reconnect/);
        assert.ok(expired.headers.getSetCookie().some((header) => /^__Host-session=;.*Max-Age=0/.test(header)));

        const live = sealedSession({ accessToken: "stale", refreshToken: "live", expiresAt: 0 });
        const results = await Promise.all([1, 2, 3].map(() =>
            app.call("/api/spotify/search", { method: "POST", body: { title: "x" }, cookie: live })));
        assert.deepEqual(results.map((response) => response.status), [200, 200, 200]);
        assert.equal(app.upstream.refreshes, 1);
        assert.ok(app.upstream.authorizations.every((value) => value === "Bearer refreshed-1"));
    } finally {
        await app.close();
    }
});

test("a non-allowlisted account sees a clear message after the code exchange is rejected", async () => {
    const app = await startServer();
    try {
        const login = await app.call("/auth/login");
        const state = new URL(login.headers.get("location")).searchParams.get("state");
        const callback = await app.call(`/auth/callback?code=forbidden-code&state=${state}`, { cookie: cookieFrom(login, "__Host-oauth") });
        assert.equal(callback.status, 403);
        assert.match(await callback.text(), /not authorized for this app/);
        const replay = await app.call(`/auth/callback?code=ok&state=${state}`);
        assert.equal(replay.status, 400);
    } finally {
        await app.close();
    }
});

test("a malformed request target gets 400 and the server keeps serving", async () => {
    const { server, call, close } = await startServer();
    try {
        const { connect } = await import("node:net");
        const raw = await new Promise((resolve, reject) => {
            const socket = connect(server.address().port, "127.0.0.1", () => socket.write("GET //[x HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"));
            let data = "";
            socket.on("data", (chunk) => { data += chunk; });
            socket.on("end", () => resolve(data));
            socket.on("error", reject);
        });
        assert.match(raw, /^HTTP\/1\.1 400 /);
        assert.equal((await call("/healthz")).status, 200);
    } finally {
        await close();
    }
});
