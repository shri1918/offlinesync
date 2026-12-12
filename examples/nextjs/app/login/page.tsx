import { login } from '../actions';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <main className="narrow">
      <h1>Inventory</h1>
      <p>Sign in to the example app. Ana and Ben work in the North warehouse, Cy in the South warehouse.</p>
      {error && <p className="error">Unknown user.</p>}
      <form action={login} className="row">
        <select name="user" aria-label="User" defaultValue="ana">
          <option value="ana">Ana (North)</option>
          <option value="ben">Ben (North)</option>
          <option value="cy">Cy (South)</option>
        </select>
        <button type="submit">Sign in</button>
      </form>
    </main>
  );
}
