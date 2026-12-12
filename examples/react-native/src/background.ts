// Opportunistic background sync. The OS decides when (and whether) this runs — at most every 15 minutes
// on both platforms, often less. The app does not depend on it: it also syncs on start, on resume, on
// reconnect and after every change.
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { runBackgroundSync } from '@offline-sync/react-native';
import { sync } from './sync';

const TASK = 'offlinesync-background-sync';

TaskManager.defineTask(TASK, async () => {
  const { result, timedOut } = await runBackgroundSync(sync, { timeoutMs: 25_000 });
  return result?.ok && !timedOut
    ? BackgroundTask.BackgroundTaskResult.Success
    : BackgroundTask.BackgroundTaskResult.Failed;
});

export async function registerBackgroundSync(): Promise<void> {
  const status = await BackgroundTask.getStatusAsync();
  if (status !== BackgroundTask.BackgroundTaskStatus.Available) return;
  if (!(await TaskManager.isTaskRegisteredAsync(TASK))) {
    await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 15 });
  }
}
