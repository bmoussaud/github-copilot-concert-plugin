const FORBIDDEN = { status: 403, error: "Request origin is not authorized." };

function rejectNonJsonPost(req) {
    if (req.method === "POST" && !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
        return { status: 415, error: "Request body must be JSON." };
    }
    return null;
}

// `expected` is either the loopback port of the canvas server or `{ publicOrigin }` for the web host.
export function rejectUntrustedRequest(req, expected) {
    if (typeof expected === "object" && expected !== null) {
        const origin = new URL(expected.publicOrigin).origin;
        if (req.headers.origin !== undefined && req.headers.origin !== origin) return FORBIDDEN;
        if (req.method === "POST" && req.headers.origin !== origin) return FORBIDDEN;
        return rejectNonJsonPost(req);
    }
    const host = `127.0.0.1:${expected}`;
    const origin = `http://${host}`;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) {
        return FORBIDDEN;
    }
    if (req.method === "POST" && req.headers.origin !== origin) return FORBIDDEN;
    return rejectNonJsonPost(req);
}
