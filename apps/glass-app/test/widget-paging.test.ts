import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it.skipIf(process.platform !== 'darwin')('keeps the selected decision through refreshes and wraps next and previous', () => {
  const directory = mkdtempSync(join(tmpdir(), 'glass-widget-paging-'));
  try {
    const source = ['GlassAttentionFeed.swift', 'GlassWidgetStore.swift'].map((name) =>
      readFileSync(new URL(`../ios/App/Shared/${name}`, import.meta.url), 'utf8')).join('\n');
    const checks = `
let data = Data(##"{"total":3,"decisions":[{"kind":"decision","title":"First","route":"#card/c1"},{"kind":"decision","title":"Second","route":"#card/c2"},{"kind":"decision","title":"Third","route":"#card/c3"}]}"##.utf8)
let feed = try JSONDecoder().decode(AttentionFeed.self, from: data)
precondition(feed.count == 3)
var page = DecisionPage()
precondition(page.position(in: feed.items.map(\\.route)) == 0)
page.move(by: 1, in: feed.items.map(\\.route))
precondition(page.route == "#card/c2")
page.move(by: 1, in: feed.items.map(\\.route))
precondition(page.route == "#card/c3")
page.move(by: 1, in: feed.items.map(\\.route))
precondition(page.route == "#card/c1")
page.move(by: -1, in: feed.items.map(\\.route))
precondition(page.route == "#card/c3")
page.move(by: -1, in: feed.items.map(\\.route))
precondition(page.route == "#card/c2")
let restored = try JSONDecoder().decode(DecisionPage.self, from: JSONEncoder().encode(page))
precondition(restored == page)
let remaining = Array(feed.items.dropFirst())
precondition(page.position(in: remaining.map(\\.route)) == 0)
let answered = feed.items.filter { $0.route != page.route }
precondition(page.position(in: answered.map(\\.route)) == 1)
page.move(by: 1, in: Array(feed.items.prefix(1)).map(\\.route))
precondition(page.route == "#card/c1")
page.move(by: -1, in: [])
precondition(page.index == 0 && page.route == nil)
let legacy = try JSONDecoder().decode(AttentionFeed.self, from: Data(##"{"count":0,"items":[]}"##.utf8))
precondition(legacy.items.isEmpty)
print("Paging checks passed")
`;
    const script = join(directory, 'main.swift');
    writeFileSync(script, source + checks);
    expect(execFileSync('swift', [script], { encoding: 'utf8', timeout: 60_000 })).toContain('Paging checks passed');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 65_000);
