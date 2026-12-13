import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ResizeMode, Video } from 'expo-av';
import {
  collection, doc, documentId, getDocFromServer, getDocsFromServer, limit, orderBy,
  query, runTransaction, serverTimestamp, startAfter, type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { useAuth } from '../lib/AuthContext';
import { buildCoachMovementCopy, canCopyCoachMovement, hasMovementLibraryRole, movementMatches } from '../lib/coachMovementLibrary';

const PAGE_SIZE = 40;
type Row = { id: string; data: Record<string, unknown>; owner: string };
const string = (v: unknown) => typeof v === 'string' ? v : '';
const https = (...values: unknown[]) => values.map(string).find((v) => /^https:\/\//i.test(v)) ?? '';

type WorkoutTarget = {
  coachId: string;
  tenantId: string;
  coachName?: string;
  onAdded: (movement: { id: string; data: Record<string, unknown> }) => void;
};

export default function CoachMovementLibrary({ onClose, workoutTarget, sheetHeight }: {
  onClose: () => void;
  workoutTarget?: WorkoutTarget;
  sheetHeight?: number;
}) {
  const { user, effectiveUid, adminCoachOverride } = useAuth();
  // In View as Coach, only the dedicated workout picker can use the real admin
  // capability. Its copy destination is pinned to the current workout owner.
  const destinationMatches = !!effectiveUid &&
    (workoutTarget ? workoutTarget.coachId === effectiveUid &&
      (!adminCoachOverride || adminCoachOverride.coachId === effectiveUid) : !adminCoachOverride);
  const [rows, setRows] = useState<Row[]>([]);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Row | null>(null);
  const [playing, setPlaying] = useState(false);
  const [added, setAdded] = useState(false);
  const [confirmPrivate, setConfirmPrivate] = useState(false);
  const [loading, setLoading] = useState(false);
  const [copying, setCopying] = useState(false);
  const [more, setMore] = useState(true);
  const [error, setError] = useState('');
  const [copyError, setCopyError] = useState('');
  const cursor = useRef<QueryDocumentSnapshot | null>(null);
  const names = useRef(new Map<string, string>());
  const busy = useRef(false);
  const live = useRef(false);

  const loadPage = async () => {
    if (busy.current || !user || !destinationMatches) return;
    busy.current = true;
    setLoading(true);
    setError('');
    try {
      if (!hasMovementLibraryRole((await user.getIdTokenResult()).claims)) throw new Error('Admin access required.');
      const base = collection(db, 'movements');
      const from = cursor.current;
      const result = await getDocsFromServer(from
        ? query(base, orderBy(documentId()), startAfter(from), limit(PAGE_SIZE))
        : query(base, orderBy(documentId()), limit(PAGE_SIZE)));
      const active = result.docs.filter((snapshot) => snapshot.data().isArchived !== true);
      const owners = [...new Set(active.map((snapshot) => string(snapshot.data().coachId)).filter(Boolean))];
      await Promise.all(owners.filter((id) => !names.current.has(id)).map(async (id) => {
        try {
          const data = (await getDocFromServer(doc(db, 'coaches', id))).data();
          names.current.set(id, string(data?.displayName) || string(data?.name) || 'Coach');
        } catch {
          // A profile lookup may fail without making movement browsing unavailable.
        }
      }));
      if (!live.current) return;
      if (result.docs.length) cursor.current = result.docs[result.docs.length - 1];
      setRows((previous) => [...previous, ...active.map((snapshot) => ({
        id: snapshot.id, data: snapshot.data(),
        owner: names.current.get(string(snapshot.data().coachId)) || 'Coach',
      }))]);
      setMore(result.docs.length === PAGE_SIZE);
    } catch {
      if (live.current) setError('Could not load movements. Check your admin sign-in and try again.');
    } finally {
      busy.current = false;
      if (live.current) setLoading(false);
    }
  };

  useEffect(() => {
    live.current = true;
    void loadPage();
    return () => { live.current = false; };
  }, []);

  const copy = async (row: Row, allowPrivate: boolean) => {
    if (copying || !user || !destinationMatches) return;
    setCopying(true);
    setCopyError('');
    try {
      const { claims } = await user.getIdTokenResult();
      if (!hasMovementLibraryRole(claims)) throw new Error('Admin access required.');
      const source = doc(db, 'movements', row.id);
      const target = doc(db, 'movements', `library_${effectiveUid.length}_${effectiveUid}_${row.id}`);
      const copied = await runTransaction(db, async (transaction) => {
        const sourceSnap = await transaction.get(source);
        const data = sourceSnap.data();
        if (!data || data.coachId !== row.data.coachId) throw new Error('The source movement no longer matches.');
        const tenantId = workoutTarget ? workoutTarget.tenantId || effectiveUid : string(claims.tenantId) || effectiveUid;
        const snapshot = buildCoachMovementCopy(data, row.id, effectiveUid, tenantId, row.owner, allowPrivate);
        const existing = await transaction.get(target);
        if (existing.exists()) {
          if (existing.data().coachId !== effectiveUid || existing.data().librarySource?.movementId !== row.id
            || existing.data().isArchived === true) throw new Error('A copy already exists but is unavailable.');
          const saved = existing.data();
          if (saved.privateCoachLibraryCopy !== snapshot.privateCoachLibraryCopy) throw new Error('The source visibility has changed.');
          return saved;
        }
        transaction.set(target, { ...snapshot, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
        return snapshot;
      });
      if (live.current) {
        setAdded(true);
        setConfirmPrivate(false);
        workoutTarget?.onAdded({ id: target.id, data: copied });
      }
    } catch {
      if (live.current) setCopyError('Could not add this movement. It may be unavailable or its copy may be archived.');
    } finally {
      if (live.current) setCopying(false);
    }
  };

  const filtered = rows.filter(({ data, owner }) => movementMatches(search, [
    data.name, owner, data.equipment, data.primaryMuscles, data.secondaryMuscles, data.muscleGroups,
  ]));

  const content = (
    <>
        <View style={s.header}>
          <Text accessibilityRole="header" style={s.title}>{selected ? 'Movement preview' : 'All Coaches'}</Text>
          <Pressable accessibilityRole="button" disabled={copying} onPress={selected ? () => { setPlaying(false); setConfirmPrivate(false); setSelected(null); } : onClose}>
            <Text style={s.action}>{selected ? 'Back to list' : 'Done'}</Text>
          </Pressable>
        </View>
        {selected ? (() => {
          const { data } = selected;
          const thumb = https(data.thumbnailUrl, data.posterUrl, data.thumbnailImageUrl, data.gifLoopUrl);
          const video = https(data.videoUrl, data.mediaUrl);
          const canPlay = !!video && data.mediaType !== 'image' && !/\.(gif|jpg|jpeg|png|webp)(?:\?|$)/i.test(video);
          return <View style={s.detail}>
            <Text style={s.title}>{string(data.name) || 'Untitled movement'}</Text>
            <Text style={s.muted}>{selected.owner}</Text>
            {workoutTarget && <Text style={s.muted}>Adds a copy to {workoutTarget.coachName ? workoutTarget.coachName + '’s' : 'this coach’s'} library and to this workout.</Text>}
            {playing && canPlay
              ? <Video source={{ uri: video }} style={s.preview} resizeMode={ResizeMode.CONTAIN} shouldPlay isLooping isMuted useNativeControls />
              : thumb ? <Image source={{ uri: thumb }} style={s.preview} resizeMode="contain" /> : null}
            {!playing && canPlay && <Pressable accessibilityRole="button" onPress={() => setPlaying(true)} style={s.button}>
              <Text style={s.action}>Play preview</Text>
            </Pressable>}
            {canCopyCoachMovement(data, effectiveUid, true) ? (
              confirmPrivate ? (
                <View>
                  <Text style={s.muted}>The original stays private. If you use this copy in a workout shared with anyone who has the link, those viewers can watch the clip.</Text>
                  <Pressable accessibilityRole="button" disabled={copying} onPress={() => void copy(selected, true)} style={s.button}>
                    <Text style={s.action}>{copying ? 'Adding…' : workoutTarget ? 'Confirm and add to workout' : 'Confirm copy for workout links'}</Text>
                  </Pressable>
                  {!copying && <Pressable accessibilityRole="button" onPress={() => setConfirmPrivate(false)} style={s.button}>
                    <Text style={s.action}>Cancel</Text>
                  </Pressable>}
                </View>
              ) : (
                <Pressable accessibilityRole="button" disabled={copying || added} onPress={() => {
                  setCopyError('');
                  if (data.isGlobal === true) void copy(selected, false);
                  else setConfirmPrivate(true);
                }} style={s.button}>
                  <Text accessibilityLiveRegion="polite" style={s.action}>{added ? 'Added to My Movements' : copying ? 'Adding…' : workoutTarget ? 'Add to workout' : 'Add a copy to My Movements'}</Text>
                </Pressable>
              )
            ) : <Text style={s.muted}>{data.coachId === effectiveUid ? 'Already in your library' : 'Unavailable to copy'}</Text>}
            {!!copyError && <Text accessibilityRole="alert" style={s.muted}>{copyError}</Text>}
          </View>;
        })() : <>
          <TextInput accessibilityLabel="Search movements" value={search} onChangeText={setSearch}
            placeholder="Movement, coach, equipment, or muscle" placeholderTextColor="#9AA7BA" style={s.input} />
          {!!search && more && <Text style={s.hint}>Searching loaded movements. Load more to widen the search.</Text>}
          <FlatList data={filtered} keyExtractor={(row) => row.id} keyboardShouldPersistTaps="handled"
            contentContainerStyle={s.list}
            renderItem={({ item }) => {
              const thumb = https(item.data.thumbnailUrl);
              return <Pressable accessibilityRole="button" onPress={() => { setCopyError(''); setAdded(false); setConfirmPrivate(false); setSelected(item); }} style={s.row}>
                {thumb ? <Image source={{ uri: thumb }} style={s.thumb} /> : <View style={s.thumb} />}
                <View style={s.rowText}><Text style={s.name}>{string(item.data.name) || 'Untitled movement'}</Text>
                  <Text style={s.muted}>{item.owner} · {item.data.isGlobal === true ? 'Shared' : 'Private'}</Text></View>
              </Pressable>;
            }}
            ListEmptyComponent={!loading && !error ? <Text style={s.muted}>No matching movements loaded.</Text> : null}
            ListFooterComponent={loading ? <ActivityIndicator /> : error ? <View>
              <Text accessibilityRole="alert" style={s.muted}>{error}</Text>
              <Pressable accessibilityRole="button" style={s.button} onPress={() => void loadPage()}><Text style={s.action}>Try again</Text></Pressable>
            </View> : more ? <Pressable accessibilityRole="button" style={s.button} onPress={() => void loadPage()}>
              <Text style={s.action}>Load more movements</Text>
            </Pressable> : null}
          />
        </>}
    </>
  );
  return sheetHeight !== undefined ? (
    <View style={[s.root, { flex: undefined, height: sheetHeight }]}>{content}</View>
  ) : (
    <Modal visible animationType="slide" onRequestClose={copying ? () => {} : onClose}>
      <SafeAreaView style={s.root}>{content}</SafeAreaView>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { backgroundColor: '#0C151E', flex: 1 },
  header: { padding: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  title: { color: '#F0F4F8', fontSize: 22, fontWeight: '700', flexShrink: 1 },
  action: { color: '#8BE9D6', fontSize: 15, fontWeight: '700' },
  muted: { color: '#A6B4C6', fontSize: 14 },
  hint: { color: '#A6B4C6', marginHorizontal: 16, marginTop: 8, fontSize: 12 },
  name: { color: '#F0F4F8', fontWeight: '600', fontSize: 16 },
  input: { marginHorizontal: 16, padding: 12, backgroundColor: '#182634', borderRadius: 10, color: '#F0F4F8' },
  list: { padding: 16, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#182634', padding: 8, borderRadius: 10 },
  rowText: { flex: 1 },
  thumb: { width: 48, height: 60, borderRadius: 6, backgroundColor: '#233445' },
  detail: { padding: 16, gap: 10, flex: 1 },
  preview: { width: '100%', height: '55%', minHeight: 120, maxHeight: 440, backgroundColor: '#081019', borderRadius: 10 },
  button: { minHeight: 44, paddingVertical: 12, paddingHorizontal: 10, alignSelf: 'flex-start' },
});
