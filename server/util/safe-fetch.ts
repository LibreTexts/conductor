/**
 * GET a URL that came from a user or a third party, without letting it reach our own network
 * (SSRF). The address is checked as the socket connects, so DNS that changes between a check
 * and the request cannot get around it. Redirects are checked too.
 */
import axios from "axios";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

const nonPublicV4 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) nonPublicV4.addSubnet(net, prefix, "ipv4");

// Public IPv6 is all in 2000::/3. Teredo and 6to4 sit inside it but can carry a private IPv4 address.
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const tunnelV6 = new BlockList();
tunnelV6.addSubnet("2001::", 32, "ipv6");
tunnelV6.addSubnet("2002::", 16, "ipv6");

export function isPublicIP(ip: string): boolean {
  if (isIP(ip) === 4) return !nonPublicV4.check(ip, "ipv4");
  return isIP(ip) === 6 && globalV6.check(ip, "ipv6") && !tunnelV6.check(ip, "ipv6");
}

// Far above any real chapter list or cover image. axios counts bytes after decompression.
const MAX_BYTES = 100 * 1024 * 1024;

const refuse = (host: string) => new Error(`Refusing to connect to ${host}: not a public address`);

/** Node skips `lookup` when the host is already an IP, so those need their own check. */
function assertNotPrivateIP(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicIP(host)) throw refuse(host);
}

const publicLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    if (!addresses.length || !addresses.every((a) => isPublicIP(a.address))) return callback(refuse(hostname), "", 0);
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

const httpAgent = new http.Agent({ lookup: publicLookup });
const httpsAgent = new https.Agent({ lookup: publicLookup });

export async function safeFetch(url: string, headers: Record<string, string> = {}): Promise<Response> {
  const { protocol, hostname } = new URL(url);
  if (protocol !== "http:" && protocol !== "https:") throw new Error(`Refusing to fetch a ${protocol} URL`);
  assertNotPrivateIP(hostname);

  const res = await axios.request<ArrayBuffer>({
    url,
    headers,
    httpAgent,
    httpsAgent,
    proxy: false, // a proxy would connect for us and skip the address check
    maxRedirects: 5,
    maxContentLength: MAX_BYTES,
    beforeRedirect: (options) => assertNotPrivateIP(options.hostname),
    responseType: "arraybuffer",
    signal: AbortSignal.timeout(30_000),
    validateStatus: () => true,
  });
  return new Response([204, 205, 304].includes(res.status) ? null : res.data, {
    status: res.status,
    statusText: res.statusText,
    headers: Object.entries(res.headers).map(([k, v]): [string, string] => [k, String(v)]),
  });
}
