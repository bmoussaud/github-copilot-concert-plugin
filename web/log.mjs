const ROUTES = new Set([
    "/", "/healthz", "/auth/login", "/auth/callback", "/auth/logout",
    "/api/status", "/api/artists/search", "/api/setlists", "/api/spotify/auth/start",
    "/api/spotify/auth/status", "/api/spotify/search", "/api/spotify/playlist",
]);
const EVENT_FIELDS = ["event", "route", "status", "scope", "kind", "errorClass", "port"];

export function routeTemplate(pathname) {
    return ROUTES.has(pathname) ? pathname : "other";
}

// Only allow-listed, non-content fields ever reach the output stream.
export function createLogger(write = (line) => process.stdout.write(`${line}\n`)) {
    return {
        request({ reqId, method, route, status, durationMs }) {
            write(JSON.stringify({ ts: new Date().toISOString(), reqId, method, route, status, durationMs }));
        },
        event(fields) {
            const entry = { ts: new Date().toISOString() };
            for (const key of EVENT_FIELDS) if (fields[key] !== undefined) entry[key] = fields[key];
            write(JSON.stringify(entry));
        },
    };
}
