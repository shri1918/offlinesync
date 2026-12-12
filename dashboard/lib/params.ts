export type PageProps = {
  params: Promise<{ pid: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function pidOf(props: Pick<PageProps, 'params'>): Promise<string> {
  return decodeURIComponent((await props.params).pid);
}

export async function param(
  props: Pick<PageProps, 'searchParams'>,
  name: string,
  allowed: readonly string[],
  fallback: string,
): Promise<string> {
  const v = (await props.searchParams)[name];
  return typeof v === 'string' && allowed.includes(v) ? v : fallback;
}
