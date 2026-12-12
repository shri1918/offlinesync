import { redirect } from 'next/navigation';
import { ConfigError, loadConfig } from '@/lib/config';
import { hasSession } from '@/lib/session';
import { LoginForm } from './login-form';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  try {
    loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) return <SetupNeeded message={error.message} />;
    throw error;
  }
  if (await hasSession()) redirect('/');
  return (
    <main className="mx-auto mt-[15vh] max-w-sm px-4">
      <h1 className="text-xl font-semibold">OfflineSync</h1>
      <p className="mb-6 text-sm text-neutral-500">Operations dashboard</p>
      <LoginForm />
    </main>
  );
}

function SetupNeeded({ message }: { message: string }) {
  return (
    <main className="mx-auto mt-[15vh] max-w-lg px-4">
      <h1 className="text-xl font-semibold">Dashboard setup needed</h1>
      <p className="mt-3 text-sm">{message}</p>
      <p className="mt-3 text-sm text-neutral-500">See dashboard/README.md for the environment variables.</p>
    </main>
  );
}
