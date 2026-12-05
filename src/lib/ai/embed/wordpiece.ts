/**
 * BERT uncased WordPiece tokenization (the tokenizer of the potion static embeddings): clean the text, space out CJK characters,
 * lowercase and strip accents, split on whitespace and punctuation, then split each word greedily into the longest vocabulary
 * pieces (`##` marks a continuation). A word that cannot be fully split is unknown and contributes no id, as the embedding model
 * drops `[UNK]`. Pure and browser-safe.
 */

const MAX_WORD_CHARS = 100;

const isControl = (ch: string): boolean => ch !== "\t" && ch !== "\n" && ch !== "\r" && /\p{Cc}|\p{Cf}/u.test(ch);
const isPunctuation = (ch: string): boolean => {
  const c = ch.codePointAt(0)!;
  return (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126) || /\p{P}/u.test(ch);
};
const isCjk = (c: number): boolean =>
  (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) || (c >= 0x20000 && c <= 0x2a6df) || (c >= 0x2a700 && c <= 0x2b73f) ||
  (c >= 0x2b740 && c <= 0x2b81f) || (c >= 0x2b820 && c <= 0x2ceaf) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0x2f800 && c <= 0x2fa1f);

/** The words BERT's normalizer and pre-tokenizer make of a text. */
export function basicTokens(text: string): string[] {
  let cleaned = "";
  for (const ch of text) {
    if (ch === "\u0000" || ch === "�" || isControl(ch)) continue;
    cleaned += /\s/u.test(ch) ? " " : isCjk(ch.codePointAt(0)!) ? ` ${ch} ` : ch;
  }
  const folded = cleaned.toLowerCase().normalize("NFD").replace(/\p{Mn}/gu, "");
  const words: string[] = [];
  for (const chunk of folded.split(/\s+/)) {
    let current = "";
    for (const ch of chunk) {
      if (isPunctuation(ch)) {
        if (current) words.push(current);
        words.push(ch);
        current = "";
      } else current += ch;
    }
    if (current) words.push(current);
  }
  return words;
}

/** A tokenizer over `vocab` (token at index = id): the ids of a text's known word pieces. */
export function createWordPiece(vocab: readonly string[]): (text: string) => number[] {
  const ids = new Map<string, number>();
  vocab.forEach((token, id) => { if (!ids.has(token)) ids.set(token, id); });

  const piecesOf = (word: string): number[] | null => {
    const chars = Array.from(word);
    if (chars.length > MAX_WORD_CHARS) return null;
    const out: number[] = [];
    let start = 0;
    while (start < chars.length) {
      let end = chars.length;
      let found: number | undefined;
      while (start < end) {
        const piece = (start > 0 ? "##" : "") + chars.slice(start, end).join("");
        found = ids.get(piece);
        if (found !== undefined) break;
        end -= 1;
      }
      if (found === undefined) return null;
      out.push(found);
      start = end;
    }
    return out;
  };

  return (text) => basicTokens(text).flatMap((word) => piecesOf(word) ?? []);
}
