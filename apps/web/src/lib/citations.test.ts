import { describe, expect, it } from 'vitest';
import { inlineCitationIds, parseCitations, remainingSourceRefs } from './citations';

const FIRST = '11111111-1111-1111-1111-111111111111';
const SECOND = '22222222-2222-2222-2222-222222222222';

describe('parseCitations', () => {
  it('splits text and [event:<uuid>] citations into segments', () => {
    const segments = parseCitations(
      `Сначала важное [event:${FIRST}], затем ещё один источник [event:${SECOND}].`,
    );
    expect(segments).toEqual([
      { type: 'text', text: 'Сначала важное ' },
      { type: 'event', eventId: FIRST, raw: `[event:${FIRST}]` },
      { type: 'text', text: ', затем ещё один источник ' },
      { type: 'event', eventId: SECOND, raw: `[event:${SECOND}]` },
      { type: 'text', text: '.' },
    ]);
  });

  it('leaves malformed citations and HTML-looking text as plain text', () => {
    const content = '<script>alert(1)</script> [event:not-a-uuid] [event:1234]';
    const segments = parseCitations(content);
    expect(segments).toEqual([{ type: 'text', text: content }]);
  });

  it('recognizes an uppercase uuid and normalizes its id', () => {
    const segments = parseCitations(`[event:${FIRST.toUpperCase()}]`);
    expect(segments).toEqual([
      { type: 'event', eventId: FIRST, raw: `[event:${FIRST.toUpperCase()}]` },
    ]);
  });

  it('returns an empty list for empty content', () => {
    expect(parseCitations('')).toEqual([]);
  });
});

describe('source_refs mapping', () => {
  it('only exposes inline citations that exist in source_refs', () => {
    const content = `Ответ [event:${FIRST}] и ещё [event:${SECOND}].`;
    expect(inlineCitationIds(content, [FIRST])).toEqual([FIRST]);
  });

  it('returns refs that are not already shown inline', () => {
    const content = `Подробности: [event:${FIRST}].`;
    expect(remainingSourceRefs(content, [FIRST, SECOND])).toEqual([SECOND]);
  });

  it('keeps all refs as buttons when content has no inline citations', () => {
    expect(remainingSourceRefs('Обычный ответ без ссылок.', [FIRST, SECOND])).toEqual([FIRST, SECOND]);
  });
});
