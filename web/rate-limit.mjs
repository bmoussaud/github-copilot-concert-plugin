import { ApiError } from "../com.github.copilot/extensions/concert-playlist-canvas/concert-core.mjs";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// Fixed-window counters kept in memory, so every limit applies per replica.
export function createWindowCounter({ limit, windowMs, now = Date.now }) {
    const windows = new Map();
    function current(key) {
        const time = now();
        let entry = windows.get(key);
        if (!entry || entry.resetAt <= time) {
            if (windows.size > 10_000) {
                for (const [stale, value] of windows) if (value.resetAt <= time) windows.delete(stale);
            }
            entry = { count: 0, resetAt: time + windowMs };
            windows.set(key, entry);
        }
        return entry;
    }
    return {
        retryAfter(key) {
            const entry = current(key);
            return entry.count >= limit ? Math.max(1, Math.ceil((entry.resetAt - now()) / 1000)) : 0;
        },
        consume(key) { current(key).count++; },
    };
}

function positiveInteger(env, name, fallback) {
    const raw = env[name];
    if (raw === undefined || raw === "") return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive whole number.`);
    return value;
}

export function readLimits(env) {
    return {
        sessionHourly: positiveInteger(env, "SETLIST_SESSION_HOURLY", 60),
        sessionDaily: positiveInteger(env, "SETLIST_SESSION_DAILY", 200),
        ipDaily: positiveInteger(env, "SETLIST_IP_DAILY", 300),
        globalDaily: positiveInteger(env, "SETLIST_DAILY_BUDGET", 650),
        spotifySearchPerMinute: positiveInteger(env, "SPOTIFY_SEARCH_PER_MINUTE", 60),
    };
}

export function createLimiters(limits, { now = Date.now, onLimit = () => {} } = {}) {
    const setlistCounters = [
        ["session", createWindowCounter({ limit: limits.sessionHourly, windowMs: HOUR, now }), (ctx) => `s:${ctx.sid}`],
        ["session", createWindowCounter({ limit: limits.sessionDaily, windowMs: DAY, now }), (ctx) => `s:${ctx.sid}`],
        ["ip", createWindowCounter({ limit: limits.ipDaily, windowMs: DAY, now }), (ctx) => `i:${ctx.ip}`],
        ["global", createWindowCounter({ limit: limits.globalDaily, windowMs: DAY, now }), () => "global"],
    ];
    const spotifyCounter = createWindowCounter({ limit: limits.spotifySearchPerMinute, windowMs: 60_000, now });

    return {
        takeSetlistRequest(ctx) {
            for (const [scope, counter, keyOf] of setlistCounters) {
                const retryAfter = counter.retryAfter(keyOf(ctx));
                if (retryAfter) {
                    onLimit({ scope, kind: "setlist" });
                    throw new ApiError("Too many setlist.fm requests. Try again later.", 429, { retryAfter });
                }
            }
            for (const [, counter, keyOf] of setlistCounters) counter.consume(keyOf(ctx));
        },
        takeSpotifySearch(ctx) {
            const retryAfter = spotifyCounter.retryAfter(`s:${ctx.sid}`);
            if (retryAfter) {
                onLimit({ scope: "session", kind: "spotify" });
                throw new ApiError("Too many Spotify searches. Try again in a minute.", 429, { retryAfter });
            }
            spotifyCounter.consume(`s:${ctx.sid}`);
        },
    };
}

// The ACA ingress appends the address it received the connection from as the rightmost entry.
export function clientIp(req) {
    const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",").map((part) => part.trim()).filter(Boolean);
    return forwarded.at(-1) ?? req.socket?.remoteAddress ?? "unknown";
}
