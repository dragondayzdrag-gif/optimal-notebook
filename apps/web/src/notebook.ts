import type { Note } from '../../../packages/shared/src/index';

const revisionPattern = /^notebook:note:([a-f0-9-]{36}):([a-f0-9-]{36})$/i;

export function noteIdentity(note: Note) {
  const match = revisionPattern.exec(note.source);
  return {
    kind: note.source === 'notebook:note' || match ? 'note' as const : 'idea' as const,
    rootId: match?.[1] ?? note.id,
    parentId: match?.[2],
  };
}

/** Concurrent edits have different leaves. Keep both visible until the owner chooses one. */
export function currentNotes(notes: Note[]) {
  const parents = new Set(notes.map(note => noteIdentity(note).parentId).filter(Boolean));
  return notes.filter(note => !parents.has(note.id));
}

export function splitNoteText(text: string) {
  const match = /^# ([^\r\n]+)(?:\n\n|$)/.exec(text);
  return match ? { title: match[1], body: text.slice(match[0].length) } : { title: '', body: text };
}
