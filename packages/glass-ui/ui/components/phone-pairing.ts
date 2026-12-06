import { useEffect, useState } from 'preact/hooks';
import { backend } from '../backend.js';
import { getState } from '../store.js';
import { html } from '../html.js';
import { Button } from './button.js';

interface PairingLink {
  link: string;
  qr: string;
  expiresAt: number;
}

export function PairPhone() {
  const [busy, setBusy] = useState(false);
  const [pairing, setPairing] = useState<PairingLink>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!pairing) return;
    const timer = setTimeout(
      () => {
        setPairing(undefined);
        setError('This pairing link has expired. Pair your phone again');
      },
      Math.max(0, pairing.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [pairing]);
  const start = async () => {
    setBusy(true);
    setError('');
    setPairing(undefined);
    try {
      const token = getState().snapshot?.focusToken;
      if (!token) {
        setError('Reload the glass, then try again');
        return;
      }
      const reply = await backend().request<{ ok: boolean; reason?: string } & Partial<PairingLink>>('run-pair-start', {}, token);
      const { link, qr, expiresAt } = reply.body;
      if (reply.ok && link && qr && expiresAt) setPairing({ link, qr, expiresAt });
      else setError(reply.body.reason ?? 'Pairing could not start. Try again');
    } catch {
      setError('Pairing could not start. Try again');
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="runfoot"><${Button} disabled=${busy} onClick=${() => void start()}>Pair a phone<//>
    ${busy && html`<p role="status">Enter your Mac password to pair a phone</p>`}
    ${pairing && html`<div role="status"><h3>Scan with your phone</h3><img src=${pairing.qr} width="256" height="256" alt="Phone pairing QR code" /><p><a href=${pairing.link}>Open pairing link</a></p><p class="dim">Expires in 5 minutes</p></div>`}
    ${error && html`<p class="bad" role="alert">${error}</p>`}
  </div>`;
}
