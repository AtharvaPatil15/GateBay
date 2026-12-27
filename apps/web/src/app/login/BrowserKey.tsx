'use client';
import { useEffect, useRef } from 'react';
import { proofKey } from '../gate/offline';
import { publicKeyText } from '../gate/send';

/**
 * Signing in on a gate phone sends the public half of this browser's key along, so the session belongs to this browser
 * before its cookie exists (known issue 17). Nothing is made for people who sign in without a device key.
 */
export function BrowserKey() {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const form = field.current!.form!;
    let ready = false;
    const hold = (e: SubmitEvent) => {
      const device = form.elements.namedItem('deviceKey') as HTMLInputElement;
      if (ready || !device.value.trim()) {
        ready = false;
        return;
      }
      // Kept back until the key is there, then sent again as it was.
      e.preventDefault();
      e.stopPropagation();
      void proofKey()
        .then(publicKeyText)
        .then(
          (text) => (field.current!.value = text),
          () => (field.current!.value = 'none'), // no storage in this browser: the server says so in words
        )
        .then(() => {
          ready = true;
          form.requestSubmit();
        });
    };
    form.addEventListener('submit', hold, true);
    return () => form.removeEventListener('submit', hold, true);
  }, []);
  return <input ref={field} type="hidden" name="publicKey" />;
}
