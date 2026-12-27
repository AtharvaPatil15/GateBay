import { useEffect, useRef, useState } from 'react';
import type { Key, Lang } from './i18n';
import { qrReader, readPass, type PassEntry } from './qr';
import { say } from './types';

const LOOK_EVERY_MS = 150;

/** The camera view while a pass is scanned. The camera is on only as long as this is on the screen and in sight. */
export function PassScanner(props: {
  lang: Lang;
  found: (pass: PassEntry) => void;
  /** Closed by the guard or because the page was hidden; with a reason when the camera cannot be used. */
  close: (why?: Key) => void;
}) {
  const L = say(props.lang);
  const video = useRef<HTMLVideoElement>(null);
  const [notOurs, setNotOurs] = useState(false);
  // The newest callbacks, without starting the camera again each time the screen is drawn.
  const on = useRef(props);
  useEffect(() => {
    on.current = props;
  });

  useEffect(() => {
    let over = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hidden = () => {
      if (document.hidden) on.current.close();
    };
    document.addEventListener('visibilitychange', hidden);

    void (async () => {
      try {
        const reader = qrReader();
        reader.catch(() => undefined); // looked at below, after the camera
        if (!navigator.mediaDevices) throw new DOMException('', 'NotFoundError');
        const s = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        // Closed while the guard was still being asked for permission.
        if (over) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        const v = video.current!;
        v.srcObject = s;
        await v.play();
        const read = await reader;
        const look = async () => {
          const text = v.videoWidth > 0 ? await read(v).catch(() => null) : null;
          if (over) return;
          const pass = text === null ? null : readPass(text, location.origin);
          if (pass) return on.current.found(pass);
          if (text !== null) setNotOurs(true);
          timer = setTimeout(() => void look(), LOOK_EVERY_MS);
        };
        await look();
      } catch (e) {
        if (over) return;
        const name = (e as Error).name;
        on.current.close(
          name === 'NotAllowedError' || name === 'SecurityError'
            ? 'scanDenied'
            : name === 'NotFoundError' || name === 'OverconstrainedError'
              ? 'scanNoCamera'
              : 'scanFailed',
        );
      }
    })();

    return () => {
      over = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', hidden);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div className="gscan">
      <video ref={video} playsInline muted aria-label={L('scanView')} />
      <p className={notOurs ? 'ghint' : 'mut'} role="status">
        {L(notOurs ? 'scanNotPass' : 'scanHint')}
      </p>
      <button type="button" className="btn big wide" onClick={() => props.close()}>
        {L('scanStop')}
      </button>
    </div>
  );
}
