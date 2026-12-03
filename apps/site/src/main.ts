const root = document.documentElement;
const STILL_KEY = 'lobstah-still';
const REPO = 'aequitas-labs/lobstah';
const COPIED_FEEDBACK_MS = 1500;
const MIDDLE_OF_THE_SCREEN = '-50% 0px -50% 0px';
const FASTEST_PACE_SECS = 11;
const PACE_SPREAD_SECS = 17;
const BAR_FADE_OUT_MS = 250;

function copyButtons(): void {
  for (const btn of document.querySelectorAll<HTMLButtonElement>('button[data-copy-panel]')) {
    btn.addEventListener('click', async () => {
      const box = btn.closest('.handoff');
      const tabs = [...(box?.querySelectorAll<HTMLInputElement>('.tab-input') ?? [])];
      const panel = box?.querySelectorAll('.panel')[tabs.findIndex((t) => t.checked)];
      if (!panel) return;
      try {
        await navigator.clipboard.writeText(panel.textContent ?? '');
      } catch {
        getSelection()?.selectAllChildren(panel);
        return;
      }
      btn.textContent = 'copied';
      setTimeout(() => (btn.textContent = 'copy'), COPIED_FEEDBACK_MS);
    });
  }
}

function followBeats(story: HTMLElement): void {
  const beats = [...story.querySelectorAll('.beat')];
  const beatReachedMiddle = new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting) story.dataset.beat = String(beats.indexOf(e.target));
    },
    { rootMargin: MIDDLE_OF_THE_SCREEN },
  );
  for (const beat of beats) beatReachedMiddle.observe(beat);
}

function pauseOffScreen(): void {
  const pauseWhenOutOfView = new IntersectionObserver((entries) => {
    for (const e of entries) e.target.classList.toggle('off', !e.isIntersecting);
  });
  for (const el of document.querySelectorAll('.story, .strip, .fleet, .scroller')) pauseWhenOutOfView.observe(el);
}

function lobsterPaces(): void {
  for (const lob of document.querySelectorAll<HTMLElement>('.strip .lob')) {
    const pace = FASTEST_PACE_SECS + Math.random() * PACE_SPREAD_SECS;
    const alreadyPartWayAlong = -Math.random() * pace;
    lob.style.setProperty('--pace', `${pace.toFixed(1)}s`);
    lob.style.setProperty('--head', `${alreadyPartWayAlong.toFixed(1)}s`);
  }
}

function driftRow(): void {
  for (const row of document.querySelectorAll<HTMLElement>('.scroller')) {
    const track = row.querySelector<HTMLElement>('.row');
    if (!track) continue;
    const cards = [...track.children] as HTMLElement[];
    for (const card of cards) {
      const copy = card.cloneNode(true) as HTMLElement;
      copy.classList.add('copy');
      copy.setAttribute('aria-hidden', 'true');
      track.append(copy);
    }
    const measure = () =>
      track.style.setProperty(
        '--shift',
        `${cards.reduce((w, c) => w + c.offsetWidth, 0) + cards.length * parseFloat(getComputedStyle(track).columnGap || '0')}px`,
      );
    measure();
    addEventListener('resize', measure);
    row.classList.add('auto');
  }
}

function inThousands(n: number): string {
  return n < 1000 ? String(n) : `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
}

async function starCount(): Promise<void> {
  const link = document.querySelector<HTMLElement>('.top .gh');
  const count = link?.querySelector<HTMLElement>('.count');
  if (!link || !count) return;
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) return;
    const stars: unknown = (await res.json()).stargazers_count;
    if (typeof stars !== 'number') return;
    count.textContent = inThousands(stars);
    count.hidden = false;
    link.setAttribute('aria-label', `lobstah on GitHub, ${stars} ${stars === 1 ? 'star' : 'stars'}`);
  } catch {}
}

function stickBar(): void {
  const bar = document.querySelector<HTMLElement>('.top');
  const story = document.querySelector('.story');
  const btn = document.querySelector<HTMLButtonElement>('#copy-install');
  if (!bar || !story || !btn) return;
  const height = bar.offsetHeight;
  let shown = false;
  const letGo = () => {
    bar.classList.remove('stuck', 'leaving');
    btn.hidden = true;
  };
  const show = (on: boolean) => {
    if (on === shown) return;
    shown = on;
    if (on) {
      bar.classList.remove('leaving');
      bar.classList.add('stuck');
      btn.hidden = false;
    } else if (root.classList.contains('motion')) {
      bar.classList.add('leaving');
      setTimeout(() => !shown && letGo(), BAR_FADE_OUT_MS);
    } else {
      letGo();
    }
  };
  const storyFootAboveTheBar = (e: IntersectionObserverEntry): boolean => !e.isIntersecting && e.boundingClientRect.bottom <= height;
  new IntersectionObserver(([e]) => show(storyFootAboveTheBar(e)), {
    rootMargin: `-${height}px 0px 0px 0px`,
  }).observe(story);
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(document.querySelector('#hero .panel')?.textContent ?? '');
    } catch {
      location.hash = 'start';
      return;
    }
    btn.textContent = 'copied';
    setTimeout(() => (btn.textContent = 'copy install'), COPIED_FEEDBACK_MS);
  });
}

function stillSwitch(): void {
  const btn = document.querySelector<HTMLButtonElement>('#still');
  if (!btn) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const show = () => btn.setAttribute('aria-pressed', String(!root.classList.contains('motion')));
  show();
  btn.addEventListener('click', () => {
    const goingStill = root.classList.contains('motion');
    root.classList.toggle('motion', !goingStill && !reduced);
    try {
      if (goingStill) localStorage.setItem(STILL_KEY, '1');
      else localStorage.removeItem(STILL_KEY);
    } catch {}
    show();
  });
}

copyButtons();
lobsterPaces();
driftRow();
stillSwitch();
void starCount();
if ('IntersectionObserver' in window) {
  const story = document.querySelector<HTMLElement>('.story');
  if (story) followBeats(story);
  pauseOffScreen();
  stickBar();
}
document.addEventListener('visibilitychange', () => root.classList.toggle('hidden', document.hidden));
