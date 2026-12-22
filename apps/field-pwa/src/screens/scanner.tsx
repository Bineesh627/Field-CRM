import { type FormEvent, useEffect, useRef, useState } from 'react';
import { codeReader } from '../media.js';
import { Alert, Button, Field, useI18n } from '../ui.js';

/** Reads a code with the camera, or takes it typed. Pictures from the camera are not kept. */
export function Scanner({ onCode }: { onCode: (code: string) => void }) {
  const { t } = useI18n();
  const [active, setActive] = useState(false);
  const [failed, setFailed] = useState(false);
  const [typed, setTyped] = useState('');
  const video = useRef<HTMLVideoElement>(null);
  const report = useRef(onCode);
  useEffect(() => {
    report.current = onCode;
  });

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let stream: MediaStream | undefined;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        const read = await codeReader();
        const screen = video.current;
        if (stopped || !screen) return;
        screen.srcObject = stream;
        await screen.play();
        while (!stopped) {
          const code = await read(screen).catch(() => null);
          if (code && !stopped) {
            setActive(false);
            report.current(code.trim());
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      } catch {
        if (!stopped) {
          setFailed(true);
          setActive(false);
        }
      } finally {
        if (stopped) stream?.getTracks().forEach((track) => track.stop());
      }
    })();
    return () => {
      stopped = true;
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [active]);

  const search = (event: FormEvent) => {
    event.preventDefault();
    if (typed.trim()) onCode(typed.trim());
  };
  return (
    <div>
      {active && (
        <>
          <video ref={video} className="camera" muted playsInline aria-label={t('scan.aim')} />
          <p className="hint">{t('scan.aim')}</p>
        </>
      )}
      {failed && <Alert tone="warn">{t('scan.noCamera')}</Alert>}
      <Button variant={active ? 'secondary' : 'primary'} onClick={() => { setFailed(false); setActive(!active); }}>
        {active ? t('scan.stop') : t('scan.start')}
      </Button>
      <form className="inline" onSubmit={search}>
        <Field label={t('scan.manual')} value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" />
        <Button type="submit" variant="secondary">{t('scan.search')}</Button>
      </form>
    </div>
  );
}
