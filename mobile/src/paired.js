// Pure native transport contract. Browser builds can read files but never store pairing secrets.
const secret = /^[A-Za-z0-9_-]{43}$/;
const key = "coordinator.read.v1";
export function originOf(value) {
  const u = new URL(value);
  if (u.protocol !== "https:" || !u.hostname || u.origin !== value)
    throw Error("An exact private HTTPS origin is required.");
  return u.origin;
}
export function invitation(text) {
  const parts = text.trim().split(/\s+/);
  if (parts.length !== 3 || parts[0] !== "AS1" || !secret.test(parts[2]))
    throw Error("Paste the complete private invitation from Desktop.");
  return { origin: originOf(parts[1]), code: parts[2] };
}
export function phoneClient({ vault, http, now = Date.now }) {
  async function load() {
    const p = await vault.get(key);
    if (!p) return null;
    if (
      !secret.test(p.token) ||
      p.expires <= now() ||
      !Number.isSafeInteger(p.expires)
    ) {
      await vault.remove(key);
      return null;
    }
    originOf(p.origin);
    return p;
  }
  async function request(origin, path, method, token) {
    let res;
    try {
      res = await http({
        url: originOf(origin) + path,
        method,
        headers: {
          Authorization: "Bearer " + token,
          Accept: "application/json",
        },
        disableRedirects: true,
        connectTimeout: 8000,
        readTimeout: 12000,
        responseType: "json",
      });
    } catch {
      throw Error(
        "Could not reach the private HTTPS gateway. Check your network, certificate and Desktop companion.",
      );
    }
    if (res.status !== 200)
      throw Object.assign(
        Error(
          {
            401: "Invitation or pairing expired or revoked.",
            403: "This project is no longer available.",
            413: "Choose a smaller workstream on Desktop.",
            429: "Too many requests. Try again in a minute.",
          }[res.status] ?? "The gateway could not complete this request.",
        ),
        { status: res.status },
      );
    return res.data;
  }
  return {
    load,
    forget: () => vault.remove(key),
    async pair(text) {
      const { origin, code } = invitation(text);
      const r = await request(origin, "/v1/pair", "POST", code);
      if (
        !secret.test(r?.token) ||
        !Number.isSafeInteger(r.expires) ||
        r.expires <= now()
      )
        throw Error("Invalid pairing response.");
      const p = { origin, token: r.token, expires: r.expires };
      await vault.set(key, p);
      return p;
    },
    async refresh(p) {
      let r;
      try {
        r = await request(p.origin, "/v1/brief", "GET", p.token);
      } catch (e) {
        if (e.status === 401) await vault.remove(key);
        throw e;
      }
      if (typeof r?.brief !== "string" || r.brief.length > 256 * 1024)
        throw Error("The gateway returned an unsupported brief.");
      return r.brief;
    },
  };
}
