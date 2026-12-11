import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { HttpError, json } from './api.js';
import { appCanMakePasskeys, pairInBrowser } from './app-passkeys.js';
import { html } from './common.js';
import logo from '../../../../docs/assets/favicon.png';
import { Button } from '../../../../packages/glass-ui/ui/components/button.js';
import { PHONE_PAIRING_REQUEST_MS, phonePairingSignedText } from '../../../../packages/core/src/backend-model.js';

type Step = 'ready' | 'approving' | 'working' | 'paired' | 'failed' | 'unusable' | 'unsupported' | 'app-unavailable' | 'refused';
interface PairingBoat { boat: string; name: string }
interface PairingReply { ok?: boolean; reason?: string; challenge?: string; rpId?: string; pair?: string }

const b64u = (bytes: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const fromB64u = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

const RELAY_WAIT_MS = 60_000;

async function relay(boat: string, kind: string, payload: unknown, waitMs = RELAY_WAIT_MS): Promise<{ status: number; body: PairingReply }> {
  const id = crypto.randomUUID();
  const post = () =>
    fetch('/api/glass/mirror/relay', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, boat, write: { kind, payload } }),
    });
  let response = await post();
  const deadline = Date.now() + waitMs;
  while (response.status === 202 && Date.now() < deadline) response = await post();
  if (response.status === 202) return { status: 504, body: { ok: false, reason: "The boat didn't answer. Check that it's on, then try again." } };
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

export function PasskeyPairing({ signedOut }: { signedOut: (status: 401 | 403) => void }) {
  const params = new URLSearchParams(location.search);
  const [boatName, setBoatName] = useState(params.get('boat')?.trim() ?? '');
  const [boats, setBoats] = useState<PairingBoat[]>([]);
  const pairLink = params.get('pair')?.trim() ?? '';
  const supported = typeof window.PublicKeyCredential === 'function' && !!navigator.credentials?.create;
  const [step, setStep] = useState<Step>(pairLink && !boatName ? 'unusable' : supported ? 'ready' : 'unsupported');
  const [reason, setReason] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const waiting = step === 'working' || step === 'approving';
  useEffect(() => {
    void json<{ boats?: PairingBoat[] }>('/api/glass/mirror').then(({ boats }) => {
      setBoats(boats ?? []);
      if (!boatName && boats?.length) setBoatName(boats[0]!.name);
    }).catch((error) => {
      if (error instanceof HttpError && (error.status === 401 || error.status === 403)) signedOut(error.status);
    });
    void appCanMakePasskeys().then((available) => {
      if (!available) setStep((current) => (current === 'ready' || current === 'unsupported' ? 'app-unavailable' : current));
    });
  }, []);

  const COPY: Record<Step, { title: string; detail?: string }> = {
    ready: { title: boatName ? `Pair this phone with ${boatName}` : 'Pair this phone', detail: pairLink ? 'Make a passkey to run cards from this phone' : 'Approve the request with your Mac password, then make a passkey on this phone' },
    approving: { title: 'Waiting for your Mac', detail: 'Enter your Mac password to approve this phone' },
    working: { title: 'Waiting for your passkey…' },
    paired: { title: 'This phone is paired', detail: `It can now run cards on ${boatName}` },
    failed: { title: "Pairing didn't finish", detail: reason || 'Try again, or run lobstah run passkey add --hosted on the Mac for a new link' },
    unusable: { title: "This pairing link doesn't work", detail: 'Run lobstah run passkey add --hosted on the Mac for a new link' },
    unsupported: { title: "This browser can't make passkeys", detail: 'Open the link in Safari or Chrome' },
    'app-unavailable': { title: 'Pair in your browser', detail: "Passkeys don't work in this app on this phone. Pair and run cards in your browser instead" },
    refused: { title: 'Not approved' },
  };
  useLayoutEffect(() => {
    document.title = `${COPY[step].title} · lobstah spyglass`;
    if (!waiting) heading.current?.focus({ preventScroll: true });
  }, [step]);

  const fail = (why: string) => {
    setReason(why);
    setStep('failed');
  };

  const start = async () => {
    if (waiting) return;
    let approvalPending = !pairLink;
    setStep(pairLink ? 'working' : 'approving');
    try {
      const { boats } = await json<{ boats?: PairingBoat[] }>('/api/glass/mirror');
      const boat = boats?.find((b) => b.name === boatName)?.boat;
      if (!boat) return fail(`${boatName} isn't mirroring to this glass. Check that it's on, then try again`);
      let pair = pairLink;
      let phone: CryptoKeyPair | undefined;
      if (!pair) {
        phone = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
        const approved = await relay(boat, 'run-pair-request', { publicKey: b64u(await crypto.subtle.exportKey('spki', phone.publicKey)) }, PHONE_PAIRING_REQUEST_MS);
        if (approved.status !== 201 || !approved.body.pair) {
          if (approved.status === 429) return fail('Too many pairing requests. Try again in 15 minutes');
          setStep('refused');
          return;
        }
        pair = approved.body.pair;
        approvalPending = false;
        setStep('working');
      }
      const proof = async (action: 'challenge' | 'register', registration?: unknown): Promise<{ signature?: string }> => phone
        ? { signature: b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, phone.privateKey, new TextEncoder().encode(phonePairingSignedText(pair, action, registration)))) }
        : {};
      const asked = await relay(boat, 'run-pair-challenge', { pair, ...await proof('challenge') });
      if (asked.status !== 200 || !asked.body.challenge || !asked.body.rpId) return pairLink ? fail(asked.body.reason ?? "The boat couldn't start pairing. Try again") : setStep('refused');
      const created = (await navigator.credentials.create({
        publicKey: {
          rp: { id: asked.body.rpId, name: 'lobstah glass' },
          user: { id: crypto.getRandomValues(new Uint8Array(16)), name: `run cards on ${boatName}`, displayName: `lobstah run cards on ${boatName}` },
          challenge: fromB64u(asked.body.challenge),
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
          attestation: 'none',
          timeout: 120_000,
        },
      })) as PublicKeyCredential | null;
      if (!created) return fail('No passkey was made. Try again');
      const response = created.response as AuthenticatorAttestationResponse;
      const publicKey = response.getPublicKey();
      if (!publicKey) return fail("This passkey can't be used here. Try again with Face ID or Touch ID");
      const registration = {
        credentialId: b64u(created.rawId),
        clientDataJSON: b64u(response.clientDataJSON),
        authenticatorData: b64u(response.getAuthenticatorData()),
        publicKey: b64u(publicKey),
        alg: response.getPublicKeyAlgorithm(),
      };
      const stored = await relay(boat, 'run-pair-register', { pair, registration, ...await proof('register', registration) });
      if (stored.status !== 201) return pairLink ? fail(stored.body.reason ?? "The boat didn't take the passkey. Try again") : setStep('refused');
      setStep('paired');
    } catch (e) {
      if (e instanceof HttpError && (e.status === 401 || e.status === 403)) return signedOut(e.status);
      if (approvalPending) setStep('refused');
      else fail(e instanceof DOMException && e.name === 'NotAllowedError' ? 'No passkey was made. Try again' : 'Something went wrong. Try again');
    }
  };

  const copy = COPY[step];
  const body =
    step === 'ready'
      ? html`${!pairLink && html`<label class="auth-consent-access">Mac <select aria-label="Mac" value=${boatName} onChange=${(event: Event) => setBoatName((event.currentTarget as HTMLSelectElement).value)}>${boats.map((boat) => html`<option value=${boat.name}>${boat.name}</option>`)}</select></label>`}<div class="auth-consent-actions"><${Button} disabled=${!boatName} variant="primary" size="lg" class="auth-consent-primary" onClick=${() => void start()}>${pairLink ? 'Make a passkey' : 'Request pairing'}<//></div>`
      : step === 'failed' || step === 'refused'
        ? html`<div class="auth-consent-actions"><${Button} variant="primary" size="lg" class="auth-consent-primary" onClick=${() => void start()}>Try again<//></div>`
        : step === 'app-unavailable'
          ? html`<div class="auth-consent-actions"><${Button} variant="primary" size="lg" class="auth-consent-primary" onClick=${() => void pairInBrowser()}>Open in your browser<//></div>`
          : step === 'paired'
            ? html`<a class="auth-consent-link" href="/">Open the glass</a>`
            : null;
  return html`<div class="auth-shell"><header class="auth-brand"><img src=${logo} width="64" height="64" alt="Lobstah lobster and star" /><b>lobstah spyglass</b></header><main class="auth-main auth-consent-main"><section class="auth-card auth-consent-card auth-pairing" aria-labelledby="auth-title" aria-busy=${waiting}><div class="auth-card-body"><h2 id="auth-title" ref=${heading} tabindex="-1" role=${waiting ? 'status' : undefined}>${copy.title}</h2>${copy.detail && html`<p id="auth-detail" class="auth-detail">${copy.detail}</p>`}${body}</div></section></main><footer class="auth-footer">Nobody stares at the water</footer></div>`;
}
