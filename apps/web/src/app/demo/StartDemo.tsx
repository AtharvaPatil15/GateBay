'use client';
import { useState } from 'react';

const MESSAGES: Record<string, string> = {
  demo_full: 'The demo is full right now. Try again in a little while.',
  demo_limit:
    'This address already has the most demos it may have. Use the one you have, or wait for it to expire.',
  demo_check_failed: 'The entry check did not pass. Try again.',
};

async function work(challenge: string, bits: number): Promise<string> {
  const enc = new TextEncoder();
  for (let n = 0; ; n++) {
    const nonce = n.toString(36);
    const h = new Uint8Array(
      await crypto.subtle.digest('SHA-256', enc.encode(`${challenge}:${nonce}`)),
    );
    let ok = true;
    for (let i = 0; i < bits; i++) {
      if ((h[i >> 3]! >> (7 - (i & 7))) & 1) {
        ok = false;
        break;
      }
    }
    if (ok) return nonce;
    if (n % 2000 === 0) await new Promise((r) => setTimeout(r, 0)); // let the page breathe
  }
}

/** Starts a sandbox: a short entry check done by the browser, then one request. */
export function StartDemo({ invite }: { invite?: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function start() {
    setBusy(true);
    setErr(null);
    try {
      let body: Record<string, string> = {};
      if (invite) body = { invite };
      else {
        const c = (await (await fetch('/api/demo/challenge')).json()) as {
          challenge: string;
          bits: number;
        };
        body = { challenge: c.challenge, nonce: await work(c.challenge, c.bits) };
      }
      const r = await fetch('/api/demo/sandboxes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = (await r.json()) as { next?: string; error?: { code: string } };
      if (!r.ok || !j.next) throw new Error(j.error?.code ?? 'internal');
      window.location.assign(j.next);
    } catch (e) {
      const code = e instanceof Error ? e.message : 'internal';
      setErr(MESSAGES[code] ?? 'Something went wrong. Try again.');
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="btn primary big start"
        type="button"
        onClick={() => void start()}
        disabled={busy}
      >
        {busy ? 'Setting up your building' : 'Start the demo'}
      </button>
      {err ? (
        <p className="msg err" role="alert" style={{ marginTop: 12 }}>
          {err}
        </p>
      ) : null}
    </>
  );
}
