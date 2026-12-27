import { isIPv6 } from 'node:net';

/** The part of an address that stands for one client: the IPv4 address, or the first 64 bits of an IPv6 one. */
export function networkOf(ip: string): string | null {
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(ip); // includes IPv4-mapped IPv6
  if (v4) {
    const parts = v4.slice(1).map(Number);
    return parts.every((n) => n <= 255) ? parts.join('.') : null;
  }
  if (!isIPv6(ip)) return null;
  const [head = '', tail] = ip.split('::') as [string, string | undefined];
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const missing = 8 - left.length - right.length;
  const groups =
    tail === undefined
      ? left
      : [...left, ...Array<string>(Math.max(missing, 0)).fill('0'), ...right];
  if (groups.length !== 8) return null;
  return groups
    .slice(0, 4)
    .map((g) => g.toLowerCase().padStart(4, '0'))
    .join(':');
}

/**
 * The key a per-address limit counts on. One line or one server usually has a whole IPv6 /64 to itself, so counting
 * full addresses would give it a new allowance for each. A value that is no address is kept as it is: still one client.
 */
export const limitAddress = (ip: string): string => networkOf(ip.trim()) ?? ip;
