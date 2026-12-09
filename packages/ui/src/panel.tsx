import { useEffect, useState } from 'preact/hooks';
import type { View } from '@cdfg/shared/tools.js';
import { BUILD_ID, getState, subscribe, type PanelState } from './host.js';
import { LOGO_SVG } from './logo.js';
import { ProductsView } from './views/products.js';
import { SignupView } from './views/signup.js';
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
          <SignupView onBack={() => setView('products')} />
        ) : (
          <BalanceView onBack={() => setView('products')} />
        )}
      </main>
      <footer class="build">Build {BUILD_ID ?? 'unknown'}</footer>
    </div>
  );
}
