import { describe, expect, it } from 'vitest';
import { sayEnglish } from '../src/audio/say-english';

describe('an English sentence as the voice is given it', () => {
  it.each([
    ['Plain text, “as it is.”', 'Plain text, “as it is.”'],
    ['STOP!', 'Stop!'],
    ['The FBI and NASA use HTML.', 'The FBI and Nasa use HTML.'],
    ['THE END OF THE WORLD', 'The end of the world'],
    ['HE SAID NO TO THE FBI.', 'He said no to the FBI.'],
    ['I saw A and B.', 'I saw A and B.'],
    ['He (the elder) left.', 'He, the elder, left.'],
    ['He left (at last).', 'He left, at last.'],
    ['(He left.) Then I did.', 'He left. Then I did.'],
    ['It [the car] broke, too.', 'It, the car, broke, too.'],
    ['It cost $50.', 'It cost 50 dollars.'],
    ['It cost $1 or $3.50.', 'It cost 1 dollar or 3 dollars 50.'],
    ['About £1.5 million, or $2,000.', 'About 1.5 million pounds, or 2,000 dollars.'],
    [
      'See https://www.my-site.com/about_us/.',
      'See my dash site dot com slash about underscore us.',
    ],
    ['“C’mon,” he said. Don’t c’mon me.', "“C'mon,” he said. Don’t c'mon me."],
    ['$1,500 × 4%', '1,500 dollars times 4%'],
    ['= $5.00 monthly income', 'equals 5 dollars monthly income'],
    ['If x = 5, stop.', 'If x = 5, stop.'],
    ['Write to me@site.org, please.', 'Write to me at site dot org, please.'],
  ])('%s', (text, said) => {
    expect(sayEnglish(text)).toBe(said);
  });
});
