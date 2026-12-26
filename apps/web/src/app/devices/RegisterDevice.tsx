'use client';
import { useActionState } from 'react';
import { errorText } from '../../server/messages';
import { registerDeviceAction } from '../actions';

/** Registers a gate tablet. The key is shown once, here, and cannot be read again. */
export function RegisterDevice({ csrf }: { csrf: string }) {
  const [state, run, pending] = useActionState(registerDeviceAction, {});
  return (
    <div>
      <form action={run} className="row">
        <input type="hidden" name="csrf" value={csrf} />
        <div className="field">
          <label htmlFor="label">Device name</label>
          <input
            className="in"
            id="label"
            name="label"
            required
            maxLength={60}
            placeholder="Gate 1 tablet"
          />
        </div>
        <button className="btn primary wide" type="submit" disabled={pending}>
          Register device
        </button>
      </form>
      {state.error ? (
        <p className="msg err" role="alert">
          {errorText(state.error)}
        </p>
      ) : null}
      {state.key ? (
        <p className="msg ok" role="status">
          Device key, shown once: <code>{state.key}</code>
          <br />
          Enter it on the tablet&apos;s sign-in page under &quot;Guard on a gate tablet&quot;. It
          cannot be shown again.
        </p>
      ) : null}
    </div>
  );
}
