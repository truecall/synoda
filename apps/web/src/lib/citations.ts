export interface CitationTextSegment {
  type: 'text';
  text: string;
}

export interface CitationEventSegment {
  type: 'event';
  eventId: string;
  raw: string;
}

export type CitationSegment = CitationTextSegment | CitationEventSegment;

const EVENT_CITATION_RE = /\[event:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\]/g;

/**
 * Splits assistant text into plain-text and event citation segments.
 * The text is never interpreted as HTML.
 */
export function parseCitations(content: string): CitationSegment[] {
  const segments: CitationSegment[] = [];
  let lastIndex = 0;

  for (const match of content.matchAll(EVENT_CITATION_RE)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      segments.push({ type: 'text', text: content.slice(lastIndex, index) });
    }
    const eventId = (match[1] ?? '').toLowerCase();
    if (eventId) {
      segments.push({ type: 'event', eventId, raw: match[0] });
    }
    lastIndex = index + match[0].length;
  }

  if (lastIndex < content.length) {
    segments.push({ type: 'text', text: content.slice(lastIndex) });
  }

  return segments;
}

/** Returns the event ids that were cited inline and are present in source_refs. */
export function inlineCitationIds(content: string, sourceRefs: string[]): string[] {
  const allowed = new Set(sourceRefs.map((ref) => ref.toLowerCase()));
  const ids: string[] = [];
  for (const segment of parseCitations(content)) {
    if (segment.type !== 'event') continue;
    if (allowed.has(segment.eventId) && !ids.includes(segment.eventId)) {
      ids.push(segment.eventId);
    }
  }
  return ids;
}

/** Returns source refs that are not already rendered inline. */
export function remainingSourceRefs(content: string, sourceRefs: string[]): string[] {
  const inline = new Set(inlineCitationIds(content, sourceRefs));
  return sourceRefs.filter((ref) => !inline.has(ref.toLowerCase()));
}
