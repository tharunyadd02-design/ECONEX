import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface ErrorBoundaryState {
  errorMessage: string | null;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { errorMessage: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { errorMessage: error?.message || 'Unexpected rendering error.' };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error message is surfaced directly in the fallback panel.
  }

  render() {
    if (this.state.errorMessage) {
      return (
        <div className="min-h-screen bg-[#14213D] text-[#F4EDE0] flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-[#F4EDE0] text-[#14213D] border border-[#FF6B5B] rounded-md p-6 space-y-3 text-sm">
            <h1 className="text-base font-semibold">ECONEX failed to load</h1>
            <p className="text-xs text-[#14213D]/80 font-mono break-words">{this.state.errorMessage}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85"
            >
              Reload Page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const rootEl = document.getElementById('root');

function renderFatalBootFallback(message: string): void {
  if (!rootEl || rootEl.childElementCount > 0) return;
  const wrapper = document.createElement('div');
  wrapper.className = 'min-h-screen bg-[#14213D] text-[#F4EDE0] flex items-center justify-center p-6';
  const card = document.createElement('div');
  card.className = 'max-w-lg w-full bg-[#F4EDE0] text-[#14213D] border border-[#FF6B5B] rounded-md p-6 space-y-2 text-sm';
  const title = document.createElement('h1');
  title.className = 'text-base font-semibold';
  title.textContent = 'ECONEX failed to start';
  const body = document.createElement('p');
  body.className = 'text-xs text-[#14213D]/80 font-mono break-words';
  body.textContent = message;
  card.append(title, body);
  wrapper.append(card);
  rootEl.replaceChildren(wrapper);
}

window.addEventListener('error', (event) => {
  renderFatalBootFallback(event.message || 'Unexpected startup error.');
});

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason instanceof Error ? event.reason.message : String(event.reason ?? 'Unhandled startup rejection.');
  renderFatalBootFallback(reason);
});

if (rootEl) {
  createRoot(rootEl).render(
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>,
  );
}
