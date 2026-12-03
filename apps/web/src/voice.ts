export function appendVoiceText(draft:string,transcript:string) {
  const spoken=transcript.trim();
  if (!spoken) return draft;
  if (!draft) return spoken;
  return draft.endsWith('\n') ? draft+spoken : draft+'\n'+spoken;
}
