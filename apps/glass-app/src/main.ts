import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { render } from 'preact';
import { html } from '../../../packages/glass-ui/ui/html.js';
import type { Children } from '../../../packages/glass-ui/ui/html.js';
import { startGlassPage } from '../../../packages/glass-ui/ui/start.js';
import type { GlassPage } from '../../../packages/glass-ui/ui/start.js';
import { ReportShell } from '../../../packages/glass-ui/ui/components/report-view.js';
import { fixtureBackend, fixtureReport, fixtureReportText } from './fixtures.js';

interface GeometryChromePlugin {
  setReading(options: { reading: boolean }): Promise<void>;
}

const geometryChrome: GeometryChromePlugin = registerPlugin<GeometryChromePlugin>('GeometryChrome');
let glass: GlassPage | undefined = startGlassPage(fixtureBackend, { banner: FixtureBanner, footer: 'Bundled geometry fixture' });
history.scrollRestoration = 'manual';

function FixtureBanner(): Children {
  return html`<aside class="fixture-banner" aria-label="Geometry fixture">
    <strong>Fixture only · No live auth</strong>
    <nav aria-label="Fixture screens"><a href="#deck">Deck</a><a href="#settings">Configuration</a><a href="#fixture-report">Standalone report</a></nav>
    <label>Keyboard check <input type="text" placeholder="Type here; stays on this device" /></label>
  </aside>`;
}

async function updateSystemBars(reading: boolean): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  await SystemBars.setStyle({ style: SystemBarsStyle.Dark });
  await SystemBars.show();
  if (Capacitor.getPlatform() === 'android') await geometryChrome.setReading({ reading });
}

function showFixture(): void {
  const reading: boolean = location.hash === '#fixture-report';
  document.documentElement.dataset.fixtureSurface = reading ? 'reading' : 'navigation';
  void updateSystemBars(reading).catch((error: unknown) => {
    document.documentElement.dataset.nativeChromeError = String(error);
    console.error(error);
  });
  if (reading) {
    glass?.stop();
    glass = undefined;
    render(
      html`<${FixtureBanner} /><${ReportShell} view=${{ state: 'ready', report: fixtureReport, text: fixtureReportText }} box=${null} />`,
      document.body,
    );
  } else if (!glass) {
    render(null, document.body);
    glass = startGlassPage(fixtureBackend, { banner: FixtureBanner, footer: 'Bundled geometry fixture' });
  }
  window.scrollTo(0, 0);
  requestAnimationFrame(() => window.scrollTo(0, 0));
}

document.addEventListener(
  'click',
  (event: MouseEvent): void => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
    const target: HTMLAnchorElement | null = (event.target as Element | null)?.closest('a') ?? null;
    const href: string | null | undefined = target?.getAttribute('href');
    const destination: string | undefined = href === `/report/${fixtureReport.key}` ? '#fixture-report' : (href ?? undefined);
    if (destination !== '#deck' && destination !== '#settings' && destination !== '#fixture-report') return;
    event.preventDefault();
    event.stopPropagation();
    if (location.hash === destination) return showFixture();
    history.pushState(null, '', destination);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  },
  true,
);
window.addEventListener('hashchange', showFixture);
showFixture();
