import { createMemoryDatabase, memoryAdapter } from '@offline-sync/core';
import { crashingAdapter, storageAdapterConformance } from '@offline-sync/testing';
import { describe, it } from 'vitest';

storageAdapterConformance(
  'memoryAdapter',
  () => {
    const database = createMemoryDatabase();
    return Promise.resolve({
      adapter: memoryAdapter({ database }),
      reopen: () => Promise.resolve(memoryAdapter({ database })),
    });
  },
  { describe, it },
);

// The crash-injecting wrapper must itself be a correct adapter when no crash is scheduled.
storageAdapterConformance(
  'crashingAdapter(memoryAdapter)',
  () => {
    const database = createMemoryDatabase();
    return Promise.resolve({
      adapter: crashingAdapter(memoryAdapter({ database })),
      reopen: () => Promise.resolve(crashingAdapter(memoryAdapter({ database }))),
    });
  },
  { describe, it },
);
