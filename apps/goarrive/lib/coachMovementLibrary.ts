type RecordData = Record<string, unknown>;

const textFields = [
  'name', 'category', 'equipment', 'difficulty', 'description',
  'regression', 'progression', 'contraindications', 'swapMode', 'mediaType',
] as const;
const numericFields = [
  'workSec', 'restSec', 'countdownSec', 'swapWindowSec',
  'cropScale', 'cropTranslateX', 'cropTranslateY', 'cropFrameWidth', 'cropFrameHeight',
] as const;
const listFields = ['equipment', 'muscleGroups', 'primaryMuscles', 'secondaryMuscles'] as const;
const mediaFields = [
  'thumbnailUrl', 'thumbnailImageUrl', 'posterUrl', 'videoUrl', 'mediaUrl', 'gifLowUrl', 'gifLoopUrl',
] as const;

export function hasMovementLibraryRole(token: RecordData): boolean {
  return token.role === 'platformAdmin' || token.admin === true;
}

export function canCopyCoachMovement(source: RecordData, coachId: string, allowPrivate = false): boolean {
  return typeof source.coachId === 'string' && !!source.coachId && source.coachId !== coachId
    && (source.isGlobal === true || allowPrivate) && source.isArchived !== true
    && typeof source.name === 'string' && !!source.name.trim();
}

export function buildCoachMovementCopy(
  source: RecordData, sourceId: string, coachId: string, tenantId: string, sourceCoachName: string,
  allowPrivate = false,
): RecordData {
  if (!canCopyCoachMovement(source, coachId, allowPrivate)) throw new Error('This movement is not available to copy.');
  const fields: RecordData = {};
  for (const k of textFields) if (typeof source[k] === 'string') fields[k] = source[k];
  for (const k of numericFields) if (typeof source[k] === 'number' && Number.isFinite(source[k])) fields[k] = source[k];
  for (const k of listFields) {
    const values = source[k];
    if (Array.isArray(values)) fields[k] = values.filter((v): v is string => typeof v === 'string');
  }
  for (const k of mediaFields) {
    const url = source[k];
    if (typeof url === 'string' && /^https:\/\//i.test(url)) fields[k] = url;
  }
  return {
    ...fields,
    swapSides: source.swapSides === true,
    coachId, tenantId, isGlobal: false, isArchived: false,
    librarySource: { movementId: sourceId, coachId: source.coachId, coachName: sourceCoachName },
    isCoachLibraryCopy: true,
    ...(source.isGlobal !== true ? { privateCoachLibraryCopy: true } : {}),
  };
}


type PlaybackFields = { videoUrl?: string; mediaUrl?: string; cropScale?: number; cropTranslateX?: number; cropTranslateY?: number; privateCoachLibraryCopy?: boolean; showOnPreview?: boolean };

// Guest playback cannot fetch the movement document. Save only playable fields
// on the selected workout slot, never the source coach's library or provenance.
type PlaybackInput = Partial<Record<keyof PlaybackFields | 'gifLoopUrl' | 'gifLowUrl', unknown>>;

export function copyPlaybackFields(movement: PlaybackInput): PlaybackFields {
  const out: PlaybackFields = {};
  if (movement.privateCoachLibraryCopy === true) {
    out.privateCoachLibraryCopy = true;
    out.showOnPreview = false;
  }
  for (const key of ['videoUrl', 'mediaUrl'] as const) {
    const value = movement[key];
    if (typeof value === 'string' && /^https:\/\//i.test(value)) out[key] = value;
  }
  if (!out.videoUrl && !out.mediaUrl) {
    const still = [movement.gifLoopUrl, movement.gifLowUrl].find(
      (v): v is string => typeof v === 'string' && /^https:\/\//i.test(v),
    );
    if (still) out.mediaUrl = still;
  }
  for (const key of ['cropScale', 'cropTranslateX', 'cropTranslateY'] as const) {
    const value = movement[key];
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  return out;
}

export function movementMatches(query: string, fields: unknown[]): boolean {
  const searchable = fields.flat(Infinity).filter((v): v is string => typeof v === 'string').join(' ').toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every((term) => searchable.includes(term));
}
