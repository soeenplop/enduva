import { useState } from 'react';
import { signOut } from './functions';

export interface SignOut {
  readonly pending: boolean;
  readonly failed: boolean;
  readonly start: () => void;
}

/**
 * Sign-out for the shell (sidebar, phone menu). Navigates only on an answer from the server, with a full page load so
 * nothing of the user stays in the query cache: home, with a notice if only this device is signed out. A request that
 * never got an answer changed nothing, so the user stays here, is told, and can try again.
 */
export function useSignOut(): SignOut {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function run() {
    setPending(true);
    setFailed(false);
    try {
      const { revoked } = await signOut();
      window.location.assign(revoked ? '/' : '/?signedOut=local');
    } catch {
      setPending(false);
      setFailed(true);
    }
  }

  return { pending, failed, start: () => void run() };
}
