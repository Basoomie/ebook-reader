/**
 * The question two models answer about a light novel BookLive has an answer for: whom was it
 * published for? They are never told what BookLive says. The prompt is the measured one
 * (2026-12-28, 1,385 books asked): a change of it, of the evidence or of a model is measured
 * again first.
 */
import type { AiStageSpec } from '../ai/types';
import { stage5UserText, type Stage5Evidence } from '../cleanup/stage5/prompt';

/** What a model is shown: stage 5's evidence, the series, the publisher and the imprint. */
export interface AudienceEvidence {
  stage5: Stage5Evidence;
  series: string | null;
  publisher: string | null;
  imprint: string | null;
}
export const AUDIENCE_ROLES = ['primary', 'secondary'] as const;
export type AudienceRole = (typeof AUDIENCE_ROLES)[number];
export type AudienceAnswer = { readers: 'men' | 'women' | 'unclear' };

export const AUDIENCE_SPEC: AiStageSpec<AudienceEvidence, AudienceRole> = {
  stage: 'audience',
  promptVersion: 'audience-b-v1',
  tasks: { primary: 'audience.primary', secondary: 'audience.secondary' },
  onLimit: 'queue',
  system: `You decide whom ONE Japanese light novel was published for: male readers or female readers. You get its title, authors,
series, publisher, imprint, the publisher's description and store categories, or the opening text when there is no
description.

Judge the readership the work was published for, as a Japanese bookshop would shelve it, not who might enjoy it:
- The imprint or label is the strongest sign when it publishes for one side only. Many web-novel imprints publish for both:
  then judge the story.
- Then the story: whose wishes it is written for, how the romance and the love interests are drawn, its tone.
- The lead's sex alone decides nothing. Women lead many books for men, and men lead some books for women.
- You may use what you reliably know about the work, its author and its imprint. Never guess from the title alone.

Answer "men" or "women" only when you are confident. Answer "unclear" when the signs are mixed, when it was published for
everyone (general or children's readers), or when there is too little to go on. A wrong answer is far worse than "unclear".

Answer with ONLY this JSON object: {"readers": "men"|"women"|"unclear"}`,
  userText: (e) =>
    [
      stage5UserText(e.stage5),
      JSON.stringify(
        Object.fromEntries(
          Object.entries({
            series: e.series,
            publisher: e.publisher,
            imprint: e.imprint,
          }).filter(([, v]) => v),
        ),
        null,
        1,
      ),
    ].join('\n'),
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['readers'],
    properties: { readers: { type: 'string', enum: ['men', 'women', 'unclear'] } },
  },
  schemaName: 'audience',
  parseAnswer: (raw) => {
    const r = (raw as AudienceAnswer | null)?.readers;
    return r === 'men' || r === 'women' || r === 'unclear' ? { readers: r } : null;
  },
  evidenceText: (e) => JSON.stringify(e),
};
