import { useEffect, useState } from 'preact/hooks';
import type { View } from '@cdfg/shared/tools.js';
import { BUILD_ID, getState, subscribe, type PanelState } from './host.js';
import { LOGO_SVG } from './logo.js';
import { ProductsView } from './views/products.js';
import { SignupView, type Resume } from './views/signup.js';
import { BalanceView } from './views/balance.js';

function usePanelState(): PanelState {
  const [state, setState] = useState(getState);
  useEffect(() => {
    // Preact runs effects after paint, and the host handshake can finish before that: re-read
    // the state when subscribing, or an update made in between is lost (stuck on "Loading…").
    setState(getState());
    return subscribe(setState);
  }, []);
  return state;
}

export function Panel() {
  const { connected, error, initialView, stage } = usePanelState();
  // The opening tool picks the first view; buttons inside the panel can move between views.
  const [view, setView] = useState<View | undefined>(undefined);
  const current = view ?? initialView;
  // Sign-up → sign-in when the email is taken; sign-in → sign-up to resume an abandoned one.
  const [signinEmail, setSigninEmail] = useState<string | undefined>(undefined);
  const [resume, setResume] = useState<Resume | undefined>(undefined);
  const backToProducts = () => {
    setResume(undefined);
    setSigninEmail(undefined);
    setView('products');
  };

  return (
    <div class="panel">
      <header class="panel-header">
        <div
          class="logo"
          role="img"
          aria-label="CD Financial Group"
          dangerouslySetInnerHTML={{ __html: LOGO_SVG }}
        />
      </header>
      <p class="demo-banner" role="note">
        <strong>Internal demo.</strong> Fictional products, no real money. Use made-up details only.
      </p>
      <main>
        {error ? (
          <p class="error" role="alert">
            {error}
          </p>
        ) : !connected ? (
          <p class="muted" aria-live="polite">
            Loading… <span class="stage">{stage}</span>
          </p>
        ) : current === 'products' ? (
          <ProductsView onOpenAccount={() => setView('signup')} />
        ) : current === 'signup' ? (
          <SignupView
            key={resume?.signup.token ?? 'new'}
            resume={resume}
            onBack={backToProducts}
            onSignIn={(email) => {
              setSigninEmail(email);
              setView('balance');
            }}
          />
        ) : (
          <BalanceView
            key={signinEmail ?? ''}
            email={signinEmail}
            onBack={backToProducts}
            onResume={(next) => {
              setResume(next);
              setView('signup');
            }}
          />
        )}
      </main>
      <footer class="build">Build {BUILD_ID ?? 'unknown'}</footer>
    </div>
  );
}
