export async function setDecisionBadge(count: number): Promise<void> {
  if (typeof navigator.setAppBadge !== 'function') return;
  try {
    await navigator.setAppBadge(count);
  } catch {}
}
