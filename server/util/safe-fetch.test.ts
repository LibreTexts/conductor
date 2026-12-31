import test, { mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import dns from "node:dns";
import { gzipSync } from "node:zlib";
import { BlockList, type AddressInfo } from "node:net";
import axios from "axios";
import { isPublicIP, safeFetch } from "./safe-fetch.js";

test("isPublicIP", () => {
  for (const ip of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1111"]) assert.equal(isPublicIP(ip), true, ip);
  for (const ip of [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "100.64.0.1", "0.0.0.0", "255.255.255.255",
    "169.254.169.254", "169.254.170.2", // AWS instance and container credentials
    "::1", "::", "fd00:ec2::254", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::7f00:1", "2002:7f00:1::", "not-an-ip",
  ]) assert.equal(isPublicIP(ip), false, ip);
});

test("never reaches a private address, however it is written", async (t) => {
  let hits = 0;
  const server = http.createServer((_req, res) => { hits += 1; res.end("secret"); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;

  for (const host of ["127.0.0.1", "localhost", "2130706433", "0x7f.1", "[::ffff:127.0.0.1]"])
    await assert.rejects(safeFetch(`http://${host}:${port}/`), /not a public address/, host);

  // A public-looking name with one private record.
  mock.method(dns, "lookup", (_h: string, _o: unknown, cb: Function) =>
    cb(null, [{ address: "8.8.8.8", family: 4 }, { address: "127.0.0.1", family: 4 }]));
  await assert.rejects(safeFetch(`http://books.example.org:${port}/`), /not a public address/);
  mock.restoreAll();

  assert.equal(hits, 0);
});

test("only http and https", async () => {
  for (const url of ["file:///etc/passwd", "data:text/plain,hi", "ftp://example.org/"])
    await assert.rejects(safeFetch(url), /Refusing to fetch/);
});

test("checks redirect targets and never uses a proxy", async () => {
  const request = mock.method(axios, "request", async () => ({ status: 204, statusText: "", headers: {}, data: "" }));
  assert.equal((await safeFetch("https://example.org/")).status, 204);
  const config = (request.mock.calls[0].arguments as any)[0];
  assert.equal(config.proxy, false);
  assert.throws(() => config.beforeRedirect({ hostname: "169.254.169.254" }), /not a public address/);
  config.beforeRedirect({ hostname: "example.org" });
  mock.restoreAll();
});

test("a real redirect to a private address is refused", async (t) => {
  let hits = 0;
  const secret = http.createServer((_req, res) => { hits += 1; res.end("secret"); });
  await new Promise<void>((r) => secret.listen(0, "127.0.0.1", r));
  const target = (host: string) => `http://${host}:${(secret.address() as AddressInfo).port}/`;
  const redirector = http.createServer((req, res) => {
    res.writeHead(302, { location: target(req.url === "/ip" ? "127.0.0.1" : "localhost") }).end();
  });
  await new Promise<void>((r) => redirector.listen(0, "127.0.0.1", r));
  t.after(() => { mock.restoreAll(); secret.close(); redirector.close(); });

  const { port } = redirector.address() as AddressInfo;
  const check = BlockList.prototype.check;
  for (const path of ["ip", "name"]) {
    // Treat the first hop as public, so the redirect is what gets refused.
    let first = true;
    mock.method(BlockList.prototype, "check", function (this: BlockList, ...args: any[]) {
      if (first) return (first = false);
      return (check as any).apply(this, args);
    });
    await assert.rejects(safeFetch(`http://127.0.0.1:${port}/${path}`), /not a public address/, path);
    assert.equal(first, false);
    mock.restoreAll();
  }
  assert.equal(hits, 0);
});

test("a small compressed response cannot expand without limit", async (t) => {
  const bomb = gzipSync(Buffer.alloc(101 * 1024 * 1024));
  const server = http.createServer((_req, res) => { res.writeHead(200, { "content-encoding": "gzip" }).end(bomb); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { mock.restoreAll(); server.close(); });
  assert.ok(bomb.length < 1024 * 1024);
  mock.method(BlockList.prototype, "check", () => false); // treat the test server as public
  await assert.rejects(safeFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`), /maxContentLength/);
});
