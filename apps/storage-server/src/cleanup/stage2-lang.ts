/**
 * English books part C: what stage 2 takes from a library's language (the rule-set switch,
 * lang/rules.ts). Japanese is today's code under its own names: the same functions, evidence
 * and labels, so nothing about the Japanese libraries changes. English reads more from each
 * file (en/file-facts.ts), decides with its own rules (en/stage2-rules.ts) and has its own
 * labels, found in the library by each file's SHA-256 (en/stage2-gate.ts).
 */
import type { ReadFileMetadataOptions } from './file-metadata';
import { readEnFileFacts } from './en/file-facts';
import { EN_FACTS_VERSION } from './en/decide';
import { authorGroupEn, proposeStage2En, titleGroupEn } from './en/stage2-rules';
import {
  type ApplyGroup,
  type CalibreFacts,
  type FieldProposal,
  type FileFacts,
  type Stage2Options,
  authorGroup,
  proposeStage2,
  titleGroup,
} from './stage2-rules';

export interface Stage2Lang {
  code: string;
  /** The language's own reading of each file, added to the shared facts. */
  extra?: ReadFileMetadataOptions['extra'];
  /** Whether stored facts hold this language's reading (else the file is read again). */
  factsCurrent(file: FileFacts): boolean;
  /**
   * The rules read the name of the file the import added the book from, and tell stage 2's own
   * writes from other values Calibre holds (CalibreFacts.wroteHere).
   */
  importFacts: boolean;
  /** How the labeled books are found in the library. */
  labels: 'calibre-id' | 'sha256';
  propose(
    cal: CalibreFacts,
    file: FileFacts,
    options: Stage2Options,
    sourceName: string | null,
  ): FieldProposal[];
  titleGroup(cal: CalibreFacts, file: FileFacts): ApplyGroup;
  authorGroup(cal: CalibreFacts, file: FileFacts): ApplyGroup;
}

export const JA_STAGE2: Stage2Lang = {
  code: 'ja',
  factsCurrent: () => true,
  importFacts: false,
  labels: 'calibre-id',
  propose: (cal, file, options) => proposeStage2(cal, file, options),
  titleGroup,
  authorGroup,
};

export const EN_STAGE2: Stage2Lang = {
  code: 'en',
  extra: readEnFileFacts,
  factsCurrent: (file) => file.en?.v === EN_FACTS_VERSION,
  importFacts: true,
  labels: 'sha256',
  propose: proposeStage2En,
  titleGroup: titleGroupEn,
  authorGroup: authorGroupEn,
};

/** The stage-2 rules of a rule set's language (Japanese for every other code, as before). */
export function stage2LangOf(code: string | null | undefined): Stage2Lang {
  return code === 'en' ? EN_STAGE2 : JA_STAGE2;
}
