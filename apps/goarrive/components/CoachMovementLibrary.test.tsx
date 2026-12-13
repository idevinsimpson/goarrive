import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

let root: Root | undefined;
let container: HTMLDivElement | undefined;
async function render(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(node));
}
function byText(text: string) {
  return Array.from(document.body.querySelectorAll<HTMLElement>('div, span')).find((node) =>
    node.textContent === text && !Array.from(node.children).some((child) => child.textContent === text));
}
async function click(text: string) {
  const node = byText(text);
  expect(node).toBeDefined();
  await act(async () => node?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
}
async function cleanup() {
  await act(async () => root?.unmount());
  container?.remove();
}

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CoachMovementLibrary from './CoachMovementLibrary';
import { buildCoachMovementCopy, copyPlaybackFields } from '../lib/coachMovementLibrary';
import { useWorkoutFlatten } from '../hooks/useWorkoutFlatten';
import { sanitizePlayerWorkout } from '../../../functions/src/workoutPlayerSanitizer';

const fake = vi.hoisted(() => ({
  token: { role: 'platformAdmin' } as Record<string, unknown>,
  docs: vi.fn(), get: vi.fn(), set: vi.fn(), read: vi.fn(),
  effectiveUid: 'my-coach', override: null as null | { coachId: string; coachName: string },
}));
vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({ effectiveUid: fake.effectiveUid, adminCoachOverride: fake.override, user: { getIdTokenResult: async () => ({ claims: fake.token }) } }),
}));
vi.mock('../lib/firebase', () => ({ db: {} }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'div' }));
vi.mock('expo-av', () => ({ Video: 'video', ResizeMode: { CONTAIN: 'contain' } }));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(), documentId: vi.fn(), limit: vi.fn(), orderBy: vi.fn(), query: vi.fn(),
  startAfter: vi.fn(), doc: (_db: unknown, collection: string, id: string) => ({ collection, id }),
  getDocFromServer: (...a: unknown[]) => fake.get(...a),
  getDocsFromServer: (...a: unknown[]) => fake.docs(...a),
  serverTimestamp: () => 'new-timestamp',
  runTransaction: async (_db: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({ get: fake.read, set: fake.set }),
}));

const shared = Object.freeze({ coachId: 'coach-a', name: 'Step-up', isGlobal: true, workSec: 30 });
const privateMove = Object.freeze({ coachId: 'coach-b', name: 'Private lunge', isGlobal: false });
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  fake.token = { role: 'platformAdmin' };
  fake.effectiveUid = 'my-coach';
  fake.override = null;
  fake.docs.mockResolvedValue({ docs: [
    { id: 'stepup', data: () => shared }, { id: 'lunge', data: () => privateMove },
    { id: 'archived', data: () => ({ coachId: 'coach-a', name: 'Archived movement', isArchived: true }) },
  ] });
  fake.get.mockResolvedValue({ data: () => ({ displayName: 'Coach A' }) });
  fake.read.mockImplementation(({ id }) => id === 'stepup'
    ? { data: () => shared }
    : { exists: () => false });
});
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); });

it('previews private movements and warns before allowing guest workout reuse', async () => {
  await render(<CoachMovementLibrary onClose={() => {}} />);
  await click('Private lunge');
  expect(fake.set).not.toHaveBeenCalled();
  await click('Add a copy to My Movements');
  expect(byText('The original stays private. If you use this copy in a workout shared with anyone who has the link, those viewers can watch the clip.')).toBeTruthy();
  expect(fake.set).not.toHaveBeenCalled();
  await click('Cancel');
  expect(fake.set).not.toHaveBeenCalled();
});

it('creates only an owned non-global copy after private link confirmation', async () => {
  fake.read.mockImplementation(({ id }) => id === 'lunge'
    ? { data: () => privateMove }
    : { exists: () => false });
  await render(<CoachMovementLibrary onClose={() => {}} />);
  await click('Private lunge');
  await click('Add a copy to My Movements');
  await click('Confirm copy for workout links');
  expect(byText('Added to My Movements')).toBeTruthy();
  expect(fake.set).toHaveBeenCalledTimes(1);
  expect(fake.set).toHaveBeenCalledWith({ collection: 'movements', id: 'library_8_my-coach_lunge' },
    expect.objectContaining({ coachId: 'my-coach', isGlobal: false, isCoachLibraryCopy: true, name: privateMove.name }));
});

it('creates only the new owned record when adding a shared movement', async () => {
  await render(<CoachMovementLibrary onClose={() => {}} />);
  expect(byText('Archived movement')).toBeUndefined();
  await click('Step-up');
  await click('Add a copy to My Movements');
  expect(byText('Added to My Movements')).toBeTruthy();
  expect(fake.set).toHaveBeenCalledTimes(1);
  expect(fake.set).toHaveBeenCalledWith({ collection: 'movements', id: 'library_8_my-coach_stepup' },
    expect.objectContaining({
      coachId: 'my-coach', isGlobal: false, name: 'Step-up',
      librarySource: { movementId: 'stepup', coachId: 'coach-a', coachName: 'Coach A' },
    }));
});

it('does not query the cross-coach library on an ordinary coach token', async () => {
  fake.token = { role: 'coach' };
  await render(<CoachMovementLibrary onClose={() => {}} />);
  expect(byText('Could not load movements. Check your admin sign-in and try again.')).toBeTruthy();
  expect(fake.docs).not.toHaveBeenCalled();
});

it('keeps the existing copy unchanged on repeat', async () => {
  fake.read.mockImplementation(({ id }) => id === 'stepup'
    ? { data: () => shared }
    : { exists: () => true, data: () => ({ coachId: 'my-coach', librarySource: { movementId: 'stepup' } }) });
  await render(<CoachMovementLibrary onClose={() => {}} />);
  await click('Step-up');
  await click('Add a copy to My Movements');
  expect(byText('Added to My Movements')).toBeTruthy();
  expect(fake.set).not.toHaveBeenCalled();
});

it('does not copy a movement changed to private after browsing', async () => {
  fake.read.mockResolvedValue({ data: () => ({ ...shared, isGlobal: false }) });
  await render(<CoachMovementLibrary onClose={() => {}} />);
  await click('Step-up');
  await click('Add a copy to My Movements');
  expect(byText('Could not add this movement. It may be unavailable or its copy may be archived.')).toBeTruthy();
  expect(fake.set).not.toHaveBeenCalled();
});


it('feeds the signed-out player the selected copy’s video without loading its source document', async () => {
  const original = { ...privateMove, videoUrl: 'https://example.invalid/lunge.mp4' };
  const owned = buildCoachMovementCopy(original, 'lunge', 'my-coach', 'my-coach', 'Coach A', true);
  const slot = { ...copyPlaybackFields(owned), movementId: 'owned-lunge', movementName: owned.name, durationSec: 30 };
  const guestWorkout = sanitizePlayerWorkout({
    name: 'Demo workout',
    blocks: [{ type: 'Strength', label: 'Demo', movements: [slot] }],
  }, {});
  function GuestPlayerInput() {
    const exercise = useWorkoutFlatten(guestWorkout).find((step) => step.stepType === 'exercise');
    return <span data-testid="player-source" data-movement={exercise?.movementId}>{exercise?.videoUrl}</span>;
  }
  await render(<GuestPlayerInput />);
  const playerSource = document.querySelector('[data-testid="player-source"]');
  expect(playerSource?.textContent).toBe(original.videoUrl);
  expect(playerSource?.getAttribute('data-movement')).toBe('owned-lunge');
  expect(fake.read).not.toHaveBeenCalled();
  expect(fake.docs).not.toHaveBeenCalled();
  expect(fake.set).not.toHaveBeenCalled();
});

it('adds movements from two coaches to one destination workout after private confirmation', async () => {
  fake.effectiveUid = 'destination';
  fake.override = { coachId: 'destination', coachName: 'Coach C' };
  fake.read.mockImplementation(({ id }) => id === 'stepup'
    ? { data: () => shared }
    : id === 'lunge' ? { data: () => privateMove } : { exists: () => false });
  const onAdded = vi.fn();
  await render(<CoachMovementLibrary onClose={() => {}} sheetHeight={580} workoutTarget={{
    coachId: 'destination', tenantId: 'destination-tenant', coachName: 'Coach C', onAdded,
  }} />);
  await click('Step-up');
  expect(byText('Adds a copy to Coach C’s library and to this workout.')).toBeTruthy();
  await click('Add to workout');
  await click('Back to list');
  await click('Private lunge');
  await click('Add to workout');
  expect(onAdded).toHaveBeenCalledTimes(1);
  await click('Confirm and add to workout');
  expect(onAdded.mock.calls.map(([movement]) => movement)).toEqual([
    { id: 'library_11_destination_stepup', data: expect.objectContaining({
      coachId: 'destination', tenantId: 'destination-tenant', isGlobal: false,
      librarySource: expect.objectContaining({ coachId: 'coach-a' }),
    }) },
    { id: 'library_11_destination_lunge', data: expect.objectContaining({
      coachId: 'destination', tenantId: 'destination-tenant', isGlobal: false, privateCoachLibraryCopy: true,
      librarySource: expect.objectContaining({ coachId: 'coach-b' }),
    }) },
  ]);
  expect(fake.set.mock.calls.map(([ref]) => ref.id)).toEqual([
    'library_11_destination_stepup', 'library_11_destination_lunge',
  ]);
});

it('does not even load when the requested workout owner is outside the current coach context', async () => {
  const onAdded = vi.fn();
  await render(<CoachMovementLibrary onClose={() => {}} workoutTarget={{
    coachId: 'wrong-coach', tenantId: 'wrong-coach', onAdded,
  }} />);
  expect(fake.docs).not.toHaveBeenCalled();
  expect(fake.set).not.toHaveBeenCalled();
  expect(onAdded).not.toHaveBeenCalled();
});

it('does not open the standalone admin library in View as Coach', async () => {
  fake.override = { coachId: 'destination', coachName: 'Coach C' };
  fake.effectiveUid = 'destination';
  await render(<CoachMovementLibrary onClose={() => {}} />);
  expect(fake.docs).not.toHaveBeenCalled();
});

it('does not copy if the source belongs to a different coach than the preview', async () => {
  fake.read.mockResolvedValue({ data: () => ({ ...shared, coachId: 'changed-owner' }) });
  await render(<CoachMovementLibrary onClose={() => {}} />);
  await click('Step-up');
  await click('Add a copy to My Movements');
  expect(byText('Could not add this movement. It may be unavailable or its copy may be archived.')).toBeTruthy();
  expect(fake.set).not.toHaveBeenCalled();
});
