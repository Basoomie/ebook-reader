/**
 * BOOK☆WALKER's ジャンル tags, step 2 of 2: what stage 5 decides with the tags read by the fixed
 * parseBwDetail, on a copy of the live cleanup.db, rolled back at the end. Per library, for every
 * book whose record's tags change (scripts/bw-tags-read.ts): the evidence before and after, and
 * the stage's own decide, gate and propose phases run twice, with the evidence as stored and with
 * the new tags. Nothing is asked: a book whose evidence changed keeps the models' answers to its
 * old evidence here, so the difference is the rules' alone. Live, the stage asks both models again
 * about each of them; what they would answer is NOT measured.
 *
 *   ts-node -T scripts/bw-tags-rehearse.ts --db <copy> --main <ttsu.db copy> --cache <dir with calibre/>
 *     --dbdir <dir with cleanup/reference-sample/> --tags <file.jsonl> --out <report.json>
 */
import Database from 'better-sqlite3';
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import type { AiRunner } from '../src/ai/runner';
import { getSettings } from '../src/cleanup/settings';
import { listFieldPauses } from '../src/cleanup/stage2-gate';
import { currentAnalysisId, getStage } from '../src/cleanup/stages';
import { storedAiValues } from '../src/cleanup/stage4/ai-decide';
import { Stage4Ai } from '../src/cleanup/stage4/ai-step';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { MangaCatalogs } from '../src/cleanup/stage5/catalogs/store';
import type { OwnTerms } from '../src/cleanup/stage5/decide';
import { stage5Evidence, type Stage5Item } from '../src/cleanup/stage5/evidence';
import { stage5Holds } from '../src/cleanup/stage5/hold';
import { STAGE5_EVIDENCE_VERSION, STAGE5_SPEC } from '../src/cleanup/stage5/prompt';
import { Stage5 } from '../src/cleanup/stage5/step';
import { cleanupAi } from './lib/cleanup-ai';

const arg = (n: string) => process.argv[process.argv.indexOf(`--${n}`) + 1];
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
const LIBS = ['6efee4ba-c851-4f7b-9804-998f52a5d024', 'd14fd244-7ce4-4406-8e72-96f0477e1091'];

interface TagRow {
  lib: string;
  uuid: string;
  stored: string[];
  tags: string[] | null;
}
type Book = { calibre_uuid: string; calibre_id: number; labeled: number; arrival: boolean };

async function main() {
  const rows = readFileSync(arg('tags'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as TagRow);
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((t, i) => t === b[i]);
  const db = new Database(arg('db'), { fileMustExist: true });
  const mainDb = new Database(arg('main'), { readonly: true, fileMustExist: true });
  const cache = path.resolve(arg('cache'));
  const report: Record<string, unknown> = {};
  db.exec('BEGIN');
  try {
    const settings = getSettings(db);
    const { runner } = cleanupAi(db, { log });
    const queue = new FetchQueue(db, path.join(cache, 'cleanup'), () => getSettings(db).fetch);
    for (const LIB of LIBS) {
      log(`library ${LIB}`);
      const analysis = new Stage4Analysis({
        libraryId: LIB,
        cleanup: db,
        main: mainDb,
        calibreDir: '',
        cacheDir: cache,
        dbDir: null,
        queue,
        log,
      });
      const stage4Ai = new Stage4Ai({ db, libraryId: LIB, runner, analysis, log });
      // The answer to a book's evidence from before, where the new evidence has none.
      const oldHash = new Map<string, string>();
      const before = db.prepare(
        `SELECT state, answer_json FROM ai_requests WHERE stage = 'calibre5' AND item_key = ? AND role = ?
           AND prompt_version = ? AND evidence_hash = ? AND state IN ('answered', 'blocked', 'invalid', 'failed')
         ORDER BY id DESC LIMIT 1`,
      );
      const keeping = new Proxy(runner, {
        get(t, k) {
          const v = Reflect.get(t, k) as unknown;
          if (k === 'answerOf')
            return (spec: typeof STAGE5_SPEC, role: 'primary', key: string) => {
              const a = t.answerOf(spec, role, key);
              const h = oldHash.get(key);
              if (a || !h) return a;
              const r = before.get(key, role, spec.promptVersion, h) as
                | { state: string; answer_json: string | null }
                | undefined;
              return r
                ? { state: r.state, answer: r.answer_json ? JSON.parse(r.answer_json) : null }
                : null;
            };
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      }) as AiRunner;
      const s5 = new Stage5({
        db,
        libraryId: LIB,
        runner: keeping,
        analysis,
        stage4Ai,
        dbDir: arg('dbdir'),
        catalogs: new MangaCatalogs(db, queue),
        log,
      });
      const priv = s5 as unknown as {
        decidedList: { key: string; rows: Book[] } | null;
        union: unknown;
        books: (p4: Stage4Progress) => Book[];
        decidedBooks: (p4: Stage4Progress) => Book[];
        formatOf: (p4: Stage4Progress) => Map<string, string>;
        labeledSet: (p4: Stage4Progress) => { ids: Set<number>; gids: Map<string, number> };
        decideStep: (
          a: Stage4Progress,
          b: unknown,
          c: () => boolean,
        ) => Promise<{ finished: boolean }>;
        gateStep: (a: Stage4Progress, b: unknown) => Promise<void>;
        proposeStep: (
          a: Stage4Progress,
          b: unknown,
          c: () => boolean,
        ) => Promise<{ finished: boolean }>;
      };
      const p4 = getStage(db, LIB, 4).progress as unknown as Stage4Progress;
      const p5 = getStage(db, LIB, 5).progress as unknown as Record<string, unknown>;
      const all = priv.decidedBooks(p4);
      const byUuid = new Map(all.map((b) => [b.calibre_uuid, b]));
      const own4 = new Set(priv.books(p4).map((b) => b.calibre_uuid));
      const labeled = priv.labeledSet(p4);
      const labeledUuid = new Set(
        all.filter((b) => labeled.ids.has(b.calibre_id)).map((b) => b.calibre_uuid),
      );
      const lib = rows.filter((r) => r.lib === LIB);
      const labeledOnly = process.argv.includes('--labeled-out');
      const changed = lib.filter(
        (r) => r.tags && !same(r.tags, r.stored) && (!labeledOnly || labeledUuid.has(r.uuid)),
      );
      const n = {
        books: all.length,
        withPage: lib.length,
        pageUnreadable: lib.filter((r) => !r.tags).length,
        tagsDiffer: changed.length,
        notDecidedByStage5: 0,
        pageIsNotTheBook: 0,
        arrivals: 0,
        evidenceDrifted: 0,
        evidenceChanges: 0,
        labeledEvidenceChanges: 0,
      };
      const formats = priv.formatOf(p4);
      const extras = analysis.extrasAll(p4);
      const next = new Map<string, Stage5Item>();
      const drifted: string[] = [];
      for (const r of changed) {
        const b = byUuid.get(r.uuid);
        const inp = b ? analysis.aiInputs(p4, r.uuid) : null;
        const key = `${LIB}:${r.uuid}`;
        const stored = runner.evidenceOf<Stage5Item>(STAGE5_SPEC, key);
        if (!b || !inp || !stored) {
          n.notDecidedByStage5 += 1;
          continue;
        }
        const s4 = storedAiValues(db, key);
        const evidence = (tags: string[]) =>
          stage5Evidence({
            book: inp.book,
            base: {
              ...inp.base,
              bookwalker: {
                ...inp.base.bookwalker,
                detail: inp.base.bookwalker?.detail
                  ? { ...inp.base.bookwalker.detail, tags }
                  : inp.base.bookwalker?.detail,
              },
            },
            record: inp.record,
            decision: inp.decision,
            comments: extras.get(b.calibre_id)?.comments ?? null,
            format: formats.get(r.uuid) ?? null,
            modelsSayAmazon: !!s4?.asked && !!s4.amazonIsBook,
          });
        const a = evidence(r.stored).store_categories;
        const z = evidence(r.tags!).store_categories;
        if (same(a, z)) {
          n.pageIsNotTheBook += 1;
          continue;
        }
        if (!own4.has(r.uuid)) n.arrivals += 1;
        if (!same(a, stored.evidence.store_categories)) {
          n.evidenceDrifted += 1;
          drifted.push(r.uuid);
        }
        n.evidenceChanges += 1;
        if (labeledUuid.has(r.uuid)) n.labeledEvidenceChanges += 1;
        oldHash.set(key, stored.hash);
        next.set(r.uuid, { ...stored.evidence, store_categories: z });
      }
      log(`  ${JSON.stringify(n)}`);
      // The paid test's books (scripts/bw-tags-paid-test.ts): the labeled text books, both ways.
      if (process.argv.includes('--labeled-out')) {
        const gid = new Map([...labeled.gids].map(([g, id]) => [id, g]));
        const list = [...next].flatMap(([uuid, now]) => {
          const g = gid.get(byUuid.get(uuid)!.calibre_id);
          if (!g || g.startsWith('m')) return [];
          const old = runner.evidenceOf<Stage5Item>(STAGE5_SPEC, `${LIB}:${uuid}`)!.evidence;
          return [{ gid: g, title: old.title, old, new: now }];
        });
        writeFileSync(arg('labeled-out'), JSON.stringify(list, null, 1));
        log(`${list.length} labeled text books written`);
        return;
      }

      const value = db.prepare(
        `SELECT value_json FROM ai_values WHERE stage = 'calibre5' AND field = 'own' AND item_key = ?`,
      );
      const ownOf = (uuid: string) => {
        const r = value.get(`${LIB}:${uuid}`) as { value_json: string } | undefined;
        return r ? (JSON.parse(r.value_json) as OwnTerms) : null;
      };
      const terms = (o: OwnTerms | null) => JSON.stringify(Object.entries(o?.terms ?? {}).sort());
      const subset = all;
      const openNow = () => {
        const pauses = listFieldPauses(db, LIB, 5);
        const held = stage5Holds(db, LIB, pauses, settings.tagList);
        return new Map(
          (
            db
              .prepare(
                `SELECT calibre_id, calibre_uuid, old_json, new_json, evidence_json FROM proposed_changes
                 WHERE stage = 5 AND library_id = ? AND field = 'tags' AND state = 'proposed' AND analysis_id = ?`,
              )
              .all(LIB, currentAnalysisId(db, LIB, 5)) as {
              calibre_id: number;
              calibre_uuid: string;
              old_json: string;
              new_json: string;
              evidence_json: string;
            }[]
          ).map((r) => [
            r.calibre_uuid,
            { ...r, held: held(r.calibre_uuid, r.new_json, r.evidence_json) },
          ]),
        );
      };
      const liveOpen = openNow();
      const run = async () => {
        const full = priv.decidedList;
        priv.decidedList = { key: full!.key, rows: subset };
        p5.cursor = 0;
        while (!(await priv.decideStep(p4, p5, () => false)).finished);
        priv.decidedList = full;
        priv.union = null;
        p5.decided = ((p5.decided as number) ?? 0) + 1;
        await priv.gateStep(p4, p5);
        const gate = structuredClone(p5.gate) as Record<string, unknown>;
        p5.cursor = 0;
        p5.counts = undefined;
        p5.proposed = 0;
        while (!(await priv.proposeStep(p4, p5, () => false)).finished);
        const open = openNow();
        return {
          own: new Map(subset.map((b) => [b.calibre_uuid, ownOf(b.calibre_uuid)])),
          open,
          gate,
        };
      };
      const live = new Map(subset.map((b) => [b.calibre_uuid, terms(ownOf(b.calibre_uuid))]));
      const liveOwn = new Map(subset.map((b) => [b.calibre_uuid, ownOf(b.calibre_uuid)]));
      const was = await run();
      // Live (its rules) against this code with the evidence as stored: the rules' effect alone.
      const tagsNow = (u: string) => analysis.snapshotBook(LIB, u)?.tags ?? null;
      const rulesAlone = subset
        .filter((b) => live.get(b.calibre_uuid) !== terms(was.own.get(b.calibre_uuid)!))
        .map((b) => {
          const u = b.calibre_uuid;
          const e = runner.evidenceOf<Stage5Item>(STAGE5_SPEC, `${LIB}:${u}`)?.evidence;
          return {
            id: b.calibre_id,
            uuid: u,
            title: e?.title ?? null,
            labeled: labeledUuid.has(u),
            before: liveOwn.get(u)?.terms ?? null,
            after: was.own.get(u)?.terms ?? null,
            calibreTags: tagsNow(u),
            description: e?.description ?? null,
            notes: e?.store_notes ?? null,
          };
        });
      const openDiff = (x: typeof liveOpen, y: typeof liveOpen) =>
        [...new Set([...x.keys(), ...y.keys()])]
          .filter(
            (u) => x.get(u)?.new_json !== y.get(u)?.new_json || x.get(u)?.held !== y.get(u)?.held,
          )
          .map((u) => ({
            id: (y.get(u) ?? x.get(u))!.calibre_id,
            tags: (y.get(u) ?? x.get(u))!.old_json,
            before: x.get(u)?.new_json ?? null,
            after: y.get(u)?.new_json ?? null,
          }));
      const rulesOpen = openDiff(liveOpen, was.open);
      log(
        `  live: ${liveOpen.size} open; these rules, evidence as stored: ${was.open.size} open, terms differ ${rulesAlone.length}, open changes differ ${rulesOpen.length}`,
      );
      runner.putItems(
        STAGE5_SPEC,
        [...next].map(([uuid, evidence]) => ({
          key: `${LIB}:${uuid}`,
          evidence,
          labeled: labeledUuid.has(uuid),
        })),
        STAGE5_EVIDENCE_VERSION,
      );
      // No tags given: only the rules are measured (live against this code).
      const now = next.size ? await run() : was;
      const titleOf = (uuid: string) => next.get(uuid)?.title ?? null;
      const oldTags = new Map(changed.map((r) => [r.uuid, r]));
      const decisions = subset
        .filter((b) => terms(was.own.get(b.calibre_uuid)!) !== terms(now.own.get(b.calibre_uuid)!))
        .map((b) => {
          const u = b.calibre_uuid;
          const e = next.get(u)!;
          return {
            id: b.calibre_id,
            uuid: u,
            title: titleOf(u),
            labeled: labeledUuid.has(u),
            before: was.own.get(u)!.terms,
            after: now.own.get(u)!.terms,
            calibreTags: analysis.snapshotBook(LIB, u)?.tags ?? null,
            tagsStored: oldTags.get(u)!.stored,
            tagsNow: oldTags.get(u)!.tags,
            description: e.description,
            notes: e.store_notes,
          };
        });
      const proposals = [...new Set([...was.open.keys(), ...now.open.keys()])]
        .filter((u) => was.open.get(u)?.new_json !== now.open.get(u)?.new_json)
        .map((u) => ({
          id: (now.open.get(u) ?? was.open.get(u))!.calibre_id,
          title: titleOf(u),
          tags: (now.open.get(u) ?? was.open.get(u))!.old_json,
          before: was.open.get(u)?.new_json ?? null,
          after: now.open.get(u)?.new_json ?? null,
          held: now.open.get(u)?.held ?? null,
        }));
      const idGid = new Map([...labeled.gids].map(([g, id]) => [id, g]));
      report[LIB] = {
        counts: n,
        questions: next.size,
        openBefore: was.open.size,
        openAfter: now.open.size,
        openLive: liveOpen.size,
        rulesAlone,
        rulesOpen,
        bothOpen: openDiff(liveOpen, now.open),
        drifted,
        gateBefore: was.gate,
        gateAfter: now.gate,
        decisions,
        proposals,
        labeledEvidence: [...next.keys()]
          .filter((u) => labeledUuid.has(u))
          .map((u) => ({
            gid: idGid.get(byUuid.get(u)!.calibre_id),
            title: titleOf(u),
            tagsStored: oldTags.get(u)!.stored,
            tagsNow: oldTags.get(u)!.tags,
            terms: Object.keys(now.own.get(u)?.terms ?? {}),
          })),
      };
      log(
        `  after: ${now.open.size} open; decisions differ ${decisions.length}, proposals ${proposals.length}`,
      );
    }
  } finally {
    db.exec('ROLLBACK');
  }
  writeFileSync(arg('out'), JSON.stringify(report, null, 1));
  log('REHEARSE END');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
