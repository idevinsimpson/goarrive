import { describe, expect, it } from 'vitest';
import { allowsWorkoutLinkPreview } from '../../../functions/src/workoutPreviewPrivacy';
import { sanitizePlayerWorkout } from '../../../functions/src/workoutPlayerSanitizer';
import { buildCoachMovementCopy, canCopyCoachMovement, copyPlaybackFields, hasMovementLibraryRole, movementMatches } from './coachMovementLibrary';

const source = Object.freeze({
  name: 'Lateral Step', coachId: 'source-coach', tenantId: 'source-tenant',
  isGlobal: true, isArchived: false, category: 'Strength', equipment: ['Dumbbells'],
  primaryMuscles: ['Quads'], workSec: 35, swapSides: true, cropScale: 1.5,
  videoUrl: 'https://example.invalid/step.mp4', thumbnailUrl: 'https://example.invalid/step.jpg',
  mediaUrl: 'javascript:alert(1)', voiceUrl: 'https://example.invalid/voice.mp3',
  folderId: 'foreign-folder', internalNotes: 'private field', updatedAt: 'source-timestamp',
});

describe('coach movement library boundaries', () => {
  it('recognizes only actual admin token claims', () => {
    expect(hasMovementLibraryRole({ role: 'platformAdmin' })).toBe(true);
    expect(hasMovementLibraryRole({ admin: true })).toBe(true);
    for (const token of [{ role: 'coach' }, { role: 'member' }, { admin: 'true' }, { email: 'devin.simpson@goa.fit' }]) {
      expect(hasMovementLibraryRole(token)).toBe(false);
    }
  });

  it('requires explicit opt-in to copy private movements and rejects archived or own movements', () => {
    expect(canCopyCoachMovement(source, 'destination')).toBe(true);
    for (const candidate of [{ ...source, isGlobal: false }, { ...source, isArchived: true },
      { ...source, isGlobal: 'true' }, { ...source, name: '  ' }, { ...source, coachId: 'destination' }]) {
      expect(canCopyCoachMovement(candidate, 'destination')).toBe(false);
      expect(() => buildCoachMovementCopy(candidate, 'original-id', 'destination', 'local', 'Coach A')).toThrow();
    }
    expect(canCopyCoachMovement({ ...source, isGlobal: false }, 'destination', true)).toBe(true);
    expect(canCopyCoachMovement({ ...source, isArchived: true }, 'destination', true)).toBe(false);
  });

  it('produces an independent non-global snapshot with on-record credit and no editor or account metadata', () => {
    const copy = buildCoachMovementCopy(source, 'original-id', 'destination', 'local', 'Coach A');
    expect(copy).toEqual({
      name: 'Lateral Step', category: 'Strength', equipment: ['Dumbbells'], primaryMuscles: ['Quads'],
      workSec: 35, swapSides: true, cropScale: 1.5, videoUrl: source.videoUrl, thumbnailUrl: source.thumbnailUrl,
      coachId: 'destination', tenantId: 'local', isGlobal: false, isArchived: false, isCoachLibraryCopy: true,
      librarySource: { movementId: 'original-id', coachId: 'source-coach', coachName: 'Coach A' },
    });
    expect(copy.equipment).not.toBe(source.equipment);
    expect(source).toMatchObject({ coachId: 'source-coach', isGlobal: true, updatedAt: 'source-timestamp' });
  });

  it('gives the guest resolver only the selected copy’s playable fields', () => {
    const copy = buildCoachMovementCopy({ ...source, isGlobal: false }, 'original-id', 'destination', 'local', 'Coach A', true);
    const slot = { ...copyPlaybackFields(copy), movementId: 'owned-copy-id', movementName: copy.name };
    const guest = sanitizePlayerWorkout({ coachId: 'destination', blocks: [{ movements: [slot] }] }, {});
    expect(guest.blocks[0].movements[0]).toMatchObject({
      movementId: 'owned-copy-id', movementName: source.name,
      videoUrl: source.videoUrl, mediaUrl: null, cropScale: 1.5,
    });
    expect(guest.blocks[0].movements).toHaveLength(1);
    expect(slot).toMatchObject({ privateCoachLibraryCopy: true, showOnPreview: false });
    const ordinary = { movementId: 'public', videoUrl: 'https://example.invalid/public.mp4', showOnPreview: true };
    expect([ordinary, { ...slot, showOnPreview: true }].filter(allowsWorkoutLinkPreview)).toEqual([ordinary]);
    const withoutHidden = sanitizePlayerWorkout({ blocks: [{ movements: [ordinary, { ...slot, hidden: true }] }] }, {});
    expect(withoutHidden.blocks[0].movements.map((m: { movementId: string }) => m.movementId)).toEqual(['public']);
    expect(JSON.stringify(guest)).not.toContain('original-id');
    expect(JSON.stringify(guest)).not.toContain('source-coach');
    expect(JSON.stringify(guest)).not.toContain('librarySource');
    expect(copyPlaybackFields({ videoUrl: 'javascript:alert(1)', gifLoopUrl: 'https://example.invalid/demo.gif' }))
      .toEqual({ mediaUrl: 'https://example.invalid/demo.gif' });
  });

  it('combines coach, movement, equipment, and muscle terms in one search', () => {
    expect(movementMatches('coach DUMBBELL quad', [source.name, 'Coach A', source.equipment, source.primaryMuscles])).toBe(true);
    expect(movementMatches('bench', [source.name, 'Coach A', undefined])).toBe(false);
  });
});
