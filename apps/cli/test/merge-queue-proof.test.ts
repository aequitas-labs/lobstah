import { expect, it } from 'vitest';

it('deliberately rejects the merge-group commit for the queue removal proof', () => {
  expect(process.env.GITHUB_EVENT_NAME).not.toBe('merge_group');
});
