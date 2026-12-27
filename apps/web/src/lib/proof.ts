/**
 * The text a gate phone signs for each call (known issue 17). Written once, for the page that signs it and the server
 * that checks it. The per-session token is part of it, so a signature made for one session is no use in another.
 */
export const proofText = (p: {
  csrf: string;
  method: string;
  /** With the query, as it is sent. */
  path: string;
  /** Milliseconds, by the server's clock. */
  at: number;
  /** SHA-256 of the body in hex; of nothing when there is no body. */
  bodyHash: string;
}): string => ['gatebay-proof-1', p.csrf, p.method, p.path, String(p.at), p.bodyHash].join('\n');

/** The header is `<time>.<signature>`. */
export const PROOF_HEADER = 'x-proof';
