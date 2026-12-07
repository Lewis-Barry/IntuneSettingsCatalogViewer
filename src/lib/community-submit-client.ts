import type { SubmissionInput } from './community-pack';

// Talks to the community-submit Worker. When NEXT_PUBLIC_COMMUNITY_API is unset the editor
// falls back to downloading the submission file instead.

export const COMMUNITY_API = (process.env.NEXT_PUBLIC_COMMUNITY_API ?? '').replace(/\/+$/, '');
const SESSION_KEY = 'community-pack-session';
const HASH_KEY = 'community-session';

export type CommunityUser = { login: string; id: number; avatarUrl?: string };

/** Moves a session token returned in the URL hash into sessionStorage. */
export function captureSession(): void {
  if (typeof window === 'undefined') return;
  const match = window.location.hash.match(new RegExp(`${HASH_KEY}=([^&]+)`));
  if (!match) return;
  sessionStorage.setItem(SESSION_KEY, decodeURIComponent(match[1]));
  const url = new URL(window.location.href);
  url.hash = '';
  window.history.replaceState(null, '', url.toString());
}

export function getSession(): string | null {
  return typeof window === 'undefined' ? null : sessionStorage.getItem(SESSION_KEY);
}

export function signOut(): void {
  sessionStorage.removeItem(SESSION_KEY);
}

export function signIn(): void {
  const url = new URL(`${COMMUNITY_API}/auth/login`);
  url.searchParams.set('return', window.location.href.split('#')[0]);
  window.location.assign(url.toString());
}

async function call<T>(pathname: string, init: RequestInit = {}): Promise<T> {
  const token = getSession();
  const response = await fetch(`${COMMUNITY_API}${pathname}`, {
    ...init,
    headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });
  const body = await response.json().catch(() => ({})) as { error?: string; details?: string[] } & T;
  if (response.status === 401) signOut();
  if (!response.ok) {
    throw new Error([body.error ?? `Request failed (${response.status}).`, ...(body.details ?? [])].join('\n'));
  }
  return body;
}

export function currentUser(): Promise<CommunityUser> {
  return call<CommunityUser>('/me');
}

export function submitPack(submission: SubmissionInput): Promise<{ pullRequestUrl: string; number: number }> {
  return call('/submit', { method: 'POST', body: JSON.stringify(submission) });
}
