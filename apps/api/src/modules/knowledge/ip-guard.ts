import { BlockList, isIP } from 'node:net';

/**
 * Destinations the URL importer must never reach (SSRF). Built once; pure
 * lookups afterwards. Includes every private, loopback, link-local, CGNAT,
 * multicast, reserved, documentation and cloud-metadata range.
 */
// Separate lists: Node's BlockList matches IPv4 input against IPv6 rules via
// the IPv4-mapped form, so a single list with `::ffff:0:0/96` would block
// every IPv4 address.
const BLOCKED_V4_LIST = new BlockList();
const BLOCKED_V6_LIST = new BlockList();

const BLOCKED_V4: readonly [string, number][] = [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local + cloud metadata (169.254.169.254)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast 255.255.255.255
];

const BLOCKED_V6: readonly [string, number][] = [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['::', 96], // IPv4-compatible (deprecated)
  ['::ffff:0:0', 96], // IPv4-mapped — never legitimate from public DNS
  ['64:ff9b::', 96], // NAT64 (embeds an IPv4 address)
  ['64:ff9b:1::', 48], // local-use NAT64
  ['100::', 64], // discard-only
  ['2001::', 32], // Teredo (embeds an IPv4 address)
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 (embeds an IPv4 address)
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // multicast
];

for (const [net, prefix] of BLOCKED_V4) BLOCKED_V4_LIST.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of BLOCKED_V6) BLOCKED_V6_LIST.addSubnet(net, prefix, 'ipv6');

/** Strips IPv6 brackets and a zone id (`fe80::1%eth0`). */
function normalizeAddress(address: string): string {
  const unbracketed =
    address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address;
  const zone = unbracketed.indexOf('%');
  return zone === -1 ? unbracketed : unbracketed.slice(0, zone);
}

/**
 * `true` when the address is not a valid IP literal or falls in any blocked
 * range. Fail-closed: anything unparsable is treated as blocked.
 */
export function isBlockedAddress(address: string): boolean {
  const ip = normalizeAddress(address);
  const family = isIP(ip);
  if (family === 4) return BLOCKED_V4_LIST.check(ip, 'ipv4');
  if (family === 6) return BLOCKED_V6_LIST.check(ip, 'ipv6');
  return true;
}

/** `true` when `host` (as found in `URL.hostname`) is an IPv4 / IPv6 literal. */
export function isIpLiteral(host: string): boolean {
  return isIP(normalizeAddress(host)) !== 0;
}
