import { dispatchPrLines, dispatchPrUrls, laneDirs, lastEventAt, readEvidence, readStatusLog, reconcile } from '@lobstah/core';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Lane, Verb } from '@lobstah/core';
import { sendMessage } from '@lobstah/core';
import type { Source } from '../types.js';
import type { PickupState } from '../state.js';
import { liveStatus } from '../live-status.js';

export function dispatchLane(uuid: string): Lane | undefined {
  for (const lane of ['work', 'chore'] as Lane[]) {
    const d = laneDirs(lane);
    if (
      fs.existsSync(path.join(d.active, uuid)) ||
      fs.existsSync(path.join(d.queue, `${uuid}.json`)) ||
      fs.existsSync(path.join(d.done, uuid)) ||
      fs.existsSync(path.join(d.state, `${uuid}.status`))
    ) {
      return lane;
    }
  }
  return undefined;
}

const LIVE_COMMENT_MIN_INTERVAL_MS = 60_000;
const VERBS_THAT_POST_A_NEW_COMMENT: readonly string[] = ['needs-decision', 'blocked', 'failed', 'done'];

export interface ReportNotification {
  key: string;
  uuid: string;
  verb: Verb | 'watch';
  note?: string;
  prUrl?: string;
  prUrls?: string[];
}

export async function reportLoop(
  source: Source,
  state: PickupState,
  log: (m: string) => void = () => {},
  notify: (n: ReportNotification) => void = () => {},
  liveComment = true,
): Promise<void> {
  const failures: string[] = [];
  for (const [key, entry] of state.entries()) {
    if (!source.owns(key)) continue;
    if (entry.released || entry.deliveredAsAnswer) continue;
    try {
      const lane = dispatchLane(entry.uuid);
      if (!lane) continue;
      const verb = reconcile({
        log: readStatusLog(entry.uuid, lane),
        lastEventAt: lastEventAt(entry.uuid, lane),
      });
      if (verb !== 'unknown') {
        const changed = verb !== entry.lastReported;
        const evidence = readEvidence(entry.uuid, lane);
        const prFingerprint = dispatchPrLines(evidence).join('\n');
        const prsChanged = !!prFingerprint && prFingerprint !== entry.reportedPrs;
        let editing = liveComment && !entry.liveCommentUnavailable && !!source.createLiveComment && !!source.editLiveComment;
        if (editing) {
          const now = Date.now();
          const snapshot = liveStatus(entry.uuid, lane, verb as Verb, entry.createdAt, now);
          const due = !entry.liveCommentId || changed || now - (Date.parse(entry.liveCommentAt ?? '') || 0) >= LIVE_COMMENT_MIN_INTERVAL_MS;
          if (due && (changed || snapshot.fingerprint !== entry.liveCommentFingerprint)) {
            try {
              const id = entry.liveCommentId ?? await source.createLiveComment!(key, snapshot.body);
              if (entry.liveCommentId) await source.editLiveComment!(key, id, snapshot.body);
              state.update(key, {
                liveCommentId: id,
                liveCommentAt: new Date(now).toISOString(),
                liveCommentBody: snapshot.body,
                liveCommentFingerprint: snapshot.fingerprint,
                liveCommentVerb: verb as Verb,
              });
            } catch (err) {
              state.update(key, { liveCommentUnavailable: true });
              editing = false;
              log(`${key}: live comment edit unavailable; using transition comments (${err instanceof Error ? err.message : String(err)})`);
            }
          }
        }
        if (changed || prsChanged) {
          if (!editing || VERBS_THAT_POST_A_NEW_COMMENT.includes(verb)) {
            await source.report(key, verb as Verb, { ...evidence, uuid: entry.uuid });
          }
          state.update(key, { lastReported: verb as Verb, reportedPrs: prFingerprint });
          log(`${key}: reported ${verb}`);
          notify({
            key,
            uuid: entry.uuid,
            verb: verb as Verb,
            note: readStatusLog(entry.uuid, lane).at(-1)?.note,
            prUrl: evidence.prUrl,
            prUrls: dispatchPrUrls(evidence),
          });
        }
      }
      const issueFailureMovedToDoneByDaemon = entry.kind === 'issue' && verb === 'failed' && fs.existsSync(path.join(laneDirs(lane).done, entry.uuid));
      if (issueFailureMovedToDoneByDaemon) {
        state.releaseIssue(key);
        log(`${key}: finalized failure released for a bounded retry`);
        continue;
      }
      const msgs = await source.inbound(key, entry.lastInboundAt);
      if (msgs.length > 0) {
        for (const m of msgs) sendMessage(entry.uuid, lane, m, `tracker:${source.name.startsWith('gh:') ? 'github' : source.name}`);
        state.update(key, { lastInboundAt: new Date().toISOString() });
        log(`${key}: forwarded ${msgs.length} comment(s) to inbox`);
      }
    } catch (err) {
      failures.push(`${key}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (failures.length > 0) throw new Error(failures.join('; '));
}
