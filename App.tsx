import { getApp } from '@react-native-firebase/app';
import {
  collection,
  connectFirestoreEmulator,
  doc,
  type FirestoreDataConverter,
  getFirestore,
  onSnapshot,
  serverTimestamp,
  setDoc,
  type WithFieldValue,
} from '@react-native-firebase/firestore';
import { useState } from 'react';
import { Button, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';

// Point at the local Firestore emulator (`pnpm emulators` in another terminal).
// Set to false to write against the configured Firebase project instead.
const USE_EMULATOR = true;

interface Sample {
  id: string;
  createdAt: Date | { toDate(): Date } | null | undefined;
  updatedAt: Date | { toDate(): Date } | null | undefined;
}

const sampleConverter: FirestoreDataConverter<Sample, Omit<Sample, 'id'>> = {
  toFirestore() {
    return {
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
  },

  fromFirestore(snapshot) {
    // Per Firestore docs, `serverTimestamps: 'estimate'` should substitute
    // the client's clock for any unresolved serverTimestamp() sentinel.
    // In RNFB v24 + withConverter, the pending fields can come back as
    // `null` instead, even when this option is explicitly set.
    const raw = snapshot.data({ serverTimestamps: 'estimate' });
    return {
      id: snapshot.id,
      createdAt: (raw as { createdAt?: Date | { toDate(): Date } | null })?.createdAt,
      updatedAt: (raw as { updatedAt?: Date | { toDate(): Date } | null })?.updatedAt,
    };
  },
};

function describe(value: Date | { toDate(): Date } | null | undefined): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (value instanceof Date) return `Date(${value.toISOString()})`;
  if (typeof (value as { toDate?: unknown }).toDate === 'function') {
    try {
      return `Timestamp(${(value as { toDate(): Date }).toDate().toISOString()})`;
    } catch {
      return 'Timestamp(<toDate threw>)';
    }
  }
  return `unknown(${JSON.stringify(value)})`;
}

interface Emission {
  index: number;
  hasPendingWrites: boolean;
  fromCache: boolean;
  exists: boolean;
  createdAt: Date | { toDate(): Date } | null | undefined;
  updatedAt: Date | { toDate(): Date } | null | undefined;
}

export default function App() {
  const [log, setLog] = useState<string>(
    'Press "Run repro". This subscribes to a doc, then writes it. With ' +
      'includeMetadataChanges:true, the first emission is the local-write echo ' +
      '(hasPendingWrites=true). Per `serverTimestamps: "estimate"`, both ' +
      'timestamps should be Timestamp(<estimate>) — RNFB v24 returns null.',
  );

  async function runRepro() {
    setLog('Running...');
    const db = getFirestore(getApp());

    if (USE_EMULATOR) {
      const host = Platform.OS === 'android' ? '10.0.2.2' : 'localhost';
      try {
        connectFirestoreEmulator(db, host, 8080);
      } catch {
        // already connected
      }
    }

    try {
      const ref = collection(db, 'rnfb_timestamp_repro').withConverter(sampleConverter);
      const docRef = doc(ref);

      const emissions: Emission[] = [];

      await new Promise<void>((resolve, reject) => {
        let nextIndex = 0;
        const unsub = onSnapshot(
          docRef,
          { includeMetadataChanges: true },
          (snap) => {
            const data = snap.data();
            const emission: Emission = {
              index: nextIndex++,
              hasPendingWrites: snap.metadata.hasPendingWrites,
              fromCache: snap.metadata.fromCache,
              exists: snap.exists(),
              createdAt: data?.createdAt,
              updatedAt: data?.updatedAt,
            };
            emissions.push(emission);
            // Stop once the server has acked and the doc exists.
            if (snap.exists() && !snap.metadata.hasPendingWrites) {
              unsub();
              resolve();
            }
          },
          (err) => {
            unsub();
            reject(err);
          },
        );

        // Kick off the write after the listener is armed. Not awaited —
        // we observe the resulting emissions through onSnapshot.
        setDoc(docRef, {} as WithFieldValue<Omit<Sample, 'id'>>).catch((err) => {
          unsub();
          reject(err);
        });
      });

      const lines: string[] = [`Doc id: ${docRef.id}`, `Emissions: ${emissions.length}`, ''];
      for (const e of emissions) {
        lines.push(
          `[${e.index}] exists=${e.exists}  hasPendingWrites=${e.hasPendingWrites}  fromCache=${e.fromCache}`,
        );
        if (e.exists) {
          lines.push(`     createdAt: ${describe(e.createdAt)}`);
          lines.push(`     updatedAt: ${describe(e.updatedAt)}`);
        }
        lines.push('');
      }

      lines.push('EXPECTED: every emission has Timestamp(<estimate>) for both fields,');
      lines.push("          per serverTimestamps: 'estimate' semantics.");
      lines.push('OBSERVED: in RNFB v24, the hasPendingWrites=true emission has null for');
      lines.push("          both fields despite 'estimate' being explicitly set.");

      setLog(lines.join('\n'));
    } catch (err) {
      setLog(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return (
    <View style={styles.container}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <Text style={styles.title}>RNFB v24 withConverter + serverTimestamps repro</Text>
        <Text style={styles.log}>{log}</Text>
      </ScrollView>
      <Button title="Run repro" onPress={runRepro} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 20, paddingTop: 60, backgroundColor: '#fff' },
  scroll: { flex: 1 },
  scrollContent: { paddingBottom: 20 },
  title: { fontSize: 16, fontWeight: '600', marginBottom: 12 },
  log: { fontFamily: 'Courier', fontSize: 12, lineHeight: 16 },
});
