import { describe, expect, it } from 'vitest';
import { decisionRouteFrom, followNotificationTaps, stateFromPermission } from '../../../services/wharf/glass/src/app-push.js';
import { WEB_BRIDGE_VERSION } from '../../../services/wharf/glass/src/app-shell.js';

describe('app notifications', () => {
  it('opens only a decision route from a notification tap', () => {
    expect(decisionRouteFrom({ route: '#decision/decision%3Ahome1' })).toBe('#decision/decision%3Ahome1');
    expect(decisionRouteFrom({ route: '#decision/ship-it' })).toBe('#decision/ship-it');
    for (const data of [undefined, null, {}, { route: 7 }, { route: '#boats' }, { route: 'decision/ship-it' }, { route: '#decision/' }, { route: '#decision/a/b' },
      { route: 'https://evil.test/#decision/x' }, { route: '#decision/x?next=https://evil.test' }, { route: 'javascript:alert(1)//#decision/x' }]) {
      expect(decisionRouteFrom(data)).toBeUndefined();
    }
  });

  it('is on only when the phone allows notifications and this device registered, and blocked when the phone denies them', () => {
    expect(stateFromPermission('granted', true)).toBe('on');
    expect(stateFromPermission('granted', false)).toBe('off');
    expect(stateFromPermission('prompt', false)).toBe('off');
    expect(stateFromPermission('prompt-with-rationale', true)).toBe('off');
    expect(stateFromPermission('denied', true)).toBe('blocked');
  });

  it('listens for taps only in a shell that offers push', () => {
    const opened: string[] = [];
    followNotificationTaps(undefined, (route) => opened.push(route));
    followNotificationTaps({ shellVersion: '0.1.0', shellBuild: '1', bridgeVersion: WEB_BRIDGE_VERSION, capabilities: ['sign-in'] }, (route) => opened.push(route));
    expect(opened).toEqual([]);
  });
});
