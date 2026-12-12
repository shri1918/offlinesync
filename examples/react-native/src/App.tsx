import { StatusBar } from 'expo-status-bar';
import { useEffect, useOptimistic, useState, startTransition } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { Doc } from '@offline-sync/core';
import { OfflineSyncProvider, useOfflineSync, useSyncStatus } from '@offline-sync/react';
import { registerBackgroundSync } from './background';
import { SCOPE, USER, sync, useConflicts, useOfflineMutation, useOfflineQuery, type Task } from './sync';

export function App() {
  const [startError, setStartError] = useState<string | null>(null);
  useEffect(() => {
    registerBackgroundSync().catch((e: unknown) => console.warn('Background sync not available', e));
  }, []);
  if (startError) {
    return (
      <SafeAreaView style={styles.screen}>
        <Text style={styles.title}>Local storage unavailable</Text>
        <Text style={styles.error}>{startError}</Text>
      </SafeAreaView>
    );
  }
  return (
    // The provider starts the client on mount; the client lives for the app's lifetime.
    <OfflineSyncProvider client={sync} onStartError={(e) => setStartError(String(e))}>
      <SafeAreaView style={styles.screen}>
        <StatusBar style="auto" />
        <Text style={styles.title}>Tasks</Text>
        <Text style={styles.muted}>
          {USER} · {SCOPE}
        </Text>
        <SyncBar />
        <Conflicts />
        <NewTask />
        <TaskList />
      </SafeAreaView>
    </OfflineSyncProvider>
  );
}

function SyncBar() {
  const s = useSyncStatus();
  const client = useOfflineSync();
  const label =
    s.blockedReason === 'authRequired'
      ? 'Sign in again to sync'
      : s.connection === 'offline'
        ? 'Offline — saved on this phone'
        : s.phase === 'pushing' || s.phase === 'pulling'
          ? 'Syncing…'
          : s.phase === 'backoff'
            ? 'Server unreachable — retrying'
            : 'Up to date';
  return (
    <View style={[styles.bar, s.connection === 'offline' && styles.barOffline]}>
      <Text style={styles.barText}>{label}</Text>
      <Text style={styles.barText}>{s.pendingCount} unsynced</Text>
      <Pressable accessibilityRole="button" onPress={() => void client.syncNow()}>
        <Text style={styles.link}>Sync now</Text>
      </Pressable>
    </View>
  );
}

function NewTask() {
  const { create } = useOfflineMutation('tasks');
  const [title, setTitle] = useState('');
  const add = () => {
    const t = title.trim();
    if (!t) return;
    create({ title: t, done: false, createdAt: Date.now() }).then(
      () => setTitle(''),
      (e: unknown) => console.error('Could not save the task', e),
    );
  };
  return (
    <View style={styles.row}>
      <TextInput
        style={styles.input}
        placeholder="What needs doing?"
        value={title}
        onChangeText={setTitle}
        onSubmitEditing={add}
        returnKeyType="done"
      />
      <Pressable accessibilityRole="button" style={styles.button} onPress={add}>
        <Text style={styles.buttonText}>Add</Text>
      </Pressable>
    </View>
  );
}

function TaskList() {
  const { data, loading } = useOfflineQuery('tasks', { orderBy: { field: 'createdAt', direction: 'desc' } });
  if (loading) return <ActivityIndicator style={{ marginTop: 24 }} />;
  return (
    <FlatList
      data={data}
      keyExtractor={(t) => t.id}
      renderItem={({ item }) => <TaskRow task={item} />}
      ListEmptyComponent={<Text style={styles.muted}>No tasks yet.</Text>}
    />
  );
}

function TaskRow({ task }: { task: Doc<Task> }) {
  const { update, remove } = useOfflineMutation('tasks');
  // Show the new value at once while the local write commits (a few milliseconds).
  const [done, setDone] = useOptimistic(task.done);
  return (
    <View style={styles.task}>
      <Switch
        value={done}
        onValueChange={(v) =>
          startTransition(async () => {
            setDone(v);
            await update(task.id, { done: v });
          })
        }
      />
      <Text style={[styles.taskTitle, done && styles.done]}>{task.title}</Text>
      <Pressable accessibilityRole="button" onPress={() => void remove(task.id)}>
        <Text style={styles.danger}>Delete</Text>
      </Pressable>
    </View>
  );
}

function Conflicts() {
  const { data, resolve } = useConflicts('tasks');
  if (data.length === 0) return null;
  return (
    <View style={styles.conflicts}>
      <Text style={styles.subtitle}>Changed on another device</Text>
      {data.map((c) => (
        <View key={c.id} style={styles.conflict}>
          {c.fields.map((f) => (
            <Text key={f}>
              {f}: yours “{String(c.local?.[f])}” · theirs “{String(c.remote?.[f])}”
            </Text>
          ))}
          <View style={styles.row}>
            <Pressable onPress={() => void resolve(c.id, { keep: 'local' })}>
              <Text style={styles.link}>Keep mine</Text>
            </Pressable>
            <Pressable onPress={() => void resolve(c.id, { keep: 'remote' })}>
              <Text style={styles.link}>Keep theirs</Text>
            </Pressable>
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 16, gap: 8 },
  title: { fontSize: 24, fontWeight: '600' },
  subtitle: { fontWeight: '600', marginBottom: 4 },
  muted: { color: '#6b7280' },
  error: { color: '#b91c1c' },
  bar: {
    flexDirection: 'row',
    gap: 12,
    alignItems: 'center',
    padding: 8,
    borderRadius: 8,
    backgroundColor: '#ecfdf5',
  },
  barOffline: { backgroundColor: '#fef3c7' },
  barText: { flexShrink: 1 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  input: { flex: 1, borderWidth: 1, borderColor: '#d1d5db', borderRadius: 8, padding: 10 },
  button: { backgroundColor: '#1f2937', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 8 },
  buttonText: { color: 'white', fontWeight: '600' },
  task: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderColor: '#e5e7eb',
  },
  taskTitle: { flex: 1, fontSize: 16 },
  done: { textDecorationLine: 'line-through', color: '#9ca3af' },
  link: { color: '#2563eb', padding: 4 },
  danger: { color: '#b91c1c', padding: 4 },
  conflicts: { borderWidth: 1, borderColor: '#fca5a5', borderRadius: 8, padding: 8 },
  conflict: { gap: 4, paddingVertical: 4 },
});
