import { describe, expect, it, vi } from "vitest";
import { HttpApi } from "@/data/http";
import { proxyToApi, type ProxyConfig } from "@/server/api-proxy";

const ID = "01a2ca97-2f75-7a4f-9c88-429b98076dbf";
const config: ProxyConfig = { origin: "http://api.test", webKey: "k".repeat(32), trustedIp: true };
const json = (body: unknown, status = 200, headers = {}) => Response.json(body, { status, headers });
type Sent = { url: string; init: RequestInit & { headers: Headers } };
const upstream = (reply: () => Response) => {
  const sent: Sent[] = [];
  const send = (async (url: string, init: Sent["init"]) => (sent.push({ url, init }), reply())) as unknown as typeof fetch;
  return { sent, send };
};
const ask = (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
  new Request(`https://carvolf.test/api/${path}`, { method, body, headers: { host: "carvolf.test", ...(method === "GET" ? {} : { origin: "https://carvolf.test" }), ...headers } });
const COOKIE = { cookie: "a=b; __Host-carvolf_customer=tok%2Ben" };

describe("the way to the API", () => {
  it("keeps the token in an HttpOnly cookie and out of the answer", async () => {
    const { send } = upstream(() => json({ data: { token: "tok+en", expiresAt: "x", state: "signed_in", customer: { email: "r@example.com", mobile: "9829012345", name: "R" } } }));
    for (const path of ["auth/verify", "auth/google"]) {
    const r = await proxyToApi(ask("POST", path, {}, "{}"), path, config, send);
    expect(await r.text()).not.toContain("tok");
    const cookie = r.headers.get("set-cookie")!;
    for (const part of ["__Host-carvolf_customer=tok%2Ben", "HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) expect(cookie).toContain(part);
    }
  });

  it("adds the token and the visitor's address, and passes nothing else on", async () => {
    const { sent, send } = upstream(() => json({ data: [] }));
    await proxyToApi(ask("GET", "vehicles", { ...COOKIE, "x-real-ip": "1.2.3.4", "x-carvolf-client-ip": "6.6.6.6", authorization: "Bearer mine" }), "vehicles", config, send);
    expect(sent[0].url).toBe("http://api.test/api/customer/v1/vehicles");
    expect(Object.fromEntries(sent[0].init.headers)).toEqual({ accept: "application/json", authorization: "Bearer tok+en", "x-carvolf-client-ip": "1.2.3.4", "x-carvolf-web-key": config.webKey });
    await proxyToApi(ask("GET", "vehicles", { ...COOKIE, "x-real-ip": "1.2.3.4" }), "vehicles", { ...config, trustedIp: false }, send);
    expect(sent[1].init.headers.has("x-carvolf-client-ip")).toBe(false);
  });

  it("refuses other sites, unknown paths, and calls without a sign-in", async () => {
    const { sent, send } = upstream(() => json({ data: null }));
    const go = (r: Request, path: string, c = config) => proxyToApi(r, path, c, send).then((x) => x.status);
    expect(await go(ask("DELETE", "me", { ...COOKIE, origin: "https://evil.test" }), "me")).toBe(403);
    expect(await go(ask("GET", "vehicles/../../v1/me", COOKIE), "vehicles/../../v1/me")).toBe(404);
    expect(await go(ask("POST", "vehicles/x/current", COOKIE), "vehicles/x/current")).toBe(404);
    expect(await go(ask("GET", "me"), "me")).toBe(401);
    expect(await go(ask("GET", "me", COOKIE), "me", { ...config, origin: undefined })).toBe(404);
    expect(sent).toHaveLength(0);
  });

  it("always signs out here, and clears an ended sign-in", async () => {
    const down = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
    const out = await proxyToApi(ask("POST", "auth/sign-out", COOKIE), "auth/sign-out", config, down);
    expect([out.status, out.headers.get("set-cookie")]).toEqual([200, expect.stringContaining("Max-Age=0")]);
    expect((await proxyToApi(ask("GET", "me", COOKIE), "me", config, down)).status).toBe(503);
    const ended = await proxyToApi(ask("GET", "me", COOKIE), "me", config, upstream(() => json({ error: { code: "unauthenticated", message: "Sign in again." } }, 401)).send);
    expect(ended.headers.get("set-cookie")).toContain("Max-Age=0");
  });
});

describe("HttpApi", () => {
  const booking = { garageId: ID, branchId: ID, vehicleId: ID, serviceIds: [ID], preferredTime: "2027-01-02T10:00" };

  it("reads who is signed in, and says when it can't", async () => {
    let reply = () => json({ data: { state: "needs_details", customer: { email: "a@example.com", mobile: null, name: null } } });
    const api = new HttpApi((async () => reply()) as unknown as typeof fetch);
    expect(api.session()).toBeNull();
    await api.reloadSession();
    expect(api.session()).toEqual({ state: "needs_details", customer: { email: "a@example.com", mobile: "", name: "" } });
    reply = () => json({ error: { message: "Down." } }, 503);
    await api.reloadSession();
    expect(api.session()).toEqual({ state: "unavailable", message: "Down." });
    reply = () => json({ error: { message: "Sign in again." } }, 401);
    await expect(api.vehicles()).rejects.toThrow("Sign in again.");
    expect(api.session()).toEqual({ state: "signed_out" });
  });

  it("reuses a booking's key only when its answer never came", async () => {
    const keys: string[] = [];
    const replies = [() => { throw new Error("offline"); }, () => json({ error: { message: "Closed." } }, 409), () => json({ data: { id: "a", problem: null } }, 201)];
    const api = new HttpApi((async (_: string, init: RequestInit) => (keys.push((init.headers as Record<string, string>)["idempotency-key"]), replies.shift()!())) as unknown as typeof fetch);
    await expect(api.requestAppointment(booking)).rejects.toMatchObject({ kind: "unavailable" });
    await expect(api.requestAppointment(booking)).rejects.toMatchObject({ kind: "rejected", message: "Closed." });
    expect(await api.requestAppointment(booking)).toEqual({ id: "a" });
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it("keeps the key while the first try is still being handled, so a third tap can't book twice", async () => {
    const keys: string[] = [];
    const replies = [() => json({ error: { code: "unavailable", message: "Slow." } }, 503), () => json({ error: { code: "request_in_progress", message: "Still sending." } }, 409), () => json({ data: { id: "a" } }, 201)];
    const api = new HttpApi((async (_: string, init: RequestInit) => (keys.push((init.headers as Record<string, string>)["idempotency-key"]), replies.shift()!())) as unknown as typeof fetch);
    await expect(api.requestAppointment(booking)).rejects.toThrow("Slow.");
    await expect(api.requestAppointment(booking)).rejects.toThrow("Still sending.");
    await api.requestAppointment(booking);
    expect(new Set(keys).size).toBe(1);
  });

  it("asks for the session once, when the first screen subscribes", () => {
    const send = vi.fn(async () => json({ data: { state: "signed_in", customer: { email: "r@example.com", mobile: "1", name: "R" } } }));
    const api = new HttpApi(send as unknown as typeof fetch);
    api.subscribe(() => {});
    api.subscribe(() => {});
    expect(send).toHaveBeenCalledTimes(1);
  });
});
