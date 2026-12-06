import React from 'react';
import { RefreshCw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Something went wrong.',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-full w-full flex flex-col items-center justify-center p-6 bg-[#FAFAFA] dark:bg-[#070709] text-center gap-4">
          <div className="max-w-sm space-y-3 bg-white dark:bg-[#101014] p-6 rounded-2xl border border-neutral-200 dark:border-[#2A261C] shadow-lg">
            <h1 className="text-lg font-bold text-[#0B0B0E] dark:text-[#FAFAFA]">
              Unable to load CZ Chat
            </h1>
            <p className="text-xs text-[#57534E] dark:text-[#A1A1AA] break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[44px] px-5 rounded-xl bg-[#D4AF37] hover:bg-[#C19A24] text-[#09090B] text-sm font-bold inline-flex items-center gap-2 cursor-pointer shadow-sm"
            >
              <RefreshCw className="w-4 h-4" />
              Reload App
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
