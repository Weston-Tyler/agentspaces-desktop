// A phone may read only the scoped owner export. This listener has no owner routes.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { coordinator } from "./coordinator.mjs";
import { portableBrief } from "../ui/portable-brief.js";
const digest = (v) => createHash("sha256").update(v).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const denied = () =>
  fail(401, "Pairing expired or revoked. Create a new invitation on Desktop.");
export function httpsOrigin(value) {
  const u = new URL(value);
  if (u.protocol !== "https:" || !u.hostname || value !== u.origin)
    throw Error("Use an exact HTTPS origin without a path or credentials.");
  return u.origin;
}
export class MobilePairing {
  constructor(engine, origin) {
    this.e = engine;
    this.origin = origin ? httpsOrigin(origin) : null;
  }
  now() {
    return this.e.clock();
  }
  realm() {
    const p = this.e.workspace.index.profile,
      board =
        this.e.workBoard.group ??
        this.e.workBoard.view(null, { limit: 1 }).groupId;
    if (!p?.active || !p.id || !p.account || !board)
      fail(403, "Connect the workspace first.");
    return digest(JSON.stringify([board, p.id, p.account, this.origin]));
  }
  rows() {
    return (this.e.store.data.mobileBriefGrants ?? []).filter(
      (g) => g.expires > this.now(),
    );
  }
  save(rows) {
    const store = this.e.store,
      old = store.data.mobileBriefGrants;
    store.data.mobileBriefGrants = rows;
    try {
      store.save();
    } catch (e) {
      store.data.mobileBriefGrants = old;
      throw e;
    }
  }
  list() {
    if (!this.origin) return [];
    let realm;
    try {
      realm = this.realm();
    } catch {
      return [];
    }
    return this.rows()
      .filter((g) => g.realm === realm)
      .map(({ id, scope, state, expires }) => ({ id, scope, state, expires }));
  }
  revoke(id) {
    if (typeof id !== "string") throw Error("Select a phone.");
    const realm = this.realm();
    this.save(this.rows().filter((g) => g.id !== id || g.realm !== realm));
    return { revoked: true };
  }
  invite(scope) {
    if (!this.origin)
      throw Error("The private HTTPS mobile gateway is not configured.");
    if (!Array.isArray(scope?.repositories) || scope.repositories.length !== 1)
      throw Error("Choose one project or workstream before pairing.");
    coordinator(this.e, "brief", { scope });
    const rows = this.rows();
    if (rows.length >= 32) throw Error("Revoke an unused pairing first.");
    const code = secret(),
      id = randomUUID(),
      expires = this.now() + 300000;
    this.save([
      ...rows,
      {
        id,
        state: "invited",
        scope: structuredClone(scope),
        hash: digest(code),
        realm: this.realm(),
        expires,
      },
    ]);
    return { id, expires, invite: "AS1 " + this.origin + " " + code };
  }
  lookup(value, state) {
    if (typeof value !== "string" || !/^[-_A-Za-z0-9]{43}$/.test(value))
      denied();
    const g = this.rows().find(
      (r) => r.state === state && r.hash === digest(value),
    );
    if (!g || g.realm !== this.realm()) denied();
    return g;
  }
  exchange(code) {
    const g = this.lookup(code, "invited");
    coordinator(this.e, "brief", { scope: g.scope });
    const token = secret(),
      expires = this.now() + 30 * 86400000;
    this.save(
      this.rows().map((r) =>
        r.id === g.id
          ? { ...r, state: "paired", hash: digest(token), expires }
          : r,
      ),
    );
    return { token, expires };
  }
  read(token) {
    const g = this.lookup(token, "paired");
    let b;
    try {
      b = coordinator(this.e, "brief", { scope: g.scope });
    } catch {
      fail(403, "The selected workspace scope is unavailable.");
    }
    const out = portableBrief(b);
    if (Buffer.byteLength(out) > 256 * 1024)
      fail(413, "Choose a smaller workstream on Desktop.");
    return out;
  }
}
export function mobileHttp(service, draining = () => false) {
  // A fixed global request budget bounds projection work irrespective of proxy headers.
  let start = 0,
    count = 0;
  return (req, res) => {
    function send(status, data) {
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      });
      res.end(JSON.stringify(data));
    }
    try {
      const pair = req.url === "/v1/pair" && req.method === "POST",
        read = req.url === "/v1/brief" && req.method === "GET";
      if (!pair && !read)
        return send(404, { error: "Unknown mobile operation." });
      if (
        req.headers.origin ||
        req.headers.cookie ||
        req.headers["transfer-encoding"] ||
        Number(req.headers["content-length"] ?? 0) !== 0
      )
        return send(400, { error: "Invalid native request." });
      if (draining())
        return send(503, {
          error: "Companion is updating. Try again shortly.",
        });
      const now = Date.now();
      if (now - start >= 60000) {
        start = now;
        count = 0;
      }
      if (++count > 240)
        return send(429, {
          error: "Too many requests. Try again in a minute.",
        });
      const key = /^Bearer ([-_A-Za-z0-9]{43})$/.exec(
        req.headers.authorization ?? "",
      )?.[1];
      const result = pair
        ? service.exchange(key)
        : { brief: service.read(key) };
      send(200, result);
    } catch (e) {
      send(e.status ?? 503, {
        error: e.status ? e.message : "Mobile brief temporarily unavailable.",
      });
    }
  };
}
export async function startMobileGateway(service, port, draining) {
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw Error("Invalid mobile gateway port");
  const server = createServer(
    { headersTimeout: 5000, requestTimeout: 8000, maxHeaderSize: 4096 },
    mobileHttp(service, draining),
  );
  server.maxConnections = 32;
  server.keepAliveTimeout = 2000;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server;
}
