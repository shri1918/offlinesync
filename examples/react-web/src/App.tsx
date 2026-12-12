import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import type { ConflictView, Doc } from '@offline-sync/core';
import {
  OfflineSyncProvider,
  useOfflineSync,
  useOperations,
  useSyncEvent,
  useSyncStatus,
} from '@offline-sync/react';
import {
  createClient,
  SCOPE,
  SYNC_URL,
  useConflicts,
  useOfflineMutation,
  useOfflineQuery,
  type Task,
} from './sync.ts';

const USER_KEY = 'offlinesync-example-user';

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : JSON.stringify(error);

function readUser(): string | null {
  try {
    return localStorage.getItem(USER_KEY);
  } catch {
    return null;
  }
}

export function App(): ReactNode {
  const [user, setUser] = useState<string | null>(readUser);
  const signIn = (name: string): void => {
    try {
      localStorage.setItem(USER_KEY, name);
    } catch {
      // storage blocked: the choice lasts for this page only
    }
    setUser(name);
  };
  const signOut = (): void => {
    try {
      localStorage.removeItem(USER_KEY);
    } catch {
      // ignore
    }
    setUser(null);
  };
  if (!user) return <SignIn onSignIn={signIn} />;
  // `key` remounts everything per user: a new client, its own database, its own subscriptions.
  return <Workspace key={user} user={user} onSignOut={signOut} />;
}

function SignIn(props: { onSignIn: (user: string) => void }): ReactNode {
  return (
    <main className="signin">
      <h1>Tasks</h1>
      <p>An OfflineSync example. Sign in as a demo user of the development server.</p>
      <div className="row">
        {['alice', 'bob'].map((u) => (
          <button key={u} onClick={() => props.onSignIn(u)}>
            Continue as {u}
          </button>
        ))}
      </div>
      <p className="muted">
        alice and bob share the <code>{SCOPE}</code> workspace. Server: <code>{SYNC_URL}</code>
      </p>
    </main>
  );
}

function Workspace(props: { user: string; onSignOut: () => void }): ReactNode {
  const client = useMemo(() => createClient(props.user), [props.user]);
  const [startError, setStartError] = useState<unknown>(null);
  if (startError) {
    return (
      <main className="signin">
        <h1>Local storage is unavailable</h1>
        <p>
          This browser did not let the app open its local database (private mode or storage disabled?). The
          app needs it to work offline.
        </p>
        <pre>{describe(startError)}</pre>
      </main>
    );
  }
  return (
    <OfflineSyncProvider client={client} onStartError={setStartError}>
      <header className="topbar">
        <h1>Tasks</h1>
        <span className="muted">
          signed in as <strong data-testid="user">{props.user}</strong>
        </span>
        <button className="link" onClick={props.onSignOut}>
          Switch user
        </button>
      </header>
      <StatusBar />
      <StorageWarning />
      <main>
        <NewTask />
        <ConflictsPanel />
        <FailedPanel />
        <TaskList />
      </main>
    </OfflineSyncProvider>
  );
}

function timeAgo(t: number | null): string {
  if (t === null) return 'never';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  return `${Math.round(s / 60)} min ago`;
}

function StatusBar(): ReactNode {
  const status = useSyncStatus();
  const sync = useOfflineSync();
  const offline = status.connection === 'offline';
  const label =
    status.blockedReason === 'authRequired'
      ? 'Sign-in expired'
      : status.blockedReason === 'forbidden'
        ? 'No access to this workspace'
        : status.blockedReason
          ? `Sync stopped (${status.blockedReason})`
          : offline
            ? 'Offline — changes are saved on this device'
            : status.phase === 'pushing' || status.phase === 'pulling'
              ? 'Syncing…'
              : status.phase === 'backoff'
                ? 'Server unreachable — retrying'
                : status.phase === 'paused'
                  ? 'Sync paused'
                  : 'Up to date';
  return (
    <div className={`status ${offline ? 'offline' : ''}`} role="status">
      <span className={`dot ${offline || status.phase === 'backoff' ? 'red' : 'green'}`} />
      <span data-testid="sync-label">{label}</span>
      <span className="muted">
        <span data-testid="pending">{status.pendingCount}</span> pending · last synced{' '}
        {timeAgo(status.lastSyncedAt)}
      </span>
      <span className="spacer" />
      {status.phase === 'paused' ? (
        <button onClick={() => sync.resume()}>Resume sync</button>
      ) : (
        <button onClick={() => sync.pause()}>Pause sync</button>
      )}
      <button onClick={() => void sync.syncNow()} disabled={status.phase === 'stopped'}>
        Sync now
      </button>
    </div>
  );
}

function StorageWarning(): ReactNode {
  const [warning, setWarning] = useState<string | null>(null);
  useSyncEvent('storageWarning', (w) => {
    setWarning(
      w.kind === 'quotaLow'
        ? 'This device is almost out of storage for this app. Sync soon to avoid losing changes.'
        : 'The browser may clear this app’s storage when space runs low. Unsynced changes would be lost.',
    );
  });
  if (!warning) return null;
  return (
    <div className="banner">
      {warning}
      <button className="link" onClick={() => setWarning(null)}>
        Dismiss
      </button>
    </div>
  );
}

function NewTask(): ReactNode {
  const { create } = useOfflineMutation('tasks');
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const t = title.trim();
    if (!t) return;
    try {
      await create({ title: t, done: false, createdAt: Date.now() }, { scope: SCOPE });
      setTitle('');
      setError(null);
    } catch (err) {
      setError(String(err)); // the write did not happen; keep the text so nothing is lost
    }
  };
  return (
    <form className="new" onSubmit={(e) => void submit(e)}>
      <input
        aria-label="New task"
        placeholder="What needs doing?"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <button type="submit">Add</button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

function TaskList(): ReactNode {
  const { data, loading, error } = useOfflineQuery('tasks', {
    orderBy: { field: 'createdAt', direction: 'desc' },
  });
  if (loading) return <p className="muted">Loading…</p>;
  if (error) return <p className="error">Could not read local tasks: {describe(error)}</p>;
  if (data.length === 0) return <p className="muted">No tasks yet.</p>;
  const open = data.filter((t) => !t.done).length;
  return (
    <section>
      <p className="muted" data-testid="summary">
        {open} open · {data.length - open} done
      </p>
      <ul className="tasks">
        {data.map((t) => (
          <TaskItem key={t.id} task={t} />
        ))}
      </ul>
    </section>
  );
}

function TaskItem({ task }: { task: Doc<Task> }): ReactNode {
  const { update, remove } = useOfflineMutation('tasks');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.title);
  // Local writes take a few milliseconds (they are committed to IndexedDB first); show the new value
  // immediately instead of letting the controlled checkbox snap back until the live query updates.
  const [doneOverride, setDoneOverride] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = (done: boolean): void => {
    setDoneOverride(done);
    update(task.id, { done }).then(
      () => setDoneOverride(null),
      (err: unknown) => {
        setDoneOverride(null);
        setError(String(err));
      },
    );
  };
  const save = async (): Promise<void> => {
    const t = draft.trim();
    if (t && t !== task.title) await update(task.id, { title: t });
    setEditing(false);
  };
  return (
    <li className={task.done ? 'done' : ''} data-testid="task">
      <input
        type="checkbox"
        aria-label={`Done: ${task.title}`}
        checked={doneOverride ?? task.done}
        onChange={(e) => toggle(e.target.checked)}
      />
      {editing ? (
        <form
          className="edit"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <input aria-label="Edit title" value={draft} autoFocus onChange={(e) => setDraft(e.target.value)} />
          <button type="submit">Save</button>
        </form>
      ) : (
        <span
          className="title"
          onDoubleClick={() => {
            setDraft(task.title);
            setEditing(true);
          }}
        >
          {task.title}
        </span>
      )}
      {error && <span className="error">{error}</span>}
      <span className="spacer" />
      {!editing && (
        <button
          className="link"
          onClick={() => {
            setDraft(task.title);
            setEditing(true);
          }}
        >
          Edit
        </button>
      )}
      <button
        className="link danger"
        aria-label={`Delete ${task.title}`}
        onClick={() => void remove(task.id)}
      >
        Delete
      </button>
    </li>
  );
}

const show = (v: unknown): string => (v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v));

function ConflictsPanel(): ReactNode {
  const { data, resolve } = useConflicts('tasks');
  if (data.length === 0) return null;
  return (
    <section className="panel conflicts" data-testid="conflicts">
      <h2>Conflicting edits ({data.length})</h2>
      <p className="muted">
        Someone else changed these tasks while you were editing. Choose which version to keep.
      </p>
      {data.map((c) => (
        <ConflictItem key={c.id} conflict={c} onResolve={resolve} />
      ))}
    </section>
  );
}

function ConflictItem(props: {
  conflict: ConflictView;
  onResolve: (id: string, r: { keep: 'local' } | { keep: 'remote' }) => Promise<void>;
}): ReactNode {
  const c = props.conflict;
  const fields = c.kind === 'update_update' ? c.fields : [];
  return (
    <div className="conflict">
      {c.kind === 'update_update' && (
        <table>
          <thead>
            <tr>
              <th>Field</th>
              <th>Yours</th>
              <th>Theirs</th>
            </tr>
          </thead>
          <tbody>
            {fields.map((f) => (
              <tr key={f}>
                <td>{f}</td>
                <td>{show(c.local?.[f])}</td>
                <td>{show(c.remote?.[f])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {c.kind === 'delete_update' && <p>You deleted this task, but someone else edited it.</p>}
      {c.kind === 'update_delete' && <p>You edited this task, but someone else deleted it.</p>}
      <div className="row">
        <button onClick={() => void props.onResolve(c.id, { keep: 'local' })}>Keep mine</button>
        <button onClick={() => void props.onResolve(c.id, { keep: 'remote' })}>Keep theirs</button>
      </div>
    </div>
  );
}

function FailedPanel(): ReactNode {
  const { data, retry, discard } = useOperations('failed');
  if (data.length === 0) return null;
  return (
    <section className="panel failed" data-testid="failed">
      <h2>Changes the server refused ({data.length})</h2>
      {data.map((op) => (
        <div key={op.opId} className="row">
          <span>
            {op.kind} {op.entity}/{op.recordId.slice(-6)}: {op.lastError?.message ?? op.lastError?.code}
          </span>
          <span className="spacer" />
          <button onClick={() => void retry(op.opId)}>Retry</button>
          <button className="danger" onClick={() => void discard(op.opId)}>
            Discard change
          </button>
        </div>
      ))}
    </section>
  );
}
