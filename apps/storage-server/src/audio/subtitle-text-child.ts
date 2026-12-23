/**
 * Reads one book for the subtitles of a language that is not Japanese (subtitle-text.ts) in its
 * own short-lived process, like book-script-child.ts. Argument: the subtitle bundle. Message
 * in: { read: { file, options } } (the book's text) or { put: { text, srt } } (its words in a
 * recognised file). Message out: { ok: true, result } or { ok: false, message }. The EPUB is
 * opened read-only (calibre/source-fs).
 */
import { openSourceBlob } from '../calibre/source-fs';

interface SubtitleModule {
  bookTextForServer(epub: unknown, options: unknown): Promise<unknown>;
  putBookWordsIn(srt: string, text: string): unknown;
}

interface Request {
  read?: { file: string; options: unknown };
  put?: { text: string; srt: string };
}

function reply(message: unknown): Promise<void> {
  return new Promise((resolve) => {
    if (!process.send) resolve();
    else process.send(message, () => resolve());
  });
}

process.on('disconnect', () => process.exit(0));

process.once('message', (req: Request) => {
  void (async () => {
    let close: (() => Promise<void>) | null = null;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const bundle = require(process.argv[2]) as SubtitleModule;
      if (req.put) {
        await reply({ ok: true, result: bundle.putBookWordsIn(req.put.srt, req.put.text) });
        return;
      }
      const source = await openSourceBlob(req.read!.file);
      close = source.close;
      const result = await bundle.bookTextForServer(source.blob, req.read!.options);
      await reply({ ok: true, result });
    } catch (err) {
      await reply({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      await close?.().catch(() => undefined);
      process.exit(0);
    }
  })();
});
