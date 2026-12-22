import { invalid } from '@gatebay/shared';

/**
 * Names that can appear on a public link page must be plain in a demo sandbox: letters, digits, spaces and a few
 * marks (no full stop, so no web address), with no ':' '/' '@' or '<', so they cannot carry a link or an address (DEMO-9). Outside a sandbox the
 * normal rules apply and this does nothing.
 */
const PLAIN = /^[\p{L}\p{N}][\p{L}\p{N} &'()-]{0,59}$/u;
export function plainInSandbox(sandbox: boolean | undefined, value: string, code: string): void {
  if (sandbox && !PLAIN.test(value.trim())) throw invalid(code);
}
