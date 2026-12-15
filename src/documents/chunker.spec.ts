import { CHUNK_OVERLAP_WORDS, CHUNK_WORDS, chunkPages } from './chunker.js';

const words = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(' ');

describe('chunkPages', () => {
  it('une page courte donne un seul morceau', () => {
    expect(chunkPages([{ page: 4, text: words(50, 'a') }])).toEqual([
      { page: 4, position: 0, content: words(50, 'a') },
    ]);
  });

  it('découpe une longue page avec chevauchement, dernier morceau aligné sur la fin', () => {
    const chunks = chunkPages([{ page: 1, text: words(600, 'w') }]);
    const sizes = chunks.map((c) => c.content.split(' ').length);

    expect(sizes.every((s) => s === CHUNK_WORDS)).toBe(true);
    expect(chunks[1].content.split(' ')[0]).toBe(`w${CHUNK_WORDS - CHUNK_OVERLAP_WORDS}`);
    expect(chunks.at(-1)!.content.endsWith('w599')).toBe(true);
  });

  it('ne mélange jamais deux pages et numérote les positions en continu', () => {
    const chunks = chunkPages([
      { page: 1, text: words(300, 'p1_') },
      { page: 3, text: words(40, 'p3_') },
    ]);
    expect(chunks.map((c) => c.position)).toEqual(chunks.map((_, i) => i));
    expect(chunks.filter((c) => c.page === 1).every((c) => !c.content.includes('p3_'))).toBe(true);
    expect(chunks.at(-1)).toMatchObject({ page: 3, content: words(40, 'p3_') });
  });
});
